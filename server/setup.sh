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
Address = ${WG_NET}.1/24, fd00:10:8::1/64
ListenPort = ${WG_PORT}
PrivateKey = $(cat server.key)
PostUp   = iptables -A FORWARD -i wg0 -j ACCEPT; iptables -A FORWARD -o wg0 -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT; iptables -t nat -A POSTROUTING -o ${IFACE} -j MASQUERADE; iptables -t mangle -A FORWARD -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu; ip6tables -A FORWARD -i wg0 -j REJECT --reject-with icmp6-adm-prohibited || true
PostDown = iptables -D FORWARD -i wg0 -j ACCEPT; iptables -D FORWARD -o wg0 -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT; iptables -t nat -D POSTROUTING -o ${IFACE} -j MASQUERADE; iptables -t mangle -D FORWARD -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu; ip6tables -D FORWARD -i wg0 -j REJECT --reject-with icmp6-adm-prohibited || true
EOF

cat > /etc/sysctl.d/99-wireguard.conf <<EOF
net.ipv4.ip_forward=1
net.core.default_qdisc=fq
net.ipv4.tcp_congestion_control=bbr
EOF
sysctl --system >/dev/null

systemctl enable --now wg-quick@wg0
if command -v ufw >/dev/null; then
  ufw allow ${WG_PORT}/udp || true
  # ufw drops forwarded packets by default, which lets the handshake succeed but blocks all traffic
  sed -i 's/^DEFAULT_FORWARD_POLICY=.*/DEFAULT_FORWARD_POLICY="ACCEPT"/' /etc/default/ufw
  ufw reload >/dev/null 2>&1 || true
fi

install -m 755 "$(dirname "$(readlink -f "$0")")/add-client.sh" /usr/local/bin/wg-add-client 2>/dev/null || true
echo "Server ready. Add a device with: sudo wg-add-client phone1"
