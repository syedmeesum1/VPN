#!/usr/bin/env bash
# WireGuard server setup for Ubuntu/Debian. Run as root on a fresh VPS:
#   sudo bash setup.sh
set -euo pipefail

WG_PORT=51820
WG_NET=10.8.0
IFACE=$(ip route show default | awk '{print $5; exit}')

apt-get update
apt-get install -y wireguard qrencode iptables

mkdir -p /etc/wireguard/clients
cd /etc/wireguard
umask 077
[ -f server.key ] || wg genkey | tee server.key | wg pubkey > server.pub

cat > wg0.conf <<EOF
[Interface]
Address = ${WG_NET}.1/24
ListenPort = ${WG_PORT}
PrivateKey = $(cat server.key)
PostUp   = iptables -A FORWARD -i wg0 -j ACCEPT; iptables -t nat -A POSTROUTING -o ${IFACE} -j MASQUERADE
PostDown = iptables -D FORWARD -i wg0 -j ACCEPT; iptables -t nat -D POSTROUTING -o ${IFACE} -j MASQUERADE
EOF

echo "net.ipv4.ip_forward=1" > /etc/sysctl.d/99-wireguard.conf
sysctl --system >/dev/null

systemctl enable --now wg-quick@wg0
command -v ufw >/dev/null && ufw allow ${WG_PORT}/udp || true

install -m 755 "$(dirname "$(readlink -f "$0")")/add-client.sh" /usr/local/bin/wg-add-client 2>/dev/null || true
echo "Server ready. Add a device with: sudo wg-add-client phone1"
