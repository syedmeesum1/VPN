export type DnsMode = 'adblock' | 'cloudflare' | 'google';

export type WarpPresetId = 'pk-4500' | 'pk-500' | 'pk-854' | 'pk-1701' | 'default-2408';

export interface VpnServerProfile {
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
}

export interface WarpGenerateResponse {
  profile: {
    id: string;
    name: string;
    region: string;
    countryCode: string;
    endpoint: string;
    dns: string;
    ipv4: string;
    ipv6: string;
    config: string;
  };
  qrDataUrl: string;
  allEndpoints: { id: WarpPresetId; label: string; endpoint: string; note: string }[];
}

export interface ClientInfoResponse {
  ip: string;
  forwardedChain: string[];
  userAgent: string;
  relayRegion: string;
  timestamp: string;
}

export interface ReleaseInfoResponse {
  repo: string;
  hasRelease: boolean;
  tagName: string | null;
  publishedAt: string | null;
  htmlUrl: string;
  apkDownloadUrl: string | null;
  apkName: string | null;
  apkSizeMb: string | null;
  apkQrDataUrl?: string | null;
}

export interface ExtensionRelayItem {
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

export interface ExtensionRelaysResponse {
  count: number;
  version: string;
  updatedAt: string;
  relays: ExtensionRelayItem[];
}

