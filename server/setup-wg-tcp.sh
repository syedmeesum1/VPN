#!/usr/bin/env bash
# Wraps WireGuard UDP (127.0.0.1:51820) over TCP (port 8443) so ISP UDP blocks cannot stop it.
# Run as root on your VPS:
#   bash setup-wg-tcp.sh
set -euo pipefail

TCP_PORT=${1:-8443}
WG_PORT=51820

if ! command -v node >/dev/null; then
  apt-get update
  apt-get install -y nodejs
fi
NODE_BIN=$(command -v node)

cat > /usr/local/bin/wg-tcp-bridge.js << 'JSEOF'
const net = require('net');
const dgram = require('dgram');

const TCP_PORT = Number(process.env.TCP_PORT || 8443);
const WG_PORT = Number(process.env.WG_PORT || 51820);

const server = net.createServer((sock) => {
  sock.setNoDelay(true);
  const udp = dgram.createSocket('udp4');
  let buf = Buffer.alloc(0);

  sock.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const len = buf.readUInt16BE(0);
      if (len > 4096) { sock.destroy(); return; }
      if (buf.length < 2 + len) break;
      const pkt = buf.subarray(2, 2 + len);
      buf = buf.subarray(2 + len);
      udp.send(pkt, WG_PORT, '127.0.0.1');
    }
  });

  udp.on('message', (msg) => {
    if (sock.destroyed) return;
    const hdr = Buffer.allocUnsafe(2);
    hdr.writeUInt16BE(msg.length, 0);
    sock.write(Buffer.concat([hdr, msg]));
  });

  const cleanup = () => {
    try { udp.close(); } catch {}
    try { sock.destroy(); } catch {}
  };
  sock.on('error', cleanup);
  sock.on('close', cleanup);
  udp.on('error', cleanup);
});

server.listen(TCP_PORT, '0.0.0.0', () => {
  console.log(`wg-tcp-bridge listening on 0.0.0.0:${TCP_PORT} -> 127.0.0.1:${WG_PORT}`);
});
JSEOF

cat > /etc/systemd/system/wg-tcp-bridge.service << EOF
[Unit]
Description=WireGuard over TCP Bridge
After=network.target wg-quick@wg0.service

[Service]
Environment=TCP_PORT=${TCP_PORT}
Environment=WG_PORT=${WG_PORT}
ExecStart=${NODE_BIN} /usr/local/bin/wg-tcp-bridge.js
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now wg-tcp-bridge
command -v ufw >/dev/null && ufw allow "${TCP_PORT}/tcp" || true

ENDPOINT=$(curl -s -4 https://ifconfig.me || hostname -I | awk '{print $1}')
echo "wg-tcp-bridge active on ${ENDPOINT}:${TCP_PORT}"
if [ -f /etc/wireguard/clients/mypc.conf ]; then
  echo "===== COPY INTO MyVPN (Windows & Android) ====="
  sed "s|^Endpoint *=.*|Endpoint = 127.0.0.1:51820\n# wg-tcp: ${ENDPOINT}:${TCP_PORT}|" /etc/wireguard/clients/mypc.conf
fi
