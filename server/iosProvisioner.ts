import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface IosWarpPreset {
  id: string;
  label: string;
  endpoint: string;
}

export const IOS_WARP_PRESETS: IosWarpPreset[] = [
  {
    id: 'pk-4500',
    label: 'Clean Edge UDP 4500 (Recommended for iPhone Wi-Fi & 4G)',
    endpoint: '188.114.96.3:4500',
  },
  {
    id: 'pk-500',
    label: 'IKEv2 Port UDP 500 (PTCL / Jazz / Zong)',
    endpoint: '188.114.97.3:500',
  },
  {
    id: 'pk-1701',
    label: 'Cellular 4G/5G SIM Port UDP 1701',
    endpoint: '162.159.195.1:1701',
  },
];

export function buildAppleDnsMobileConfig(
  mode: 'cloudflare' | 'adblock' | 'moviebox' = 'cloudflare',
  customDoHUrl?: string
): string {
  const isMovieBox = mode === 'moviebox' && Boolean(customDoHUrl);
  const isAdblock = mode === 'adblock' || mode === 'moviebox';
  const serverUrl = isMovieBox
    ? String(customDoHUrl)
    : isAdblock
      ? 'https://dns.adguard-dns.com/dns-query'
      : 'https://cloudflare-dns.com/dns-query';
  const ipv4A = isAdblock ? '94.140.14.14' : '1.1.1.1';
  const ipv4B = isAdblock ? '94.140.15.15' : '1.0.0.1';
  const ipv6A = isAdblock ? '2a10:50c0::ad1:ff' : '2606:4700:4700::1111';
  const ipv6B = isAdblock ? '2a10:50c0::ad2:ff' : '2606:4700:4700::1001';
  const title = isMovieBox
    ? 'MyVPN iOS MovieBox Zero-Ad DoH Shield'
    : isAdblock
      ? 'MyVPN iOS Encrypted DNS + AdBlock Shield'
      : 'MyVPN iOS 1.1.1.1 Encrypted DNS Shield';
  const payloadUuid = '7A9F4B1E-6C20-4B8E-9D31-8F52E104C9A1';
  const dnsUuid = isMovieBox
    ? '4E93C7D5-2F60-4B83-A012-7D5F3E29B8E3'
    : isAdblock
      ? '3D82B6C4-1E59-4A72-B901-6C4E2F18A7D2'
      : '2C71A5B3-0D48-4F61-A890-5B3D1E07F6C1';

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>DNSSettings</key>
      <dict>
        <key>DNSProtocol</key>
        <string>HTTPS</string>
        <key>ServerAddresses</key>
        <array>
          <string>${ipv4A}</string>
          <string>${ipv4B}</string>
          <string>${ipv6A}</string>
          <string>${ipv6B}</string>
        </array>
        <key>ServerURL</key>
        <string>${serverUrl}</string>
      </dict>
      <key>OnDemandRules</key>
      <array>
        <dict>
          <key>Action</key>
          <string>Connect</string>
        </dict>
      </array>
      <key>PayloadDescription</key>
      <string>Encrypts all iPhone &amp; iPad DNS traffic over HTTPS (DoH) to bypass ISP DNS poisoning and domain blocks.</string>
      <key>PayloadDisplayName</key>
      <string>${title}</string>
      <key>PayloadIdentifier</key>
      <string>com.example.myvpn.ios.dns.${mode}</string>
      <key>PayloadType</key>
      <string>com.apple.dnsSettings.managed</string>
      <key>PayloadUUID</key>
      <string>${dnsUuid}</string>
      <key>PayloadVersion</key>
      <integer>1</integer>
      <key>ProhibitDisablement</key>
      <false/>
    </dict>
  </array>
  <key>PayloadDescription</key>
  <string>MyVPN Native iOS Encrypted DNS-over-HTTPS Shield for iPhone and iPad (iOS 14+).</string>
  <key>PayloadDisplayName</key>
  <string>${title}</string>
  <key>PayloadIdentifier</key>
  <string>com.example.myvpn.ios.profile.${mode}</string>
  <key>PayloadOrganization</key>
  <string>MyVPN Personal Suite</string>
  <key>PayloadRemovalDisallowed</key>
  <false/>
  <key>PayloadType</key>
  <string>Configuration</string>
  <key>PayloadUUID</key>
  <string>${payloadUuid}</string>
  <key>PayloadVersion</key>
  <integer>1</integer>
</dict>
</plist>
`;
}

/**
 * OpenVPN3 (used by official OpenVPN Connect on iOS) strictly validates directives
 * and rejects unknown options like desktop-only `socket-flags`.
 * This tuner produces 100% OpenVPN Connect iOS v3-compliant profiles with
 * Slow-Net MTU 1360 anti-fragmentation and bufferbloat-tolerant keepalive.
 */
export function tuneOpenVpnForIosConnect(rawConfig: string, dnsMode = 'adblock'): string {
  const [d1, d2] =
    dnsMode === 'adblock' ? ['94.140.14.14', '94.140.15.15'] : ['1.1.1.1', '8.8.8.8'];
  const isTcp = /^\s*proto\s+tcp/im.test(rawConfig);

  const cleaned = rawConfig
    .split(/\r?\n/)
    .filter((line) => {
      if (
        /^\s*(dhcp-option\s+dns|block-ipv6|inactive\s+|ping\s+|ping-restart\s+|ping-exit\s+|keepalive\s+|tun-mtu\s+|mssfix\s+|socket-flags\s+)\b/i.test(
          line
        )
      ) {
        return false;
      }
      if (isTcp && /^\s*explicit-exit-notify\b/i.test(line)) return false;
      return true;
    })
    .join('\n')
    .trim();

  const hasDataCiphers = /^\s*data-ciphers\s+/im.test(cleaned);
  const cipherMatch = cleaned.match(/^\s*cipher\s+([^\s]+)/im);
  const fallbackCipher = cipherMatch?.[1]?.trim();
  const dataCipherLine = !hasDataCiphers
    ? `\ndata-ciphers CHACHA20-POLY1305:AES-128-GCM:AES-256-GCM${
        fallbackCipher ? `:${fallbackCipher}` : ''
      }`
    : '';

  return [
    `${cleaned}${dataCipherLine}`,
    'tun-mtu 1360',
    'keepalive 15 75',
    `dhcp-option DNS ${d1}`,
    `dhcp-option DNS ${d2}`,
    '',
  ].join('\n');
}

export async function generateIosWarpConf(presetId = 'pk-4500', dnsMode = 'cloudflare'): Promise<string> {
  const chosen = IOS_WARP_PRESETS.find((p) => p.id === presetId) || IOS_WARP_PRESETS[0];
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const pub = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
  const priv = privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32).toString('base64');

  try {
    const cfRes = await fetch('https://api.cloudflareclient.com/v0a2158/reg', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'okhttp/3.12.1',
      },
      body: JSON.stringify({
        key: pub,
        install_id: '',
        fcm_token: '',
        tos: new Date().toISOString(),
        model: 'iOS',
        serial_number: '',
        locale: 'en_US',
      }),
      signal: AbortSignal.timeout(8000),
    });

    if (!cfRes.ok) {
      throw new Error(`Cloudflare WARP registration returned HTTP ${cfRes.status}`);
    }

    const data = (await cfRes.json()) as {
      config?: {
        interface?: { addresses?: { v4?: string; v6?: string } };
        peers?: Array<{ public_key?: string }>;
      };
    };

    const v4 = data?.config?.interface?.addresses?.v4 || '172.16.0.2';
    const v6 = (data?.config?.interface?.addresses?.v6 || '').trim();
    const peerPub = data?.config?.peers?.[0]?.public_key;

    if (!peerPub) {
      throw new Error('Cloudflare WARP registration missing peer public key');
    }

    const dnsLine =
      dnsMode === 'adblock'
        ? v6
          ? '94.140.14.14, 94.140.15.15, 2a10:50c0::ad1:ff, 2a10:50c0::ad2:ff'
          : '94.140.14.14, 94.140.15.15'
        : v6
          ? '1.1.1.1, 1.0.0.1, 2606:4700:4700::1111, 2606:4700:4700::1001'
          : '1.1.1.1, 1.0.0.1';
    const addrLine = v6 ? `${v4}/32, ${v6}/128` : `${v4}/32`;
    const allowedLine = v6 ? '0.0.0.0/0, ::/0' : '0.0.0.0/0';

    return [
      '[Interface]',
      `PrivateKey = ${priv}`,
      `Address = ${addrLine}`,
      `DNS = ${dnsLine}`,
      'MTU = 1280',
      '',
      '[Peer]',
      `PublicKey = ${peerPub}`,
      `AllowedIPs = ${allowedLine}`,
      `Endpoint = ${chosen.endpoint}`,
      'PersistentKeepalive = 20',
      '',
    ].join('\n');
  } catch {
    const staticFallbackPath = path.join(process.cwd(), 'public', 'ios', 'MyVPN-iOS-WARP.conf');
    if (fs.existsSync(staticFallbackPath)) {
      let raw = fs.readFileSync(staticFallbackPath, 'utf8');
      raw = raw.replace(/^\s*Endpoint\s*=.*$/im, `Endpoint = ${chosen.endpoint}`);
      if (dnsMode === 'adblock') {
        raw = raw.replace(
          /^\s*DNS\s*=.*$/im,
          'DNS = 94.140.14.14, 94.140.15.15, 2a10:50c0::ad1:ff, 2a10:50c0::ad2:ff'
        );
      }
      return raw;
    }
    throw new Error('Unable to provision iOS WARP profile');
  }
}

export function findEmbeddedServerById(
  publicDir: string,
  serverId: string
): { id: string; countryCode: string; country: string; config: string } | null {
  try {
    const snapPath = path.join(publicDir, 'servers-global.json');
    if (!fs.existsSync(snapPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(snapPath, 'utf8'));
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.servers)
        ? parsed.servers
        : [];
    const hit = list.find((s: { id?: string }) => s?.id === serverId) || list[0];
    if (!hit?.config) return null;
    return {
      id: String(hit.id || 'ios-relay'),
      countryCode: String(hit.countryCode || 'US'),
      country: String(hit.country || 'Global'),
      config: String(hit.config),
    };
  } catch {
    return null;
  }
}
