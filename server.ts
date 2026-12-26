import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import {
  buildChromeExtensionZipBuffer,
  getVerifiedExtensionRelays,
} from './server/extensionPackager.ts';
import {
  buildAppleDnsMobileConfig,
  findEmbeddedServerById,
  generateIosWarpConf,
  tuneOpenVpnForIosConnect,
} from './server/iosProvisioner.ts';
import { tryBuildSinkholeDnsWireResponse } from './server/movieboxDnsFilter.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const GITHUB_REPO = process.env.GITHUB_REPO || 'syedmeesum1/VPN';

const WARP_PRESETS = [
  {
    id: 'pk-4500',
    label: 'Pakistan Clean IP — Port 4500 (Recommended)',
    endpoint: '188.114.96.3:4500',
    note: 'Uses IPSec NAT-T UDP port 4500 on clean 188.114.96.x range; bypasses port 2408 ISP blocks.',
  },
  {
    id: 'pk-500',
    label: 'Pakistan Clean IP — Port 500 (IKEv2 Port)',
    endpoint: '188.114.97.3:500',
    note: 'Alternate Cloudflare edge block on UDP 500 for Jazz, Zong, and PTCL.',
  },
  {
    id: 'pk-854',
    label: 'Cloudflare Edge PoP — Port 4500 (Auto-Assigned)',
    endpoint: '162.159.192.1:4500',
    note: 'Uses Cloudflare primary Anycast PoP on UDP 4500 for low-latency YouTube & Telegram.',
  },
  {
    id: 'pk-1701',
    label: 'Mobile Data Fallback — Port 1701',
    endpoint: '162.159.195.1:1701',
    note: 'Useful on 4G/LTE mobile carriers where 2408 and 500 are filtered.',
  },
  {
    id: 'default-2408',
    label: 'Standard WARP — Port 2408',
    endpoint: '162.159.193.10:2408',
    note: 'Default Cloudflare WARP UDP port for unrestricted fiber networks.',
  },
] as const;

function getDnsPair(dnsMode?: string): [string, string] {
  if (dnsMode === 'adblock') return ['94.140.14.14', '94.140.15.15'];
  if (dnsMode === 'google') return ['8.8.8.8', '8.8.4.4'];
  return ['1.1.1.1', '8.8.8.8'];
}

function injectOpenVpnCleanDns(rawConfig: string, dnsMode?: string): string {
  const [d1, d2] = getDnsPair(dnsMode);
  const isTcp = /^\s*proto\s+tcp/im.test(rawConfig);
  const filtered = rawConfig
    .split(/\r?\n/)
    .filter((line) => {
      if (/^\s*(dhcp-option\s+dns|block-ipv6|inactive\s+|ping-exit\s+)\b/i.test(line)) return false;
      if (isTcp && /^\s*explicit-exit-notify\b/i.test(line)) return false;
      return true;
    })
    .join('\n')
    .trim();
  const hasKeepalive = /^\s*(keepalive|ping)\s+/im.test(filtered);
  const hasDataCiphers = /^\s*data-ciphers\s+/im.test(filtered);
  const cipherMatch = filtered.match(/^\s*cipher\s+([^\s]+)/im);
  const dataCipherLine =
    !hasDataCiphers && cipherMatch?.[1]
      ? `\ndata-ciphers AES-256-GCM:AES-128-GCM:CHACHA20-POLY1305:${cipherMatch[1].trim()}`
      : '';
  return `${filtered}${dataCipherLine}\ndhcp-option DNS ${d1}\ndhcp-option DNS ${d2}${hasKeepalive ? '' : '\nkeepalive 10 60'}\n`;
}

interface CachedVpnGate {
  fetchedAt: number;
  servers: Array<{
    id: string;
    name: string;
    country: string;
    countryCode: string;
    ip: string;
    port: number;
    proto: 'TCP' | 'UDP';
    isStealth443: boolean;
    speedNum: number;
    pingNum: number;
    sessions: number;
    region: string;
    config: string;
  }>;
}

let vpnGateCache: CachedVpnGate | null = null;
const CACHE_TTL_MS = 3 * 60 * 1000;

interface RiseupCertCache {
  fetchedAt: number;
  caPem: string;
  certPem: string;
  keyPem: string;
}

let riseupCertCache: RiseupCertCache | null = null;
const RISEUP_CERT_TTL_MS = 6 * 60 * 60 * 1000;

async function fetchRiseupDedicatedRelays(): Promise<CachedVpnGate['servers']> {
  try {
    if (!riseupCertCache || Date.now() - riseupCertCache.fetchedAt > RISEUP_CERT_TTL_MS) {
      const [caRes, certRes] = await Promise.all([
        fetch('https://black.riseup.net/ca.crt', { signal: AbortSignal.timeout(6500) }),
        fetch('https://api.black.riseup.net/3/cert', { method: 'POST', signal: AbortSignal.timeout(6500) }),
      ]);
      if (!caRes.ok || !certRes.ok) return [];
      const caPem = (await caRes.text()).trim();
      const bundle = await certRes.text();
      const keyMatch = bundle.match(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]+?-----END [A-Z ]*PRIVATE KEY-----/);
      const certMatch = bundle.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/);
      if (!caPem.includes('BEGIN CERTIFICATE') || !keyMatch || !certMatch) return [];
      riseupCertCache = {
        fetchedAt: Date.now(),
        caPem,
        certPem: certMatch[0].trim(),
        keyPem: keyMatch[0].trim(),
      };
    }

    const eipRes = await fetch('https://api.black.riseup.net/3/config/eip-service.json', {
      signal: AbortSignal.timeout(6500),
    });
    if (!eipRes.ok) return [];
    const eip = (await eipRes.json()) as {
      locations?: Record<string, { country_code?: string; name?: string }>;
      gateways?: Array<{
        host?: string;
        ip_address?: string;
        location?: string;
        capabilities?: {
          transport?: Array<{ type?: string; protocols?: string[]; ports?: string[] }>;
        };
      }>;
    };

    const locs = eip.locations || {};
    const perLocationCount: Record<string, number> = {};
    const out: CachedVpnGate['servers'] = [];

    const countryLabels: Record<string, string> = {
      US: 'United States',
      NL: 'Europe (NL / Germany Hub)',
      FR: 'France • Europe',
      DE: 'Germany • Europe',
      CA: 'Canada',
      GB: 'United Kingdom',
    };

    for (const gw of eip.gateways || []) {
      const ip = (gw.ip_address || '').trim();
      const locKey = gw.location || 'Global';
      const locInfo = locs[locKey] || {};
      const cc = (locInfo.country_code || 'US').toUpperCase();
      const city = locInfo.name || locKey;
      if (!ip) continue;

      const ovpnTransport = (gw.capabilities?.transport || []).find(
        (t) => t.type === 'openvpn' && (t.protocols || []).includes('tcp')
      );
      if (!ovpnTransport) continue;

      perLocationCount[locKey] = (perLocationCount[locKey] || 0) + 1;
      const limit = cc === 'NL' ? 3 : 2;
      if (perLocationCount[locKey] > limit) continue;

      const ports = ovpnTransport.ports || [];
      // Strictly require TCP 443 — Pakistani 4G SIM DPI sends TCP RST (NETWORK_RECV_ERROR) on port 1194 & transparent-proxies port 80
      if (!ports.includes('443')) continue;
      const chosenPort = 443;
      const countryTitle = countryLabels[cc] || city;
      const idx = perLocationCount[locKey];

      const ovpnCfg = [
        'client',
        'dev tun',
        'proto tcp',
        `remote ${ip} ${chosenPort}`,
        'resolv-retry infinite',
        'nobind',
        'persist-key',
        'remote-cert-tls server',
        'cipher AES-256-GCM',
        'data-ciphers AES-256-GCM:AES-128-GCM:CHACHA20-POLY1305',
        'auth SHA512',
        'tls-version-min 1.2',
        'keepalive 10 45',
        `<ca>\n${riseupCertCache.caPem}\n</ca>`,
        `<cert>\n${riseupCertCache.certPem}\n</cert>`,
        `<key>\n${riseupCertCache.keyPem}\n</key>`,
      ].join('\n');

      out.push({
        id: `riseup-${cc.toLowerCase()}-${ip.replace(/\./g, '-')}-${chosenPort}`,
        name: `${countryTitle} — ${city} #${idx}`,
        country: countryTitle,
        countryCode: cc,
        ip,
        port: chosenPort,
        proto: 'TCP',
        isStealth443: true,
        speedNum: 1000,
        pingNum: cc === 'NL' || cc === 'FR' || cc === 'DE' ? 135 : 190,
        sessions: 1,
        region:
          cc === 'NL'
            ? `NL / DE Germany Hub • TCP ${chosenPort} • 10 Gbps`
            : `${cc} • TCP ${chosenPort} • 10 Gbps Dedicated`,
        config: ovpnCfg,
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchLiveVpnGateServers() {
  if (vpnGateCache && Date.now() - vpnGateCache.fetchedAt < CACHE_TTL_MS && vpnGateCache.servers.length > 0) {
    return vpnGateCache.servers;
  }

  const [riseupServers, vgResult] = await Promise.allSettled([
    fetchRiseupDedicatedRelays(),
    fetch('https://www.vpngate.net/api/iphone/', {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) MyVPN/2.0',
        Accept: 'text/plain,*/*',
      },
      signal: AbortSignal.timeout(12000),
    }),
  ]);

  const dedicatedList = riseupServers.status === 'fulfilled' ? riseupServers.value : [];
  const parsedVg: CachedVpnGate['servers'] = [];

  if (vgResult.status === 'fulfilled' && vgResult.value.ok) {
    const text = await vgResult.value.text();
    const lines = text
      .split(/\r?\n/)
      .filter((l) => l && !l.startsWith('*') && !l.startsWith('#'));

    for (const line of lines) {
      const cols = line.split(',');
      if (cols.length < 15) continue;

      const ip = (cols[1] || '').trim();
      const pingNum = Number.parseInt(cols[3] || '999', 10) || 999;
      const speedBps = Number.parseInt(cols[4] || '0', 10) || 0;
      const speedNum = Number((speedBps / 1e6).toFixed(1));
      const rawCountry = (cols[5] || 'Unknown').trim();
      const country = rawCountry
        .replace('Korea Republic of', 'South Korea')
        .replace('Viet Nam', 'Vietnam');
      const countryCode = (cols[6] || 'UN').trim().toUpperCase();
      const sessions = Number.parseInt(cols[7] || '0', 10) || 0;
      const b64 = (cols[14] || '').trim();

      if (!ip || !b64 || speedNum < 2) continue;

      let rawCfg = '';
      try {
        rawCfg = Buffer.from(b64, 'base64').toString('utf8');
      } catch {
        continue;
      }

      if (!rawCfg.includes('remote ') || !rawCfg.includes('<ca>')) continue;

      const protoMatch = rawCfg.match(/^\s*proto\s+(tcp|udp)/im);
      const proto: 'TCP' | 'UDP' = protoMatch && protoMatch[1].toLowerCase().startsWith('tcp') ? 'TCP' : 'UDP';
      const remoteMatch = rawCfg.match(/^\s*remote\s+([^\s]+)(?:\s+(\d+))?/im);
      const port = remoteMatch && remoteMatch[2] ? Number.parseInt(remoteMatch[2], 10) : proto === 'TCP' ? 443 : 1194;
      if (port === 80) continue;
      const isStealth443 = proto === 'TCP' && port === 443;

      parsedVg.push({
        id: `vpngate-${ip.replace(/\./g, '-')}-${port}`,
        name: `${country} (${ip})`,
        country,
        countryCode,
        ip,
        port,
        proto,
        isStealth443: proto === 'TCP',
        speedNum,
        pingNum,
        sessions,
        region: `${countryCode} • ${isStealth443 ? `TCP ${port}` : `${proto} ${port}`} • ${speedNum} Mbps`,
        config: rawCfg,
      });
    }
  }

  const qualityScore = (s: CachedVpnGate['servers'][number]) =>
    (s.proto === 'TCP' && s.port === 443 ? 1200 : s.proto === 'TCP' ? 600 : 0) +
    Math.min(s.speedNum, 450) -
    s.pingNum * 0.6 -
    Math.min(s.sessions, 400) * 0.3;

  parsedVg.sort((a, b) => qualityScore(b) - qualityScore(a));

  // 2-Pass Country-Diverse Selection so Japan never crowds out US, Europe (DE/NL/RO/CH), or Asia (TH/KR/VN/TW)
  const nonJpByCountry: Record<string, CachedVpnGate['servers']> = {};
  const jpServers: CachedVpnGate['servers'] = [];

  for (const srv of parsedVg) {
    if (srv.countryCode === 'JP') {
      jpServers.push(srv);
    } else {
      nonJpByCountry[srv.countryCode] = nonJpByCountry[srv.countryCode] || [];
      if (nonJpByCountry[srv.countryCode].length < 3) {
        nonJpByCountry[srv.countryCode].push(srv);
      }
    }
  }

  const diverseNonJp = Object.values(nonJpByCountry).flat();
  diverseNonJp.sort((a, b) => qualityScore(b) - qualityScore(a));

  const combined = [...dedicatedList, ...diverseNonJp, ...jpServers.slice(0, 4)].slice(0, 36);
  if (combined.length === 0) {
    throw new Error('No active global OpenVPN servers available right now.');
  }

  vpnGateCache = {
    fetchedAt: Date.now(),
    servers: combined,
  };
  return combined;
}

async function startServer() {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '256kb' }));

  // Allow MyVPN Android & Windows clients to use this server as an unblocked mirror in Pakistan
  app.use('/api', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'MyVPN Stealth Suite', version: '1.0.42', timestamp: new Date().toISOString() });
  });

  // RFC 8484 DNS-over-HTTPS (DoH) MovieBox Zero-Ad Sinkhole + AdGuard Upstream Forwarder
  app.all(
    '/dns-query',
    express.raw({ type: ['application/dns-message', 'application/octet-stream'], limit: '2kb' }),
    async (req, res) => {
      try {
        let dnsBuf: Buffer | null = null;
        if (req.method === 'GET' && typeof req.query.dns === 'string') {
          const b64 = req.query.dns.trim().replace(/-/g, '+').replace(/_/g, '/');
          if (b64.length >= 16 && b64.length <= 1500 && /^[A-Za-z0-9+/=]*$/.test(b64)) {
            dnsBuf = Buffer.from(b64, 'base64');
          }
        } else if (req.method === 'POST' && Buffer.isBuffer(req.body)) {
          dnsBuf = req.body;
        }

        if (!dnsBuf || dnsBuf.length < 17 || dnsBuf.length > 1024) {
          res.status(400).type('text/plain').send('Invalid RFC 8484 DNS query');
          return;
        }

        const sinkholed = tryBuildSinkholeDnsWireResponse(dnsBuf);
        if (sinkholed) {
          res.setHeader('Content-Type', 'application/dns-message');
          res.setHeader('Cache-Control', 'public, max-age=60');
          res.status(200).send(sinkholed);
          return;
        }

        const upRes = await fetch('https://dns.adguard-dns.com/dns-query', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/dns-message',
            Accept: 'application/dns-message',
          },
          body: new Uint8Array(dnsBuf),
          signal: AbortSignal.timeout(3500),
        });

        if (!upRes.ok) {
          res.status(502).end();
          return;
        }
        const ansBuf = Buffer.from(await upRes.arrayBuffer());
        res.setHeader('Content-Type', 'application/dns-message');
        res.setHeader('Cache-Control', 'public, max-age=60');
        res.status(200).send(ansBuf);
      } catch {
        res.status(502).end();
      }
    }
  );

  app.get('/api/client-info', (req, res) => {
    const xff = String(req.headers['x-forwarded-for'] || '');
    const chain = xff
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const ip = chain[0] || req.socket.remoteAddress || 'Unknown';
    res.json({
      ip,
      forwardedChain: chain,
      userAgent: String(req.headers['user-agent'] || ''),
      relayRegion: 'Asia-Southeast (Singapore Cloud Relay)',
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/servers/vpngate', async (req, res) => {
    try {
      const dnsMode = typeof req.query.dns === 'string' ? req.query.dns : 'adblock';
      const rawServers = await fetchLiveVpnGateServers();
      const servers = rawServers.map((s) => ({
        ...s,
        config: injectOpenVpnCleanDns(s.config, dnsMode),
      }));
      res.json({
        count: servers.length,
        cachedAt: vpnGateCache ? new Date(vpnGateCache.fetchedAt).toISOString() : new Date().toISOString(),
        servers,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to fetch free VPNGate servers';
      res.status(502).json({ error: msg, servers: [] });
    }
  });

  app.post('/api/warp/generate', async (req, res) => {
    try {
      const presetId = typeof req.body?.endpointPreset === 'string' ? req.body.endpointPreset : 'pk-4500';
      const dnsMode = typeof req.body?.dnsMode === 'string' ? req.body.dnsMode : 'adblock';

      const chosenPreset = WARP_PRESETS.find((p) => p.id === presetId) || WARP_PRESETS[0];
      const [d1, d2] = getDnsPair(dnsMode);

      const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
      const pub = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
      const priv = privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32).toString('base64');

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
          model: 'Android',
          serial_number: '',
          locale: 'en_US',
        }),
        signal: AbortSignal.timeout(10000),
      });

      if (!cfRes.ok) {
        throw new Error(`Cloudflare WARP API returned HTTP ${cfRes.status}`);
      }

      const data = (await cfRes.json()) as {
        config?: {
          interface?: { addresses?: { v4?: string; v6?: string } };
          peers?: Array<{ public_key?: string; endpoint?: { v4?: string } }>;
        };
      };

      const v4 = data?.config?.interface?.addresses?.v4 || '172.16.0.2';
      const v6 = (data?.config?.interface?.addresses?.v6 || '').trim();
      const peerPub = data?.config?.peers?.[0]?.public_key;
      const rawPeerV4 = (data?.config?.peers?.[0]?.endpoint?.v4 || '').trim();
      const assignedPeerIp = rawPeerV4 ? rawPeerV4.split(':')[0] : '';

      if (!peerPub) {
        throw new Error('Cloudflare registration succeeded but peer public key was missing.');
      }

      const finalEndpoint =
        presetId === 'pk-854' && assignedPeerIp ? `${assignedPeerIp}:4500` : chosenPreset.endpoint;

      const dnsString =
        dnsMode === 'adblock'
          ? v6
            ? '94.140.14.14, 94.140.15.15, 2a10:50c0::ad1:ff, 2a10:50c0::ad2:ff'
            : '94.140.14.14, 94.140.15.15'
          : v6
            ? `${d1}, ${d2}, 2606:4700:4700::1111, 2606:4700:4700::1001`
            : `${d1}, ${d2}`;
      const addressString = v6 ? `${v4}/32, ${v6}/128` : `${v4}/32`;
      const allowedString = v6 ? '0.0.0.0/0, ::/0' : '0.0.0.0/0';

      // MTU = 1280 (RFC 9000 QUIC & RFC 8200 minimum) + Dual-Stack IPv6 capture (prevents GoBackend allowFamily leak)
      const wgConfig = [
        '[Interface]',
        `PrivateKey = ${priv}`,
        `Address = ${addressString}`,
        `DNS = ${dnsString}`,
        'MTU = 1280',
        '',
        '[Peer]',
        `PublicKey = ${peerPub}`,
        `AllowedIPs = ${allowedString}`,
        `Endpoint = ${finalEndpoint}`,
        'PersistentKeepalive = 25',
      ].join('\n');

      const qrDataUrl = await QRCode.toDataURL(wgConfig, {
        errorCorrectionLevel: 'M',
        margin: 2,
        width: 320,
        color: {
          dark: '#0B0F19',
          light: '#FFFFFF',
        },
      });

      res.json({
        profile: {
          id: `warp-${Date.now()}`,
          name: `WARP+ Dual-Stack (${finalEndpoint})`,
          region: 'Dual-Stack • MTU 1280 • QUIC Ready',
          countryCode: 'CF',
          endpoint: finalEndpoint,
          dns: `${d1}, ${d2}`,
          ipv4: v4,
          ipv6: v6 || '::',
          config: wgConfig,
        },
        qrDataUrl,
        allEndpoints: WARP_PRESETS,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to generate Cloudflare WARP config';
      res.status(502).json({ error: msg });
    }
  });

  app.post('/api/qr', async (req, res) => {
    try {
      const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
      if (!text) {
        res.status(400).json({ error: 'Config text is required' });
        return;
      }
      if (text.length > 2600) {
        res.status(400).json({
          error: 'Config is too large for a single QR code (OpenVPN certificates exceed QR limit — download .ovpn file instead).',
        });
        return;
      }
      const qrDataUrl = await QRCode.toDataURL(text, {
        errorCorrectionLevel: 'L',
        margin: 2,
        width: 320,
        color: {
          dark: '#0B0F19',
          light: '#FFFFFF',
        },
      });
      res.json({ qrDataUrl });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'QR generation failed';
      res.status(400).json({ error: msg });
    }
  });

  app.post('/api/stealth/script', (req, res) => {
    const rawClient = typeof req.body?.clientName === 'string' ? req.body.clientName : 'pk-phone';
    const clientName = rawClient.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 28) || 'pk-phone';

    const rawPort = Number.parseInt(String(req.body?.port || '443'), 10);
    const port = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 443;

    const allowedSnis = [
      'www.microsoft.com',
      'www.cloudflare.com',
      'www.bing.com',
      'dl.google.com',
      'aws.amazon.com',
    ];
    const reqSni = typeof req.body?.sni === 'string' ? req.body.sni.trim().toLowerCase() : 'www.microsoft.com';
    const sni = allowedSnis.includes(reqSni)
      ? reqSni
      : /^[a-z0-9.-]+\.[a-z]{2,}$/.test(reqSni)
        ? reqSni.slice(0, 64)
        : 'www.microsoft.com';

    const dnsMode = req.body?.dnsMode === 'cloudflare' ? 'cloudflare' : 'adblock';

    const oneLiner = `git clone https://github.com/${GITHUB_REPO}.git myvpn && cd myvpn/server && sudo bash setup-stealth.sh ${clientName} ${port} ${sni} ${dnsMode}`;
    const addDeviceCmd = `cd ~/myvpn/server && sudo bash setup-stealth.sh second-device ${port} ${sni} ${dnsMode}`;

    res.json({
      clientName,
      port,
      sni,
      dnsMode,
      dnsServers: getDnsPair(dnsMode).join(', '),
      oneLiner,
      addDeviceCmd,
    });
  });

  app.get('/api/download/server-script/:name', (req, res) => {
    const allowed: Record<string, string> = {
      'setup-stealth.sh': path.join(__dirname, 'server', 'setup-stealth.sh'),
      'setup.sh': path.join(__dirname, 'server', 'setup.sh'),
      'add-client.sh': path.join(__dirname, 'server', 'add-client.sh'),
      'setup-openvpn.sh': path.join(__dirname, 'server', 'setup-openvpn.sh'),
    };
    const target = allowed[req.params.name];
    if (!target || !fs.existsSync(target)) {
      res.status(404).json({ error: 'Script not found' });
      return;
    }
    res.setHeader('Content-Type', 'text/x-shellscript; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${req.params.name}"`);
    res.send(fs.readFileSync(target, 'utf8'));
  });

  app.get('/api/releases/latest', async (_req, res) => {
    const fallbackUrl = `https://github.com/${GITHUB_REPO}/releases`;
    let tagName: string | null = null;
    let publishedAt: string | null = null;
    let htmlUrl = fallbackUrl;
    let apkDownloadUrl: string | null = null;
    let apkName: string | null = null;
    let apkSizeMb: string | null = null;

    try {
      const ghRes = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'MyVPN-Android-Mobile',
        },
        signal: AbortSignal.timeout(6000),
      });

      if (ghRes.ok) {
        const rel = (await ghRes.json()) as {
          tag_name?: string;
          published_at?: string;
          html_url?: string;
          assets?: Array<{ name?: string; browser_download_url?: string; size?: number }>;
        };
        const apk = (rel.assets || []).find((a) => /\.apk$/i.test(a.name || ''));
        tagName = rel.tag_name || null;
        publishedAt = rel.published_at || null;
        htmlUrl = rel.html_url || fallbackUrl;
        apkDownloadUrl = apk?.browser_download_url || null;
        apkName = apk?.name || null;
        apkSizeMb = apk?.size ? (apk.size / (1024 * 1024)).toFixed(1) : null;
      }
    } catch {
      // fall through to zero-rate-limit HTML redirect resolver below
    }

    // Rate-limit-proof fallback: resolve https://github.com/<repo>/releases/latest 302 Location header
    if (!tagName || !apkDownloadUrl) {
      try {
        const redirRes = await fetch(`https://github.com/${GITHUB_REPO}/releases/latest`, {
          redirect: 'manual',
          headers: { 'User-Agent': 'MyVPN-Android-Mobile' },
          signal: AbortSignal.timeout(6000),
        });
        const loc = redirRes.headers.get('location') || '';
        const m = loc.match(/\/releases\/tag\/([^/?#]+)/);
        if (m?.[1]) {
          tagName = decodeURIComponent(m[1]);
          htmlUrl = `https://github.com/${GITHUB_REPO}/releases/tag/${tagName}`;
          apkName = 'MyVPN.apk';
          apkDownloadUrl = `https://github.com/${GITHUB_REPO}/releases/download/${tagName}/MyVPN.apk`;
        }
      } catch {
        // ignore offline
      }
    }

    let apkQrDataUrl: string | null = null;
    const qrTarget = apkDownloadUrl || fallbackUrl;
    try {
      apkQrDataUrl = await QRCode.toDataURL(qrTarget, {
        errorCorrectionLevel: 'M',
        margin: 2,
        width: 280,
        color: {
          dark: '#090D16',
          light: '#FFFFFF',
        },
      });
    } catch {
      // ignore QR error
    }

    res.json({
      repo: GITHUB_REPO,
      hasRelease: Boolean(tagName && apkDownloadUrl),
      tagName,
      publishedAt,
      htmlUrl,
      apkDownloadUrl,
      apkUrl: apkDownloadUrl,
      apkName,
      apkSizeMb,
      apkQrDataUrl,
    });
  });

  app.get('/api/extension/relays', async (_req, res) => {
    try {
      const relays = await getVerifiedExtensionRelays();
      res.json({
        count: relays.length,
        version: '1.0.42',
        updatedAt: new Date().toISOString(),
        relays,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to load extension relays';
      res.status(502).json({ error: msg, relays: [] });
    }
  });

  app.get('/api/extension/download', async (req, res) => {
    try {
      const extDir = path.join(__dirname, 'chrome-extension');
      if (!fs.existsSync(extDir)) {
        res.status(404).json({ error: 'Chrome extension directory not found' });
        return;
      }
      const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
      const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
      const originUrl = host ? `${proto}://${host}` : undefined;

      const zipBuf = await buildChromeExtensionZipBuffer(extDir, originUrl);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="MyVPN-Chrome-Extension.zip"');
      res.setHeader('Content-Length', String(zipBuf.length));
      res.send(zipBuf);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to build Chrome Extension ZIP';
      res.status(500).json({ error: msg });
    }
  });

  app.get('/api/ios/dns-shield.mobileconfig', (req, res) => {
    const rawMode = String(req.query.mode || 'adblock');
    const mode: 'cloudflare' | 'adblock' | 'moviebox' =
      rawMode === 'cloudflare' ? 'cloudflare' : rawMode === 'moviebox' ? 'moviebox' : 'adblock';
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      .split(',')[0]
      .trim()
      .replace(/[^a-zA-Z0-9.:-]/g, '');
    const customDoHUrl =
      mode === 'moviebox' && host ? `https://${host}/dns-query` : undefined;
    const xml = buildAppleDnsMobileConfig(mode, customDoHUrl);
    const filename =
      mode === 'moviebox'
        ? 'MyVPN-iOS-MovieBox-ZeroAd.mobileconfig'
        : mode === 'adblock'
          ? 'MyVPN-iOS-AdBlocker.mobileconfig'
          : 'MyVPN-iOS-1.1.1.1-Shield.mobileconfig';
    res.setHeader('Content-Type', 'application/x-apple-aspen-config; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(xml);
  });

  app.get('/api/ios/warp.conf', async (req, res) => {
    try {
      const preset = typeof req.query.preset === 'string' ? req.query.preset : 'pk-4500';
      const dns = typeof req.query.dns === 'string' ? req.query.dns : 'adblock';
      const conf = await generateIosWarpConf(preset, dns);
      res.setHeader('Content-Type', 'application/x-wireguard-profile; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="MyVPN-iOS-WARP.conf"');
      res.send(conf);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to generate iOS WARP+ tunnel';
      res.status(502).json({ error: msg });
    }
  });

  app.get('/api/ios/openvpn/:serverFile', async (req, res) => {
    try {
      const rawParam = String(req.params.serverFile || '').replace(/\.ovpn$/i, '');
      const dns = typeof req.query.dns === 'string' ? req.query.dns : 'adblock';

      let hit: { id: string; countryCode: string; country: string; config: string } | null = null;
      if (vpnGateCache && vpnGateCache.servers.length > 0) {
        const live = vpnGateCache.servers.find((s) => s.id === rawParam);
        if (live?.config) {
          hit = {
            id: live.id,
            countryCode: live.countryCode,
            country: live.country,
            config: live.config,
          };
        }
      }
      if (!hit) {
        hit = findEmbeddedServerById(path.join(__dirname, 'public'), rawParam);
      }
      if (!hit) {
        const liveList = await fetchLiveVpnGateServers();
        const found = liveList.find((s) => s.id === rawParam) || liveList[0];
        if (found?.config) {
          hit = {
            id: found.id,
            countryCode: found.countryCode,
            country: found.country,
            config: found.config,
          };
        }
      }

      if (!hit) {
        res.status(404).json({ error: 'iOS OpenVPN server profile not found' });
        return;
      }

      const iosOvpn = tuneOpenVpnForIosConnect(hit.config, dns);
      const safeCc = hit.countryCode.replace(/[^A-Z0-9]/gi, '').toUpperCase() || 'GLOBAL';
      res.setHeader('Content-Type', 'application/x-openvpn-profile; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="MyVPN-iOS-${safeCc}.ovpn"`
      );
      res.send(iosOvpn);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to export iOS OpenVPN profile';
      res.status(500).json({ error: msg });
    }
  });

  app.get('/ios/:fileName', (req, res, next) => {
    const safeName = path.basename(String(req.params.fileName || ''));
    if (!safeName || !/\.(conf|ovpn|mobileconfig)$/i.test(safeName)) {
      next();
      return;
    }
    const candidatePublic = path.join(__dirname, 'public', 'ios', safeName);
    const candidateDist = path.join(__dirname, 'dist', 'ios', safeName);
    const targetPath = fs.existsSync(candidatePublic)
      ? candidatePublic
      : fs.existsSync(candidateDist)
        ? candidateDist
        : null;
    if (!targetPath) {
      res.status(404).json({ error: 'iOS file not found' });
      return;
    }
    if (safeName.endsWith('.mobileconfig')) {
      res.setHeader('Content-Type', 'application/x-apple-aspen-config; charset=utf-8');
    } else if (safeName.endsWith('.conf')) {
      res.setHeader('Content-Type', 'application/x-wireguard-profile; charset=utf-8');
    } else {
      res.setHeader('Content-Type', 'application/x-openvpn-profile; charset=utf-8');
    }
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.sendFile(targetPath);
  });

  const distPath = path.join(__dirname, 'dist');
  const isProd = process.env.NODE_ENV === 'production';

  if (isProd && fs.existsSync(distPath)) {
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`MyVPN Stealth Suite running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
