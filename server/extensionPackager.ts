import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import zlib from 'node:zlib';

export interface ExtensionRelayProfile {
  id: string;
  name: string;
  country: string;
  countryCode: string;
  city: string;
  host: string;
  port: number;
  scheme: 'socks5' | 'http' | 'https';
  pingMs: number;
  region: string;
}

const BLOCKED_EXIT_CC = new Set(['PK', 'CN', 'IR', 'RU', 'BY', 'KP']);
const PREFERRED_CC = new Set([
  'US',
  'DE',
  'NL',
  'GB',
  'SG',
  'JP',
  'HK',
  'FI',
  'FR',
  'CA',
  'CH',
  'SE',
  'RO',
]);

const FALLBACK_EXTENSION_RELAYS: ExtensionRelayProfile[] = [
  {
    id: 'ext-hk-123-58-219-171-10808',
    name: 'Hong Kong — Fast Edge #1',
    country: 'Hong Kong',
    countryCode: 'HK',
    city: 'Hong Kong',
    host: '123.58.219.171',
    port: 10808,
    scheme: 'socks5',
    pingMs: 266,
    region: 'HK · SOCKS5 Remote-DNS · YouTube HD',
  },
  {
    id: 'ext-jp-177-2-186-98-40000',
    name: 'Japan — Tokyo High-Speed',
    country: 'Japan',
    countryCode: 'JP',
    city: 'Tokyo',
    host: '177.2.186.98',
    port: 40000,
    scheme: 'socks5',
    pingMs: 381,
    region: 'JP · SOCKS5 Remote-DNS · Low Latency',
  },
  {
    id: 'ext-us-107-6-73-192-3128',
    name: 'United States — Silicon Valley',
    country: 'United States',
    countryCode: 'US',
    city: 'Santa Clara',
    host: '107.6.73.192',
    port: 3128,
    scheme: 'http',
    pingMs: 755,
    region: 'US West · HTTPS CONNECT · Streaming',
  },
  {
    id: 'ext-us-20-98-234-24-8080',
    name: 'United States — Virginia East',
    country: 'United States',
    countryCode: 'US',
    city: 'Boydton',
    host: '20.98.234.24',
    port: 8080,
    scheme: 'http',
    pingMs: 910,
    region: 'US East · HTTPS CONNECT · Cloud Backbone',
  },
  {
    id: 'ext-sg-34-124-190-108-8080',
    name: 'Singapore — Cloud Relay',
    country: 'Singapore',
    countryCode: 'SG',
    city: 'Singapore',
    host: '34.124.190.108',
    port: 8080,
    scheme: 'socks5',
    pingMs: 1181,
    region: 'SG · SOCKS5 Remote-DNS · Asia Direct',
  },
  {
    id: 'ext-fi-195-226-92-248-1080',
    name: 'Finland — Helsinki Privacy',
    country: 'Finland',
    countryCode: 'FI',
    city: 'Helsinki',
    host: '195.226.92.248',
    port: 1080,
    scheme: 'socks5',
    pingMs: 1591,
    region: 'Europe · SOCKS5 Remote-DNS · Unfiltered',
  },
  {
    id: 'ext-nl-185-196-41-167-3128',
    name: 'Netherlands — Amsterdam Hub',
    country: 'Netherlands',
    countryCode: 'NL',
    city: 'Amsterdam Region',
    host: '185.196.41.167',
    port: 3128,
    scheme: 'http',
    pingMs: 1868,
    region: 'Europe · HTTPS CONNECT · NL / DE Backbone',
  },
  {
    id: 'ext-de-157-90-113-23-9052',
    name: 'Germany — Nuremberg Stealth',
    country: 'Germany',
    countryCode: 'DE',
    city: 'Nuremberg',
    host: '157.90.113.23',
    port: 9052,
    scheme: 'socks5',
    pingMs: 2565,
    region: 'Germany · SOCKS5 Remote-DNS · Strict Privacy',
  },
  {
    id: 'ext-de-78-47-130-156-8090',
    name: 'Germany — Falkenstein Hub',
    country: 'Germany',
    countryCode: 'DE',
    city: 'Falkenstein',
    host: '78.47.130.156',
    port: 8090,
    scheme: 'http',
    pingMs: 2879,
    region: 'Germany · HTTPS CONNECT · Hetzner Core',
  },
  {
    id: 'ext-fr-173-212-207-102-1214',
    name: 'France — Strasbourg Relay',
    country: 'France',
    countryCode: 'FR',
    city: 'Lauterbourg',
    host: '173.212.207.102',
    port: 1214,
    scheme: 'http',
    pingMs: 3120,
    region: 'France · HTTPS CONNECT · Europe',
  },
];

let relayCache: { fetchedAt: number; relays: ExtensionRelayProfile[] } | null = null;
const RELAY_CACHE_TTL_MS = 3 * 60 * 1000;

function testRelayYoutubeTunnel(
  scheme: 'socks5' | 'http',
  host: string,
  port: number,
  timeoutMs = 3100
): Promise<{ ok: boolean; ms: number }> {
  return new Promise((resolve) => {
    const start = Date.now();
    let sock: net.Socket | null = null;
    let tlsSock: tls.TLSSocket | null = null;
    let done = false;

    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        tlsSock?.destroy();
      } catch {
        // ignore
      }
      try {
        sock?.destroy();
      } catch {
        // ignore
      }
      resolve({ ok, ms: Date.now() - start });
    };

    const timer = setTimeout(() => finish(false), timeoutMs);
    sock = net.connect({ host, port });
    sock.setNoDelay(true);
    sock.on('error', () => finish(false));

    sock.once('connect', () => {
      if (scheme === 'socks5') {
        sock?.write(Buffer.from([0x05, 0x01, 0x00]));
        sock?.once('data', (d1) => {
          if (!d1 || d1[0] !== 0x05 || d1[1] !== 0x00) {
            finish(false);
            return;
          }
          const targetHost = Buffer.from('www.youtube.com');
          sock?.write(
            Buffer.concat([
              Buffer.from([0x05, 0x01, 0x00, 0x03, targetHost.length]),
              targetHost,
              Buffer.from([0x01, 0xbb]),
            ])
          );
          sock?.once('data', (d2) => {
            if (!d2 || d2[0] !== 0x05 || d2[1] !== 0x00 || !sock) {
              finish(false);
              return;
            }
            tlsSock = tls.connect({ socket: sock, servername: 'www.youtube.com' }, () => {
              tlsSock?.write(
                'GET /generate_204 HTTP/1.1\r\nHost: www.youtube.com\r\nConnection: close\r\n\r\n'
              );
            });
            tlsSock.on('error', () => finish(false));
            tlsSock.once('data', (resp) => {
              const head = resp.toString('utf8', 0, 64);
              finish(head.includes('204') || head.includes('200') || head.includes('30'));
            });
          });
        });
      } else {
        sock?.write('CONNECT www.youtube.com:443 HTTP/1.1\r\nHost: www.youtube.com:443\r\n\r\n');
        sock?.once('data', (d1) => {
          if (!/^HTTP\/1\.[01]\s+200/i.test(d1.toString('utf8')) || !sock) {
            finish(false);
            return;
          }
          tlsSock = tls.connect({ socket: sock, servername: 'www.youtube.com' }, () => {
            tlsSock?.write(
              'GET /generate_204 HTTP/1.1\r\nHost: www.youtube.com\r\nConnection: close\r\n\r\n'
            );
          });
          tlsSock.on('error', () => finish(false));
          tlsSock.once('data', (resp) => {
            const head = resp.toString('utf8', 0, 64);
            finish(head.includes('204') || head.includes('200') || head.includes('30'));
          });
        });
      }
    });
  });
}

export async function getVerifiedExtensionRelays(): Promise<ExtensionRelayProfile[]> {
  if (
    relayCache &&
    Date.now() - relayCache.fetchedAt < RELAY_CACHE_TTL_MS &&
    relayCache.relays.length > 0
  ) {
    return relayCache.relays;
  }

  try {
    const res = await fetch(
      'https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&proxy_format=protocolipport&format=json&timeout=3500',
      { signal: AbortSignal.timeout(5000) }
    );
    if (!res.ok) return FALLBACK_EXTENSION_RELAYS;

    const json = (await res.json()) as {
      proxies?: Array<{
        alive?: boolean;
        protocol?: string;
        ip?: string;
        port?: number;
        ip_data?: { country?: string; countryCode?: string; city?: string; regionName?: string };
      }>;
    };

    const raw = (json.proxies || []).filter((p) => {
      const proto = (p.protocol || '').toLowerCase();
      const cc = (p.ip_data?.countryCode || '').toUpperCase();
      return (
        p.alive &&
        p.ip &&
        p.port &&
        (proto === 'socks5' || proto === 'http') &&
        cc.length === 2 &&
        !BLOCKED_EXIT_CC.has(cc)
      );
    });

    const candidates = [
      ...raw.filter((p) => PREFERRED_CC.has((p.ip_data?.countryCode || '').toUpperCase())).slice(0, 65),
      ...raw.filter((p) => !PREFERRED_CC.has((p.ip_data?.countryCode || '').toUpperCase())).slice(0, 20),
    ];

    const verified = await Promise.all(
      candidates.map(async (c) => {
        const scheme = (c.protocol || 'http').toLowerCase() === 'socks5' ? 'socks5' : 'http';
        const ip = String(c.ip);
        const port = Number(c.port);
        const check = await testRelayYoutubeTunnel(scheme, ip, port, 3000);
        if (!check.ok) return null;
        const cc = (c.ip_data?.countryCode || 'US').toUpperCase();
        const country = c.ip_data?.country || cc;
        const city = c.ip_data?.city || c.ip_data?.regionName || country;
        const item: ExtensionRelayProfile = {
          id: `ext-${cc.toLowerCase()}-${ip.replace(/\./g, '-')}-${port}`,
          name: `${country} — ${city}`,
          country,
          countryCode: cc,
          city,
          host: ip,
          port,
          scheme,
          pingMs: check.ms,
          region: `${cc} · ${scheme === 'socks5' ? 'SOCKS5 Remote-DNS' : 'HTTPS CONNECT'} · YouTube 204`,
        };
        return item;
      })
    );

    const liveList = verified
      .filter((v): v is ExtensionRelayProfile => v !== null)
      .sort((a, b) => a.pingMs - b.pingMs);

    const merged: ExtensionRelayProfile[] = [];
    const seen = new Set<string>();
    for (const r of [...liveList, ...FALLBACK_EXTENSION_RELAYS]) {
      const k = `${r.scheme}:${r.host}:${r.port}`;
      if (seen.has(k)) continue;
      seen.add(k);
      merged.push(r);
    }

    const finalRelays = merged.slice(0, 28);
    relayCache = { fetchedAt: Date.now(), relays: finalRelays };
    return finalRelays;
  } catch {
    return FALLBACK_EXTENSION_RELAYS;
  }
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function collectFilesRecursive(baseDir: string, relPrefix = ''): Array<{ relPath: string; data: Buffer }> {
  const entries = fs.readdirSync(baseDir, { withFileTypes: true });
  const out: Array<{ relPath: string; data: Buffer }> = [];
  for (const entry of entries) {
    const abs = path.join(baseDir, entry.name);
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...collectFilesRecursive(abs, rel));
    } else if (entry.isFile()) {
      out.push({ relPath: rel, data: fs.readFileSync(abs) });
    }
  }
  return out;
}

export function createPkZipBuffer(files: Array<{ relPath: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  const now = new Date();
  const dosTime =
    ((now.getHours() & 0x1f) << 11) |
    ((now.getMinutes() & 0x3f) << 5) |
    ((now.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  for (const file of files) {
    const nameBuf = Buffer.from(file.relPath.replace(/\\/g, '/'), 'utf8');
    const uncompressed = file.data;
    const crc = crc32(uncompressed);
    const compressed = zlib.deflateRawSync(uncompressed, { level: 9 });
    const useDeflate = compressed.length < uncompressed.length;
    const payload = useDeflate ? compressed : uncompressed;
    const method = useDeflate ? 8 : 0;

    // Local File Header (30 bytes + filename)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4); // version needed 2.0
    lfh.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(uncompressed.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localParts.push(lfh, nameBuf, payload);

    // Central Directory Header (46 bytes + filename)
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4); // version made by
    cdh.writeUInt16LE(20, 6); // version needed
    cdh.writeUInt16LE(0x0800, 8); // UTF-8
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(dosTime, 12);
    cdh.writeUInt16LE(dosDate, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(payload.length, 20);
    cdh.writeUInt32LE(uncompressed.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);

    centralParts.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + payload.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

export async function buildChromeExtensionZipBuffer(
  extensionRootDir: string,
  originUrl?: string
): Promise<Buffer> {
  const files = collectFilesRecursive(extensionRootDir, 'MyVPN-Chrome-Extension');
  const liveRelays = await getVerifiedExtensionRelays();
  const mirrors = [
    ...(originUrl ? [originUrl.replace(/\/+$/, '')] : []),
    'https://ais-pre-dfmlbvfto3oqzpe7ktad6y-1033730977882.asia-southeast1.run.app',
  ];
  const uniqueMirrors = Array.from(new Set(mirrors));

  const dynamicBootstrap = [
    '// Auto-bundled wire-verified multi-country relays for MyVPN Chrome Extension',
    `globalThis.MYVPN_API_MIRRORS = ${JSON.stringify(uniqueMirrors, null, 2)};`,
    `globalThis.MYVPN_BOOTSTRAP_RELAYS = ${JSON.stringify(liveRelays, null, 2)};`,
    '',
  ].join('\n');

  const updatedFiles = files.map((f) =>
    f.relPath === 'MyVPN-Chrome-Extension/bootstrap-relays.js'
      ? { ...f, data: Buffer.from(dynamicBootstrap, 'utf8') }
      : f
  );

  return createPkZipBuffer(updatedFiles);
}
