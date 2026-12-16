#!/usr/bin/env bash
# Adds a device and prints its config + QR code.  Usage: sudo wg-add-client <name>
set -euo pipefail
NAME=${1:?usage: wg-add-client <name>}
WG_NET=10.8.0
WG_PORT=51820
cd /etc/wireguard
umask 077

# next free IP (.2 - .254)
USED=$(grep -ho "${WG_NET}\.[0-9]*" wg0.conf | awk -F. '{print $4}')
for i in $(seq 2 254); do echo "$USED" | grep -qx "$i" || { IP=$i; break; }; done

PRIV=$(wg genkey); PUB=$(echo "$PRIV" | wg pubkey)
ENDPOINT=$(curl -s -4 https://ifconfig.me || hostname -I | awk '{print $1}')

cat >> wg0.conf <<EOF

[Peer]
# ${NAME}
PublicKey = ${PUB}
AllowedIPs = ${WG_NET}.${IP}/32, fd00:10:8::${IP}/128
EOF
wg set wg0 peer "$PUB" allowed-ips "${WG_NET}.${IP}/32,fd00:10:8::${IP}/128"

cat > "clients/${NAME}.conf" <<EOF
[Interface]
PrivateKey = ${PRIV}
Address = ${WG_NET}.${IP}/32, fd00:10:8::${IP}/128
DNS = 1.1.1.1, 1.0.0.1
# 1280 works on mobile data (4G/5G) where the default 1420 silently drops packets
MTU = 1280

[Peer]
PublicKey = $(cat server.pub)
Endpoint = ${ENDPOINT}:${WG_PORT}
AllowedIPs = 0.0.0.0/0, ::/0
PersistentKeepalive = 25
EOF

cat "clients/${NAME}.conf"
qrencode -t ansiutf8 < "clients/${NAME}.conf"
