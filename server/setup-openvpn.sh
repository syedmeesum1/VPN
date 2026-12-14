#!/usr/bin/env bash
# OpenVPN TCP server setup for Ubuntu/Debian. Run as root on your VPS:
#   bash setup-openvpn.sh
set -euo pipefail

OVPN_PORT=${1:-1194}
IFACE=$(ip route show default | awk '{print $5; exit}')
ENDPOINT=$(curl -s -4 https://ifconfig.me || hostname -I | awk '{print $1}')

apt-get update
apt-get install -y openvpn easy-rsa iptables

rm -rf /etc/openvpn/easy-rsa
make-cadir /etc/openvpn/easy-rsa
cd /etc/openvpn/easy-rsa

export EASYRSA_BATCH=1
./easyrsa init-pki
./easyrsa build-ca nopass
./easyrsa gen-dh
./easyrsa build-server-full server nopass
./easyrsa build-client-full mypc nopass

mkdir -p /etc/openvpn/server
cp pki/ca.crt pki/dh.pem pki/issued/server.crt pki/private/server.key /etc/openvpn/server/
openvpn --genkey secret /etc/openvpn/server/ta.key

cat > /etc/openvpn/server/server.conf <<EOF
port ${OVPN_PORT}
proto tcp
dev tun
ca ca.crt
cert server.crt
key server.key
dh dh.pem
tls-crypt ta.key
server 10.9.0.0 255.255.255.0
push "redirect-gateway def1 bypass-dhcp"
push "dhcp-option DNS 1.1.1.1"
push "dhcp-option DNS 1.0.0.1"
keepalive 10 120
persist-key
persist-tun
verb 3
EOF

echo "net.ipv4.ip_forward=1" > /etc/sysctl.d/99-openvpn.conf
sysctl --system >/dev/null

iptables -C FORWARD -i tun+ -j ACCEPT 2>/dev/null || iptables -A FORWARD -i tun+ -j ACCEPT
iptables -C FORWARD -o tun+ -j ACCEPT 2>/dev/null || iptables -A FORWARD -o tun+ -j ACCEPT
iptables -t nat -C POSTROUTING -s 10.9.0.0/24 -o "${IFACE}" -j MASQUERADE 2>/dev/null || \
  iptables -t nat -A POSTROUTING -s 10.9.0.0/24 -o "${IFACE}" -j MASQUERADE

command -v ufw >/dev/null && ufw allow "${OVPN_PORT}/tcp" || true
systemctl enable --now openvpn-server@server

cat > /etc/openvpn/mypc.ovpn <<EOF
client
dev tun
proto tcp
remote ${ENDPOINT} ${OVPN_PORT}
resolv-retry infinite
nobind
persist-key
persist-tun
remote-cert-tls server
verb 3
<ca>
$(cat /etc/openvpn/server/ca.crt)
</ca>
<cert>
$(sed -n '/BEGIN CERTIFICATE/,/END CERTIFICATE/p' /etc/openvpn/easy-rsa/pki/issued/mypc.crt)
</cert>
<key>
$(cat /etc/openvpn/easy-rsa/pki/private/mypc.key)
</key>
<tls-crypt>
$(cat /etc/openvpn/server/ta.key)
</tls-crypt>
EOF

echo "===== COPY BELOW THIS LINE INTO MyVPN (.ovpn) ====="
cat /etc/openvpn/mypc.ovpn
