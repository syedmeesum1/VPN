#!/usr/bin/env bash
# STEALTH MODE: hides WireGuard inside normal-looking HTTPS (TLS on port 443).
#
# Pakistan's firewall (DPI) recognises and throttles/blocks plain WireGuard UDP and
# even WireGuard-over-TCP. With this bridge the ISP only sees an ordinary TLS
# connection to a web server on port 443. Anyone who probes the port without the
# secret key gets a normal "nginx 404" page back.
#
# Run as root on your VPS (after or instead of setup.sh):
#   sudo bash setup-stealth.sh [client-name] [port] [sni]
# Defaults: client-name=phone-stealth  port=443  sni=www.bing.com
set -euo pipefail

CLIENT=${1:-phone-stealth}
TLS_PORT=${2:-443}
SNI=${3:-www.microsoft.com}
DNS_MODE=${4:-cloudflare}
WG_PORT=51820
DIR=/etc/myvpn-stealth
HERE="$(dirname "$(readlink -f "$0")")"

if [ "$DNS_MODE" = "adblock" ]; then
  TUNNEL_DNS="94.140.14.14, 94.140.15.15"
else
  TUNNEL_DNS="1.1.1.1, 1.0.0.1"
fi

if [ "$(id -u)" -ne 0 ]; then echo "Run as root: sudo bash $0"; exit 1; fi

# 1. Make sure the WireGuard server exists.
if [ ! -f /etc/wireguard/wg0.conf ]; then
  echo ">> WireGuard not set up yet, running setup.sh first..."
  bash "$HERE/setup.sh"
fi
if [ ! -x /usr/local/bin/wg-add-client ]; then
  install -m 755 "$HERE/add-client.sh" /usr/local/bin/wg-add-client
fi

apt-get update -qq
apt-get install -y -qq openssl qrencode curl >/dev/null
command -v node >/dev/null || apt-get install -y -qq nodejs >/dev/null
NODE_BIN=$(command -v node)

# Enable TCP BBR congestion control for faster Telegram media & streaming over TLS-443
cat > /etc/sysctl.d/99-myvpn-bbr.conf <<EOF
net.core.default_qdisc=fq
net.ipv4.tcp_congestion_control=bbr
EOF
sysctl --system >/dev/null 2>&1 || true

if ss -ltnp 2>/dev/null | grep -q ":${TLS_PORT} " && ! ss -ltnp | grep ":${TLS_PORT} " | grep -q node; then
  echo "!! Port ${TLS_PORT} is already used by another program:"
  ss -ltnp | grep ":${TLS_PORT} "
  echo "!! Stop it, or run again with another port, e.g.: sudo bash $0 ${CLIENT} 8443"
  exit 1
fi

# 2. Self-signed TLS certificate + secret key (kept across re-runs).
mkdir -p "$DIR"
chmod 700 "$DIR"
cd "$DIR"
if [ ! -f cert.pem ]; then
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 3650 \
    -keyout key.pem -out cert.pem -subj "/CN=${SNI}" -addext "subjectAltName=DNS:${SNI}" 2>/dev/null
fi
[ -f secret.hex ] || openssl rand -hex 16 > secret.hex
SECRET=$(cat secret.hex)
PIN=$(openssl x509 -in cert.pem -noout -fingerprint -sha256 | cut -d= -f2 | tr -d ':' | tr 'A-F' 'a-f')

# 3. The bridge: TLS :443  <->  WireGuard UDP 127.0.0.1:51820
#    (written for old Node versions too: no ?. or ??)
cat > /usr/local/bin/wg-tls-bridge.js << 'JSEOF'
const tls = require('tls');
const dgram = require('dgram');
const fs = require('fs');
const crypto = require('crypto');

const DIR = process.env.STEALTH_DIR || '/etc/myvpn-stealth';
const PORT = Number(process.env.TLS_PORT || 443);
const WG_PORT = Number(process.env.WG_PORT || 51820);
const SECRET = Buffer.from(fs.readFileSync(DIR + '/secret.hex', 'utf8').trim(), 'hex');

const BODY = '<html>\r\n<head><title>404 Not Found</title></head>\r\n<body>\r\n' +
  '<center><h1>404 Not Found</h1></center>\r\n<hr><center>nginx</center>\r\n</body>\r\n</html>\r\n';
const FAKE_404 = 'HTTP/1.1 404 Not Found\r\nServer: nginx\r\nContent-Type: text/html\r\n' +
  'Content-Length: ' + Buffer.byteLength(BODY) + '\r\nConnection: close\r\n\r\n' + BODY;

const server = tls.createServer({
  key: fs.readFileSync(DIR + '/key.pem'),
  cert: fs.readFileSync(DIR + '/cert.pem'),
  ALPNProtocols: ['http/1.1'],
}, (sock) => {
  sock.setNoDelay(true);
  let authed = false;
  let udp = null;
  let buf = Buffer.alloc(0);

  const cleanup = () => {
    if (udp) { try { udp.close(); } catch (e) {} udp = null; }
    try { sock.destroy(); } catch (e) {}
  };
  // Probes that never send anything get dropped like an idle web server would.
  const authTimer = setTimeout(() => { if (!authed) cleanup(); }, 15000);

  sock.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    if (!authed) {
      if (buf.length < SECRET.length) {
        if (/^[A-Z]{3,7} /.test(buf.toString('latin1'))) { sock.end(FAKE_404); }
        return;
      }
      const got = buf.subarray(0, SECRET.length);
      if (!crypto.timingSafeEqual(got, SECRET)) { sock.end(FAKE_404); return; }
      authed = true;
      clearTimeout(authTimer);
      buf = buf.subarray(SECRET.length);
      udp = dgram.createSocket('udp4');
      udp.on('message', (msg) => {
        if (sock.destroyed) return;
        const hdr = Buffer.allocUnsafe(2);
        hdr.writeUInt16BE(msg.length, 0);
        sock.write(Buffer.concat([hdr, msg]));
      });
      udp.on('error', cleanup);
    }
    while (buf.length >= 2) {
      const len = buf.readUInt16BE(0);
      if (len === 0 || len > 4096) { cleanup(); return; }
      if (buf.length < 2 + len) break;
      const pkt = buf.subarray(2, 2 + len);
      buf = buf.subarray(2 + len);
      if (udp) udp.send(pkt, WG_PORT, '127.0.0.1');
    }
  });
  sock.on('error', cleanup);
  sock.on('close', () => { clearTimeout(authTimer); cleanup(); });
});
server.on('tlsClientError', () => {});
server.listen(PORT, '0.0.0.0', () => {
  console.log('wg-tls-bridge listening on 0.0.0.0:' + PORT + ' -> 127.0.0.1:' + WG_PORT);
});
JSEOF

cat > /etc/systemd/system/wg-tls-bridge.service << EOF
[Unit]
Description=MyVPN stealth bridge (WireGuard inside TLS)
After=network.target wg-quick@wg0.service

[Service]
Environment=TLS_PORT=${TLS_PORT}
Environment=WG_PORT=${WG_PORT}
Environment=STEALTH_DIR=${DIR}
ExecStart=${NODE_BIN} /usr/local/bin/wg-tls-bridge.js
Restart=always
RestartSec=2
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable wg-tls-bridge >/dev/null 2>&1
systemctl restart wg-tls-bridge
if command -v ufw >/dev/null; then ufw allow "${TLS_PORT}/tcp" >/dev/null 2>&1 || true; fi

# 4. Client config for the phone / PC.
if [ ! -f "/etc/wireguard/clients/${CLIENT}.conf" ]; then
  wg-add-client "${CLIENT}" >/dev/null
fi
ENDPOINT=$(curl -s -4 --max-time 8 https://ifconfig.me || hostname -I | awk '{print $1}')
OUT="/etc/wireguard/clients/${CLIENT}-stealth.conf"
sed -e "s|^Endpoint *=.*|Endpoint = 127.0.0.1:${WG_PORT}|" \
    -e "s|^DNS *=.*|DNS = ${TUNNEL_DNS}|" \
    "/etc/wireguard/clients/${CLIENT}.conf" > "$OUT"
sed -i "1i # wg-tls: ${ENDPOINT}:${TLS_PORT} sni=${SNI} key=${SECRET} pin=${PIN}" "$OUT"

sleep 1
if systemctl is-active --quiet wg-tls-bridge; then
  echo
  echo "============================================================"
  echo " STEALTH MODE READY on ${ENDPOINT}:${TLS_PORT} (TLS, SNI ${SNI})"
  echo " Cloud firewall: allow TCP ${TLS_PORT} inbound."
  echo " MyVPN app -> Servers -> QR (scan below) or + Add (paste below)"
  echo "============================================================"
  cat "$OUT"
  echo
  qrencode -t ansiutf8 < "$OUT"
  echo "(saved at ${OUT})"
else
  echo "!! wg-tls-bridge failed to start:"
  journalctl -u wg-tls-bridge -n 20 --no-pager
  exit 1
fi
