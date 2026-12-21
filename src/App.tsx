import React, { useEffect, useMemo, useState } from 'react';
import {
  Shield,
  Globe,
  Settings,
  Download,
  RefreshCw,
  Power,
  Search,
  ChevronRight,
  Smartphone,
  ExternalLink,
  Laptop,
  Copy,
  Check,
  Share,
} from 'lucide-react';
import type {
  ExtensionRelayItem,
  ExtensionRelaysResponse,
  ReleaseInfoResponse,
  VpnServerProfile,
  WarpGenerateResponse,
  WarpPresetId,
} from './types';
import { usePWAInstall } from './usePWAInstall';

type AppTab = 'connect' | 'locations' | 'settings' | 'ios' | 'extension' | 'apk';
type CompanionPanel = 'ios' | 'extension' | 'apk';
type ConnectionMode = 'smart' | 'stealth' | 'warp';
type DnsChoice = 'cloudflare' | 'adblock';
type RegionFilter = 'all' | 'fastest' | 'americas' | 'europe' | 'asia';

function countryFlag(cc?: string) {
  if (!cc || cc === 'CF') return '⚡';
  if (cc.length !== 2) return '🌐';
  return cc
    .toUpperCase()
    .replace(/./g, (c) => String.fromCodePoint(127397 + c.charCodeAt(0)));
}

function formatTimer(totalSec: number) {
  const h = String(Math.floor(totalSec / 3600)).padStart(2, '0');
  const m = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
  const s = String(totalSec % 60).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

export function App() {
  const { isInstallable, isInstalled, isIOS, isOnline, install } = usePWAInstall();

  const [activeTab, setActiveTab] = useState<AppTab>('ios');
  const [companionMode, setCompanionMode] = useState<CompanionPanel>('ios');
  const [showIosHomeGuide, setShowIosHomeGuide] = useState(false);

  const [connMode, setConnMode] = useState<ConnectionMode>('smart');
  const [dnsMode, setDnsMode] = useState<DnsChoice>('adblock');
  const [slowNetStabilizer, setSlowNetStabilizer] = useState(true);
  const [autoReconnect, setAutoReconnect] = useState(true);
  const [batteryUnrestricted, setBatteryUnrestricted] = useState(true);

  const [servers, setServers] = useState<VpnServerProfile[]>([]);
  const [selectedId, setSelectedId] = useState<string>('warp-primary');
  const [loadingServers, setLoadingServers] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [locationFilter, setLocationFilter] = useState<RegionFilter>('all');

  const [simConnected, setSimConnected] = useState(false);
  const [simConnecting, setSimConnecting] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);

  const [release, setRelease] = useState<ReleaseInfoResponse | null>(null);
  const [loadingRelease, setLoadingRelease] = useState(true);
  const [qrFailed, setQrFailed] = useState(false);

  const [extRelays, setExtRelays] = useState<ExtensionRelayItem[]>([]);
  const [loadingExtRelays, setLoadingExtRelays] = useState(true);
  const [copiedChromeUrl, setCopiedChromeUrl] = useState(false);

  // iOS WARP+ QR & Profile State
  const [iosWarpPreset, setIosWarpPreset] = useState<WarpPresetId>('pk-4500');
  const [iosWarpData, setIosWarpData] = useState<WarpGenerateResponse | null>(null);
  const [loadingIosWarp, setLoadingIosWarp] = useState(false);
  const [iosQrFailed, setIosQrFailed] = useState(false);
  const [copiedLinkKey, setCopiedLinkKey] = useState<string | null>(null);

  const warpBuiltin: VpnServerProfile = useMemo(
    () => ({
      id: 'warp-primary',
      name: 'Cloudflare WARP+ Dual-Stack',
      country: 'Cloudflare Edge',
      countryCode: 'CF',
      ip: '162.159.192.5',
      port: 4500,
      proto: 'UDP',
      isStealth443: false,
      speedNum: 420,
      pingNum: 38,
      sessions: 1,
      region: 'Dual-Stack · MTU 1280 · QUIC Ready',
      config: '',
    }),
    []
  );

  const loadMobileRelays = async () => {
    setLoadingServers(true);
    try {
      let fallbackGlobal: VpnServerProfile[] = [];
      try {
        const snapRes = await fetch('/servers-global.json');
        if (snapRes.ok) {
          const snapJson = await snapRes.json();
          const arr = Array.isArray(snapJson)
            ? snapJson
            : Array.isArray(snapJson?.servers)
              ? snapJson.servers
              : [];
          if (arr.length > 0) {
            fallbackGlobal = arr as VpnServerProfile[];
            setServers((prev) =>
              prev.length <= 1 ? [...fallbackGlobal, warpBuiltin] : prev
            );
            setSelectedId((prev) =>
              prev === 'warp-primary' && fallbackGlobal[0]?.id ? fallbackGlobal[0].id : prev
            );
          }
        }
      } catch {
        // continue to live API
      }

      const res = await fetch('/api/servers/vpngate');
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.servers) && data.servers.length > 0) {
          const incoming = (data.servers as VpnServerProfile[]).slice(0, 34);
          setServers([...incoming, warpBuiltin]);
          if (incoming[0]?.id) setSelectedId(incoming[0].id);
          return;
        }
      }
      if (fallbackGlobal.length > 0) {
        setServers([...fallbackGlobal, warpBuiltin]);
      } else {
        setServers([warpBuiltin]);
      }
    } catch {
      setServers((prev) => (prev.length > 0 ? prev : [warpBuiltin]));
    } finally {
      setLoadingServers(false);
    }
  };

  const loadApkRelease = async () => {
    setLoadingRelease(true);
    setQrFailed(false);
    try {
      const res = await fetch('/api/releases/latest');
      if (res.ok) {
        const data = (await res.json()) as ReleaseInfoResponse;
        setRelease(data);
      }
    } catch {
      // keep fallback link
    } finally {
      setLoadingRelease(false);
    }
  };

  const loadExtensionRelays = async () => {
    setLoadingExtRelays(true);
    try {
      const res = await fetch('/api/extension/relays');
      if (res.ok) {
        const data = (await res.json()) as ExtensionRelaysResponse;
        if (Array.isArray(data?.relays) && data.relays.length > 0) {
          setExtRelays(data.relays);
        }
      }
    } catch {
      // keep existing relays
    } finally {
      setLoadingExtRelays(false);
    }
  };

  const generateFreshIosWarpQr = async (presetOverride?: WarpPresetId) => {
    const targetPreset = presetOverride || iosWarpPreset;
    setLoadingIosWarp(true);
    setIosQrFailed(false);
    try {
      const res = await fetch('/api/warp/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          endpointPreset: targetPreset,
          dnsMode,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as WarpGenerateResponse;
        setIosWarpData(data);
      }
    } catch {
      // direct .conf endpoint still works on click
    } finally {
      setLoadingIosWarp(false);
    }
  };

  useEffect(() => {
    loadMobileRelays();
    loadApkRelease();
    loadExtensionRelays();
    generateFreshIosWarpQr('pk-4500');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!simConnected) {
      setElapsedSec(0);
      return;
    }
    const id = window.setInterval(() => {
      setElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [simConnected]);

  const handleSelectNav = (tab: AppTab) => {
    setActiveTab(tab);
    if (tab === 'ios') setCompanionMode('ios');
    if (tab === 'extension') setCompanionMode('extension');
    if (tab === 'apk') setCompanionMode('apk');
  };

  const handleCopyChromeExtensionsUrl = async () => {
    try {
      await navigator.clipboard.writeText('chrome://extensions');
      setCopiedChromeUrl(true);
      window.setTimeout(() => setCopiedChromeUrl(false), 1800);
    } catch {
      setCopiedChromeUrl(false);
    }
  };

  const handleCopyDirectLink = async (key: string, url: string) => {
    try {
      const fullUrl = url.startsWith('http') ? url : `${window.location.origin}${url}`;
      await navigator.clipboard.writeText(fullUrl);
      setCopiedLinkKey(key);
      window.setTimeout(() => {
        setCopiedLinkKey((prev) => (prev === key ? null : prev));
      }, 1800);
    } catch {
      setCopiedLinkKey(null);
    }
  };

  const handleInstallHomeScreenApp = async () => {
    if (isInstallable) {
      await install();
      return;
    }
    setShowIosHomeGuide(true);
  };

  const allServers = servers.length > 0 ? servers : [warpBuiltin];
  const activeServer = allServers.find((s) => s.id === selectedId) || allServers[0];
  const activeOvpnServer =
    allServers.find((s) => s.id === selectedId && s.id !== 'warp-primary') ||
    allServers.find((s) => s.id !== 'warp-primary') ||
    activeServer;

  const countryCount = useMemo(
    () => new Set(allServers.map((s) => s.countryCode).filter((c) => c && c !== 'CF')).size,
    [allServers]
  );

  const extCountryCount = useMemo(
    () => new Set(extRelays.map((r) => r.countryCode)).size,
    [extRelays]
  );

  const filteredServers = useMemo(() => {
    const base = allServers.filter((srv) => {
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const match =
          srv.name.toLowerCase().includes(q) ||
          (srv.country || '').toLowerCase().includes(q) ||
          (srv.region || '').toLowerCase().includes(q) ||
          srv.countryCode.toLowerCase().includes(q) ||
          (srv.ip || '').toLowerCase().includes(q);
        if (!match) return false;
      }
      const cc = (srv.countryCode || '').toUpperCase();
      if (locationFilter === 'americas') return ['US', 'CA', 'BR', 'MX'].includes(cc);
      if (locationFilter === 'europe') {
        return ['DE', 'NL', 'FR', 'GB', 'CH', 'RO', 'SE', 'PL', 'IT', 'ES'].includes(cc);
      }
      if (locationFilter === 'asia') {
        return ['TH', 'KR', 'VN', 'TW', 'SG', 'IN', 'ID', 'JP'].includes(cc);
      }
      return true;
    });

    if (locationFilter === 'fastest') {
      return [...base].sort((a, b) => (a.pingNum || 999) - (b.pingNum || 999));
    }
    return base;
  }, [allServers, searchQuery, locationFilter]);

  const handleToggleConnect = () => {
    if (simConnecting) return;
    if (simConnected) {
      setSimConnected(false);
      return;
    }
    setSimConnecting(true);
    window.setTimeout(() => {
      setSimConnecting(false);
      setSimConnected(true);
    }, 350);
  };

  const handleHotSwitch = (srv: VpnServerProfile) => {
    setSelectedId(srv.id);
    setActiveTab('connect');
    setSimConnecting(true);
    window.setTimeout(() => {
      setSimConnecting(false);
      setSimConnected(true);
    }, 300);
  };

  const handleHopNext = () => {
    const others = allServers.filter((s) => s.id !== activeServer.id);
    if (others.length === 0) return;
    const next =
      connMode === 'stealth'
        ? others.find((s) => s.isStealth443) || others[0]
        : others[0];
    handleHotSwitch(next);
  };

  const apkDirectHref =
    release?.apkDownloadUrl ||
    'https://github.com/syedmeesum1/VPN/releases/latest/download/MyVPN.apk';
  const extensionZipHref = '/api/extension/download';
  const iosWarpConfHref = `/api/ios/warp.conf?preset=${encodeURIComponent(iosWarpPreset)}&dns=${encodeURIComponent(dnsMode)}`;
  const iosOvpnHref = `/api/ios/openvpn/${encodeURIComponent(activeOvpnServer.id)}.ovpn?dns=${encodeURIComponent(dnsMode)}`;
  const iosMobileConfigHref = `/api/ios/dns-shield.mobileconfig?mode=${encodeURIComponent(dnsMode)}`;

  const leftScreenTab: 'connect' | 'locations' | 'settings' =
    activeTab === 'locations' || activeTab === 'settings' ? activeTab : 'connect';

  const isCompanionFocusedOnMobile =
    activeTab === 'ios' || activeTab === 'extension' || activeTab === 'apk';

  const headerPrimaryHref =
    companionMode === 'apk'
      ? apkDirectHref
      : companionMode === 'extension'
        ? extensionZipHref
        : iosWarpConfHref;

  const headerPrimaryLabel =
    companionMode === 'apk'
      ? 'Download APK'
      : companionMode === 'extension'
        ? 'Download Extension'
        : 'Get iOS Profile';

  return (
    <div className="min-h-screen w-full overflow-x-hidden bg-[#090D16] text-slate-100 flex flex-col pb-20 lg:pb-0">
      {/* Top Bar Contract: Zone 1 Wordmark — Zone 2 Single-Line Nav Links — Zone 3 Primary Action */}
      <header className="sticky top-0 z-30 h-[52px] px-4 sm:px-8 border-b border-[#222F48]/80 bg-[#090D16]/90 backdrop-blur-md flex items-center justify-between gap-4 sm:gap-8">
        <button
          type="button"
          onClick={() => handleSelectNav('connect')}
          className="font-display text-base sm:text-lg font-bold tracking-tight text-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
        >
          MyVPN
        </button>

        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-400">
          {(
            [
              { id: 'connect', label: 'Connect' },
              { id: 'locations', label: 'Locations' },
              { id: 'ios', label: 'iOS / iPhone' },
              { id: 'extension', label: 'Chrome Ext' },
              { id: 'apk', label: 'Android APK' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => handleSelectNav(item.id)}
              className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === item.id
                  ? 'text-[#00D2B4] underline underline-offset-8 decoration-2'
                  : 'hover:text-slate-100'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <div className="shrink-0">
          <a
            href={headerPrimaryHref}
            target={companionMode === 'apk' ? '_blank' : undefined}
            rel={companionMode === 'apk' ? 'noopener noreferrer' : undefined}
            className="min-h-[40px] px-3.5 sm:px-4 py-2 rounded-xl bg-[#00D2B4] text-[#05221D] text-xs font-bold inline-flex items-center gap-1.5 sm:gap-2 hover:bg-[#19e3c6] transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5 shrink-0" />
            <span>{headerPrimaryLabel}</span>
          </a>
        </div>
      </header>

      {/* Non-intrusive offline indicator for installed iOS/Android PWA */}
      {!isOnline && (
        <div className="bg-amber-500/15 border-b border-amber-400/30 px-4 py-2 text-center text-xs text-amber-200">
          Offline Mode — Cached locations and profiles remain accessible.
        </div>
      )}

      {/* Responsive Mobile-First & 1440px Desktop 2-Column Workspace */}
      <main className="flex-1 w-full max-w-6xl mx-auto px-3.5 sm:px-8 py-4 sm:py-6 lg:py-10">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-stretch">
          {/* Left Column: Interactive VPN Tunnel Console */}
          <section
            className={`lg:col-span-7 min-w-0 rounded-2xl sm:rounded-3xl bg-[#121929] border border-[#222F48] p-4 sm:p-7 flex flex-col justify-between ${
              isCompanionFocusedOnMobile ? 'hidden lg:flex' : 'flex'
            }`}
          >
            <div className="flex items-center justify-between gap-3 pb-4 border-b border-[#222F48]">
              <div className="min-w-0 flex-1">
                <h1 className="text-base sm:text-lg font-bold text-slate-50 tracking-tight truncate">
                  MyVPN Personal Tunnel
                </h1>
                <p className="text-xs text-slate-400 mt-0.5 font-mono tabular-nums truncate">
                  {release?.tagName || 'v1.0.41'} · {Math.max(countryCount, 9)} Countries · MovieBox Zero-Ad Shield
                </p>
              </div>
              <span
                className={`text-xs font-mono font-semibold tabular-nums whitespace-nowrap shrink-0 ${
                  simConnecting
                    ? 'text-amber-400'
                    : simConnected
                      ? 'text-[#00D2B4]'
                      : 'text-slate-400'
                }`}
              >
                {simConnecting ? 'Connecting' : simConnected ? 'Protected' : 'Disconnected'}
              </span>
            </div>

            {/* SCREEN 1: CONNECT */}
            {leftScreenTab === 'connect' && (
              <div className="py-4 sm:py-5 space-y-5 sm:space-y-6 flex-1 flex flex-col justify-between">
                <div>
                  <div className="grid grid-cols-3 gap-1 sm:gap-1.5 p-1 rounded-2xl bg-[#090D16] border border-[#222F48]">
                    {(
                      [
                        { id: 'smart', label: 'Smart Auto' },
                        { id: 'stealth', label: 'Stealth 443' },
                        { id: 'warp', label: 'WARP+ Fast' },
                      ] as const
                    ).map((m) => {
                      const active = connMode === m.id;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => {
                            setConnMode(m.id);
                            if (m.id === 'warp') setSelectedId('warp-primary');
                            if (m.id === 'stealth') {
                              const st = allServers.find((s) => s.isStealth443);
                              if (st) setSelectedId(st.id);
                            }
                          }}
                          className={`min-h-[44px] px-2 sm:px-3 py-2 rounded-xl text-[11.5px] sm:text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            active
                              ? 'bg-[#00D2B4] text-[#05221D]'
                              : 'text-slate-400 hover:text-slate-100'
                          }`}
                        >
                          {m.label}
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-xs text-slate-400 text-center mt-2">
                    {connMode === 'smart'
                      ? 'Instant low-ping connect across US, Europe / Germany Hub & Asia'
                      : connMode === 'stealth'
                        ? 'Encrypted TCP-443 & SOCKS5 tunnel for strict Wi-Fi & SIM firewalls'
                        : 'Cloudflare Dual-Stack MTU 1280 tunnel for iPhone, Android & YouTube HD'}
                  </p>
                </div>

                <div className="flex flex-col items-center py-1 sm:py-2">
                  <button
                    type="button"
                    onClick={handleToggleConnect}
                    aria-label={simConnected ? 'Disconnect VPN' : 'Connect VPN'}
                    className={`h-36 w-36 sm:h-40 sm:w-40 rounded-full flex flex-col items-center justify-center border-2 transition-transform active:scale-95 cursor-pointer ${
                      simConnecting
                        ? 'bg-amber-400/10 border-amber-400/50 text-amber-300'
                        : simConnected
                          ? 'bg-[#00D2B4] border-[#5EEAD4] text-[#05221D]'
                          : 'bg-[#090D16] border-[#2C3C5B] text-slate-100 hover:border-[#00D2B4]/60'
                    }`}
                  >
                    <Power className="h-8 w-8 sm:h-9 sm:w-9 mb-2" />
                    <span className="text-[11px] sm:text-xs font-bold tracking-wider whitespace-nowrap">
                      {simConnecting
                        ? 'CONNECTING...'
                        : simConnected
                          ? 'DISCONNECT'
                          : 'QUICK CONNECT'}
                    </span>
                  </button>

                  <div className="mt-3.5 sm:mt-4 text-2xl font-mono font-bold tabular-nums text-slate-100">
                    {formatTimer(elapsedSec)}
                  </div>
                  <p className="text-xs text-slate-400 mt-1 text-center max-w-md">
                    {simConnecting
                      ? `Connecting to ${activeServer.name}...`
                      : simConnected
                        ? `Protected preview · ${activeServer.name}`
                        : 'Select any country below to export for iPhone, Chrome Extension, or Android'}
                  </p>
                </div>

                <div className="space-y-4 pt-3 border-t border-[#222F48]">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="text-xs text-slate-400">Active Exit Location</div>
                      <div className="text-sm font-semibold text-slate-100 truncate mt-0.5">
                        {countryFlag(activeServer.countryCode)} {activeServer.name}
                      </div>
                      <div className="text-xs text-slate-400 font-mono tabular-nums mt-0.5 truncate">
                        {activeServer.ip || 'Global'}:{activeServer.port || 443} ·{' '}
                        {activeServer.id === 'warp-primary'
                          ? 'WARP+ 1280'
                          : `${activeServer.proto || 'TCP'} ${activeServer.port || 443}`}
                        {activeServer.pingNum ? ` · ${activeServer.pingNum} ms` : ''}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={handleHopNext}
                        className="flex-1 sm:flex-initial min-h-[44px] px-3.5 py-2 rounded-xl bg-[#090D16] border border-[#222F48] text-xs font-semibold text-slate-200 hover:border-slate-600 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Hop Next
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSelectNav('locations')}
                        className="flex-1 sm:flex-initial min-h-[44px] px-3.5 py-2 rounded-xl bg-[#192236] text-xs font-semibold text-[#00D2B4] hover:bg-[#202c46] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Locations ({allServers.length})
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2 sm:gap-3 pt-3 border-t border-[#222F48]/70 text-center">
                    <div className="min-w-0">
                      <div className="text-[11px] sm:text-xs text-slate-400 truncate">YouTube HD</div>
                      <div className="text-[11px] sm:text-xs font-mono font-semibold tabular-nums text-slate-100 mt-1 truncate">
                        {simConnected ? `${(activeServer.pingNum || 95) + 18} ms` : 'QUIC 1280'}
                      </div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-[11px] sm:text-xs text-slate-400 truncate">Telegram</div>
                      <div className="text-[11px] sm:text-xs font-mono font-semibold tabular-nums text-slate-100 mt-1 truncate">
                        {simConnected ? `${(activeServer.pingNum || 95) + 24} ms` : 'iOS & Android'}
                      </div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-[11px] sm:text-xs text-slate-400 truncate">AdBlocker DNS</div>
                      <div className="text-[11px] sm:text-xs font-mono font-semibold tabular-nums text-slate-100 mt-1 truncate">
                        {dnsMode === 'adblock' ? 'MovieBox Shield' : '1.1.1.1 Fast'}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* SCREEN 2: LOCATIONS */}
            {leftScreenTab === 'locations' && (
              <div className="py-4 sm:py-5 space-y-3.5 flex-1 flex flex-col min-w-0">
                <div className="flex items-center gap-2">
                  <div className="relative flex-1 min-w-0">
                    <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search US, Germany, Europe, Asia..."
                      className="w-full min-h-[44px] pl-10 pr-3 rounded-xl bg-[#090D16] border border-[#222F48] text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#00D2B4]"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={loadMobileRelays}
                    disabled={loadingServers}
                    aria-label="Refresh servers"
                    className="min-h-[44px] min-w-[44px] px-3 rounded-xl bg-[#090D16] border border-[#222F48] text-slate-200 hover:border-[#00D2B4] inline-flex items-center justify-center shrink-0 cursor-pointer"
                  >
                    <RefreshCw className={`h-4 w-4 ${loadingServers ? 'animate-spin' : ''}`} />
                  </button>
                </div>

                <div className="flex items-center gap-1.5 overflow-x-auto pb-1 -mx-0.5 px-0.5">
                  {(
                    [
                      { id: 'all', label: `All (${allServers.length})` },
                      { id: 'fastest', label: 'Fastest' },
                      { id: 'americas', label: 'US & CA' },
                      { id: 'europe', label: 'Europe / DE' },
                      { id: 'asia', label: 'Asia' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setLocationFilter(f.id)}
                      className={`min-h-[40px] px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        locationFilter === f.id
                          ? 'bg-[#00D2B4] text-[#05221D]'
                          : 'bg-[#090D16] border border-[#222F48] text-slate-300 hover:text-slate-100'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                <div className="divide-y divide-[#222F48]/80 max-h-[400px] overflow-y-auto pr-1">
                  {filteredServers.length === 0 ? (
                    <div className="py-10 text-center text-xs text-slate-400">
                      No matching locations. Clear search or switch region filter to All.
                    </div>
                  ) : (
                    filteredServers.map((srv) => {
                      const isSelected = srv.id === activeServer.id;
                      return (
                        <button
                          key={srv.id}
                          type="button"
                          onClick={() => handleHotSwitch(srv)}
                          className="w-full min-h-[60px] py-3 px-2 flex items-center justify-between gap-3 text-left hover:bg-[#192236]/50 transition-colors cursor-pointer"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="text-sm font-semibold text-slate-100 truncate">
                              {countryFlag(srv.countryCode)} {srv.name}
                            </div>
                            <div className="text-xs text-slate-400 font-mono tabular-nums mt-0.5 truncate">
                              {srv.id === 'warp-primary'
                                ? 'Dual-Stack · MTU 1280 · QUIC Ready'
                                : `${srv.proto || 'TCP'} ${srv.port || 443} · ${srv.speedNum} Mbps · ${srv.pingNum} ms`}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span
                              className={`text-xs font-mono font-semibold whitespace-nowrap ${
                                isSelected ? 'text-[#00D2B4]' : 'text-slate-400'
                              }`}
                            >
                              {isSelected ? (simConnected ? 'Live' : 'Selected') : 'Select'}
                            </span>
                            <ChevronRight className="h-4 w-4 text-slate-500 shrink-0" />
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}

            {/* SCREEN 3: SETTINGS */}
            {leftScreenTab === 'settings' && (
              <div className="py-4 sm:py-5 divide-y divide-[#222F48] flex-1">
                <button
                  type="button"
                  onClick={() =>
                    setDnsMode((prev) => (prev === 'cloudflare' ? 'adblock' : 'cloudflare'))
                  }
                  className="w-full min-h-[64px] py-3.5 flex items-center justify-between gap-4 text-left cursor-pointer"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold text-slate-100">
                      MovieBox &amp; App AdBlocker: {dnsMode === 'adblock' ? 'Enabled (AdGuard DNS)' : 'Cloudflare 1.1.1.1 Fast'}
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5">
                      {dnsMode === 'adblock'
                        ? 'Blocks MovieBox, AdMob, AppLovin, Unity & popup ads across Android, iOS & Chrome'
                        : 'Fastest global 1.1.1.1 DoH DNS (tap Switch to block MovieBox & app ads)'}
                    </div>
                  </div>
                  <span className="text-xs font-semibold text-[#00D2B4] whitespace-nowrap shrink-0">
                    Switch
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setSlowNetStabilizer((v) => !v)}
                  className="w-full min-h-[64px] py-3.5 flex items-center justify-between gap-4 text-left cursor-pointer"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold text-slate-100">
                      Slow Net &amp; Weak Signal Stabilizer
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5">
                      MTU 1360 anti-fragmentation on iOS/Android &amp; multi-relay PAC failover on Chrome
                    </div>
                  </div>
                  <span
                    className={`text-xs font-mono font-semibold whitespace-nowrap shrink-0 ${
                      slowNetStabilizer ? 'text-[#00D2B4]' : 'text-slate-500'
                    }`}
                  >
                    {slowNetStabilizer ? 'Enabled' : 'Off'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setAutoReconnect((v) => !v)}
                  className="w-full min-h-[64px] py-3.5 flex items-center justify-between gap-4 text-left cursor-pointer"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold text-slate-100">
                      On-Demand Reconnect &amp; Leak Shield
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5">
                      Keeps tunnel active across iPhone Wi-Fi / 4G switches and blocks WebRTC leaks
                    </div>
                  </div>
                  <span
                    className={`text-xs font-mono font-semibold whitespace-nowrap shrink-0 ${
                      autoReconnect ? 'text-[#00D2B4]' : 'text-slate-500'
                    }`}
                  >
                    {autoReconnect ? 'Enabled' : 'Off'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setBatteryUnrestricted((v) => !v)}
                  className="w-full min-h-[64px] py-3.5 flex items-center justify-between gap-4 text-left cursor-pointer"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold text-slate-100">
                      Background Anti-Kill Service
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5">
                      Persistent keepalive prevents tunnel idle drops inside YouTube &amp; WhatsApp
                    </div>
                  </div>
                  <span
                    className={`text-xs font-mono font-semibold whitespace-nowrap shrink-0 ${
                      batteryUnrestricted ? 'text-[#00D2B4]' : 'text-amber-400'
                    }`}
                  >
                    {batteryUnrestricted ? 'Active' : 'Tap to Allow'}
                  </span>
                </button>
              </div>
            )}

            <div className="hidden lg:grid grid-cols-3 gap-2 pt-4 border-t border-[#222F48]">
              {(
                [
                  { id: 'connect', label: 'Connect', icon: Shield },
                  { id: 'locations', label: 'Locations', icon: Globe },
                  { id: 'settings', label: 'Settings', icon: Settings },
                ] as const
              ).map((t) => {
                const Icon = t.icon;
                const active = leftScreenTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setActiveTab(t.id)}
                    className={`min-h-[44px] rounded-xl flex items-center justify-center gap-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? 'bg-[#192236] text-[#00D2B4]'
                        : 'text-slate-400 hover:text-slate-100'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Right / Companion Column: iOS (iPhone & iPad) · Chrome Extension · Android APK */}
          <section
            className={`lg:col-span-5 min-w-0 rounded-2xl sm:rounded-3xl bg-[#121929] border border-[#222F48] p-4 sm:p-7 flex flex-col justify-between space-y-5 ${
              isCompanionFocusedOnMobile ? 'flex' : 'hidden lg:flex'
            }`}
          >
            {/* 3-Platform Segmented Control */}
            <div className="grid grid-cols-3 gap-1 p-1 rounded-2xl bg-[#090D16] border border-[#222F48]">
              {(
                [
                  { id: 'ios', label: 'iOS / iPhone' },
                  { id: 'extension', label: 'Chrome Ext' },
                  { id: 'apk', label: 'Android APK' },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setCompanionMode(p.id);
                    if (isCompanionFocusedOnMobile) setActiveTab(p.id);
                  }}
                  className={`min-h-[40px] px-2 py-1.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    companionMode === p.id
                      ? 'bg-[#00D2B4] text-[#05221D]'
                      : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            {/* PANEL 1: iOS / iPhone & iPad */}
            {companionMode === 'ios' && (
              <>
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <h2
                        className="text-lg sm:text-xl font-bold text-slate-50 tracking-tight truncate"
                        style={{ textWrap: 'balance' }}
                      >
                        MyVPN for iOS (iPhone &amp; iPad)
                      </h2>
                      <p className="text-xs text-slate-400 font-mono tabular-nums mt-0.5">
                        System-Wide VPN · Home Screen App · Zero Apple Fee
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => generateFreshIosWarpQr()}
                      disabled={loadingIosWarp}
                      aria-label="Generate fresh iPhone WARP+ QR"
                      className="min-h-[44px] min-w-[44px] rounded-xl bg-[#090D16] border border-[#222F48] text-slate-300 hover:text-white inline-flex items-center justify-center shrink-0 cursor-pointer"
                    >
                      <RefreshCw className={`h-4 w-4 ${loadingIosWarp ? 'animate-spin' : ''}`} />
                    </button>
                  </div>

                  {/* In-App PWA Home Screen Install Prompt (hides automatically once installed standalone) */}
                  {!isInstalled && (
                    <div className="py-3 border-t border-b border-[#222F48] flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-100">
                          Install MyVPN App on iPhone Home Screen
                        </div>
                        <div className="text-[11.5px] text-slate-400 mt-0.5">
                          {isIOS
                            ? 'Open full-screen from your iPhone Home Screen anytime'
                            : 'Install standalone MyVPN web app on your device'}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={handleInstallHomeScreenApp}
                        className="min-h-[40px] px-3 py-1.5 rounded-xl bg-[#192236] text-[#00D2B4] text-xs font-semibold hover:bg-[#202c46] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Share className="h-3.5 w-3.5 shrink-0" />
                        <span>{isInstallable ? 'Install App' : 'Add to iPhone'}</span>
                      </button>
                    </div>
                  )}

                  {/* iPhone Port Preset Selector + Scannable WireGuard QR */}
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-300 font-semibold">
                        iPhone WARP+ Port (Bypasses ISP Blocks)
                      </span>
                      <span className="text-slate-400 font-mono tabular-nums">MTU 1280</span>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(
                        [
                          { id: 'pk-4500', label: 'UDP 4500' },
                          { id: 'pk-500', label: 'UDP 500' },
                          { id: 'pk-1701', label: '4G 1701' },
                        ] as const
                      ).map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => {
                            setIosWarpPreset(preset.id);
                            generateFreshIosWarpQr(preset.id);
                          }}
                          className={`min-h-[38px] px-2.5 py-1.5 rounded-xl text-xs font-mono font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                            iosWarpPreset === preset.id
                              ? 'bg-[#00D2B4] text-[#05221D]'
                              : 'bg-[#090D16] border border-[#222F48] text-slate-300 hover:text-slate-100'
                          }`}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Live Scannable iPhone WireGuard QR */}
                  <div className="py-3 flex flex-col items-center border-t border-b border-[#222F48]">
                    {loadingIosWarp ? (
                      <div className="h-40 w-40 rounded-2xl bg-[#192236] animate-pulse" />
                    ) : iosWarpData?.qrDataUrl && !iosQrFailed ? (
                      <div className="rounded-2xl bg-white p-2.5">
                        <img
                          src={iosWarpData.qrDataUrl}
                          alt="Scan inside iPhone WireGuard App to activate MyVPN"
                          referrerPolicy="no-referrer"
                          onError={() => setIosQrFailed(true)}
                          className="h-36 w-36 sm:h-40 sm:w-40 object-contain"
                        />
                      </div>
                    ) : (
                      <div className="h-40 w-40 rounded-2xl bg-[#090D16] border border-[#222F48] flex flex-col items-center justify-center p-4 text-center">
                        <Smartphone className="h-7 w-7 text-[#00D2B4] mb-2" />
                        <span className="text-xs text-slate-300 font-medium">
                          Tap Install iPhone Tunnel Below
                        </span>
                      </div>
                    )}
                    <p className="text-xs text-slate-400 mt-2.5 text-center">
                      Scan QR in free <span className="text-slate-200 font-semibold">WireGuard</span> iOS app or download profile directly on iPhone
                    </p>
                  </div>

                  <div className="space-y-1.5 text-xs text-slate-300">
                    <p className="text-slate-400">
                      01. <span className="text-slate-200 font-medium">Fastest All-Apps VPN:</span> Install free <span className="text-slate-200">WireGuard</span> from iOS App Store, then scan QR or tap <span className="text-slate-200">Install WARP+ Tunnel</span>.
                    </p>
                    <p className="text-slate-400">
                      02. <span className="text-slate-200 font-medium">Change Country (US / DE / NL):</span> Pick any country in Locations &amp; tap <span className="text-slate-200">Install Country .ovpn</span> (for OpenVPN Connect iOS).
                    </p>
                    <p className="text-slate-400">
                      03. <span className="text-slate-200 font-medium">Zero-App iOS DNS Shield:</span> Tap <span className="text-slate-200">Install iOS Settings Profile</span> → iPhone Settings → VPN &amp; Device Management.
                    </p>
                  </div>
                </div>

                <div className="space-y-2.5 pt-1">
                  <a
                    href={iosWarpConfHref}
                    className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-[#00D2B4] text-[#05221D] text-sm font-bold flex items-center justify-center gap-2 hover:bg-[#19e3c6] active:scale-[0.99] transition-all whitespace-nowrap"
                  >
                    <Download className="h-4 w-4 shrink-0" />
                    <span>Install iPhone WARP+ Tunnel (.conf)</span>
                  </a>

                  <a
                    href={iosOvpnHref}
                    className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[#192236] text-[#00D2B4] text-xs font-semibold flex items-center justify-center gap-2 hover:bg-[#202c46] transition-colors whitespace-nowrap"
                  >
                    <Globe className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">
                      Install {countryFlag(activeOvpnServer.countryCode)} {activeOvpnServer.country || 'Global'} on iPhone (.ovpn)
                    </span>
                  </a>

                  <a
                    href={iosMobileConfigHref}
                    className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[#090D16] border border-[#222F48] text-slate-300 text-xs font-semibold flex items-center justify-center gap-2 hover:border-slate-600 transition-colors whitespace-nowrap"
                  >
                    <Shield className="h-3.5 w-3.5 shrink-0" />
                    <span>Install iOS Settings Profile (.mobileconfig)</span>
                  </a>

                  <div className="pt-2.5 border-t border-[#222F48] space-y-1.5">
                    <div className="text-[11.5px] font-semibold text-slate-300">
                      Direct iOS File Links (Open in iPhone Safari):
                    </div>
                    {(
                      [
                        {
                          key: 'ios-moviebox-zero',
                          label: 'iOS MovieBox Zero-Ad Shield (.mobileconfig)',
                          href: '/api/ios/dns-shield.mobileconfig?mode=moviebox',
                        },
                        {
                          key: 'ios-adblock',
                          label: 'iOS AdGuard System AdBlocker (.mobileconfig)',
                          href: '/ios/MyVPN-iOS-AdBlocker.mobileconfig',
                        },
                        {
                          key: 'ios-warp',
                          label: 'iOS WARP+ + AdBlocker (.conf)',
                          href: '/api/ios/warp.conf?preset=pk-4500&dns=adblock',
                        },
                        {
                          key: 'ios-ovpn',
                          label: 'iOS Global TCP-443 + AdBlocker (.ovpn)',
                          href: iosOvpnHref,
                        },
                        {
                          key: 'ios-dns',
                          label: 'iOS 1.1.1.1 Encrypted DNS Shield (.mobileconfig)',
                          href: '/ios/MyVPN-iOS-Shield.mobileconfig',
                        },
                      ] as const
                    ).map((item) => (
                      <div
                        key={item.key}
                        className="flex items-center justify-between gap-2 py-1 text-xs"
                      >
                        <a
                          href={item.href}
                          className="text-[#00D2B4] hover:underline truncate font-medium"
                        >
                          {item.label}
                        </a>
                        <button
                          type="button"
                          onClick={() => handleCopyDirectLink(item.key, item.href)}
                          className="min-h-[32px] px-2.5 py-1 rounded-lg bg-[#090D16] border border-[#222F48] text-slate-300 hover:text-white inline-flex items-center gap-1 text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          {copiedLinkKey === item.key ? (
                            <>
                              <Check className="h-3 w-3 text-[#00D2B4]" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" />
                              <span>Copy Link</span>
                            </>
                          )}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}

            {/* PANEL 2: GOOGLE CHROME EXTENSION */}
            {companionMode === 'extension' && (
              <>
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <h2
                        className="text-lg sm:text-xl font-bold text-slate-50 tracking-tight truncate"
                        style={{ textWrap: 'balance' }}
                      >
                        MyVPN Google Chrome Extension
                      </h2>
                      <p className="text-xs text-slate-400 font-mono tabular-nums mt-0.5">
                        Manifest V3 · {Math.max(extCountryCount, 8)} Countries · Free Personal Setup
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={loadExtensionRelays}
                      disabled={loadingExtRelays}
                      aria-label="Refresh extension relays"
                      className="min-h-[44px] min-w-[44px] rounded-xl bg-[#090D16] border border-[#222F48] text-slate-300 hover:text-white inline-flex items-center justify-center shrink-0 cursor-pointer"
                    >
                      <RefreshCw className={`h-4 w-4 ${loadingExtRelays ? 'animate-spin' : ''}`} />
                    </button>
                  </div>

                  <p className="text-sm text-slate-400 leading-relaxed">
                    Install directly on your personal Google Chrome, Brave, or Edge profile with zero Web Store fee. Includes SOCKS5 Remote-DNS unblocking, WebRTC IP leak shield, and Slow-Net failover.
                  </p>

                  <div className="py-3.5 space-y-2.5 border-t border-b border-[#222F48] text-xs">
                    <div className="font-semibold text-slate-100">
                      Install on Personal Google Chrome (30 Seconds):
                    </div>
                    <p className="text-slate-300">
                      01. Click <span className="text-slate-100 font-semibold">Download MyVPN-Chrome-Extension.zip</span> below and Extract (Unzip) the folder.
                    </p>
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-slate-300">
                        02. Open <code className="text-[#00D2B4] font-mono">chrome://extensions</code> in Chrome.
                      </p>
                      <button
                        type="button"
                        onClick={handleCopyChromeExtensionsUrl}
                        className="min-h-[34px] px-2.5 py-1 rounded-lg bg-[#090D16] border border-[#222F48] text-slate-200 hover:border-[#00D2B4] inline-flex items-center gap-1.5 text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {copiedChromeUrl ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-[#00D2B4]" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" />
                            <span>Copy URL</span>
                          </>
                        )}
                      </button>
                    </div>
                    <p className="text-slate-300">
                      03. Turn ON <span className="text-slate-100 font-semibold">Developer mode</span> (top-right toggle).
                    </p>
                    <p className="text-slate-300">
                      04. Click <span className="text-slate-100 font-semibold">Load unpacked</span> and select the extracted <code className="text-slate-100 font-mono">MyVPN-Chrome-Extension</code> folder.
                    </p>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-200">
                        Live Wire-Verified Browser Relays
                      </span>
                      <span className="text-slate-400 font-mono tabular-nums">
                        {extRelays.length > 0 ? `${extRelays.length} Ready` : 'Auto-Bundled'}
                      </span>
                    </div>
                    <div className="divide-y divide-[#222F48]/70 max-h-[156px] overflow-y-auto pr-1">
                      {(extRelays.length > 0
                        ? extRelays.slice(0, 7)
                        : [
                            {
                              id: 'hk',
                              name: 'Hong Kong — Fast Edge',
                              countryCode: 'HK',
                              scheme: 'socks5',
                              pingMs: 266,
                            },
                            {
                              id: 'us',
                              name: 'United States — Silicon Valley',
                              countryCode: 'US',
                              scheme: 'http',
                              pingMs: 755,
                            },
                            {
                              id: 'de',
                              name: 'Germany — Nuremberg Stealth',
                              countryCode: 'DE',
                              scheme: 'socks5',
                              pingMs: 1420,
                            },
                            {
                              id: 'nl',
                              name: 'Netherlands — Amsterdam Hub',
                              countryCode: 'NL',
                              scheme: 'http',
                              pingMs: 1580,
                            },
                          ]
                      ).map((r) => (
                        <div
                          key={r.id}
                          className="py-2 flex items-center justify-between gap-2 text-xs"
                        >
                          <span className="text-slate-200 font-medium truncate">
                            {countryFlag(r.countryCode)} {r.name}
                          </span>
                          <span className="text-slate-400 font-mono tabular-nums whitespace-nowrap shrink-0">
                            {r.scheme.toUpperCase()} · {r.pingMs} ms
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="space-y-2.5 pt-2">
                  <a
                    href={extensionZipHref}
                    className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-[#00D2B4] text-[#05221D] text-sm font-bold flex items-center justify-center gap-2 hover:bg-[#19e3c6] active:scale-[0.99] transition-all whitespace-nowrap"
                  >
                    <Download className="h-4 w-4 shrink-0" />
                    <span>Download MyVPN-Chrome-Extension.zip</span>
                  </a>
                  <button
                    type="button"
                    onClick={handleCopyChromeExtensionsUrl}
                    className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[#090D16] border border-[#222F48] text-slate-300 text-xs font-semibold flex items-center justify-center gap-2 hover:border-slate-600 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {copiedChromeUrl ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-[#00D2B4] shrink-0" />
                        <span>Copied chrome://extensions to Clipboard</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5 shrink-0" />
                        <span>Copy chrome://extensions Address</span>
                      </>
                    )}
                  </button>
                </div>
              </>
            )}

            {/* PANEL 3: ANDROID APK */}
            {companionMode === 'apk' && (
              <>
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Smartphone className="h-5 w-5 text-[#00D2B4] shrink-0" />
                      <h2
                        className="text-lg sm:text-xl font-bold text-slate-50 tracking-tight truncate"
                        style={{ textWrap: 'balance' }}
                      >
                        Install MyVPN Android APK
                      </h2>
                    </div>
                    <button
                      type="button"
                      onClick={loadApkRelease}
                      disabled={loadingRelease}
                      aria-label="Refresh APK build status"
                      className="min-h-[44px] min-w-[44px] rounded-xl bg-[#090D16] border border-[#222F48] text-slate-300 hover:text-white inline-flex items-center justify-center shrink-0 cursor-pointer"
                    >
                      <RefreshCw className={`h-4 w-4 ${loadingRelease ? 'animate-spin' : ''}`} />
                    </button>
                  </div>

                  <p className="text-sm text-slate-400 leading-relaxed">
                    Native Android Mobile App (<code className="text-slate-200">/mobile</code>) with on-device MovieBox Zero-Ad Shield (<code className="text-slate-200">AdFree</code> packet sinkhole for <code className="text-slate-200">ads.aoneroom.com</code> &amp; Hisavana), Banking Anti-VPN bypass, Slow-Net MTU 1360 stabilizer, and auto-updater.
                  </p>

                  <div className="py-4 flex flex-col items-center border-t border-b border-[#222F48]">
                    {loadingRelease ? (
                      <div className="h-44 w-44 rounded-2xl bg-[#192236] animate-pulse" />
                    ) : release?.apkQrDataUrl && !qrFailed ? (
                      <div className="rounded-2xl bg-white p-3">
                        <img
                          src={release.apkQrDataUrl}
                          alt="Scan with Android phone camera to download MyVPN.apk"
                          referrerPolicy="no-referrer"
                          onError={() => setQrFailed(true)}
                          className="h-40 w-40 sm:h-44 sm:w-44 object-contain"
                        />
                      </div>
                    ) : (
                      <div className="h-44 w-44 rounded-2xl bg-[#090D16] border border-[#222F48] flex flex-col items-center justify-center p-4 text-center">
                        <Smartphone className="h-8 w-8 text-[#00D2B4] mb-2" />
                        <span className="text-xs text-slate-300 font-medium">
                          Direct Android APK Ready Below
                        </span>
                      </div>
                    )}
                    <p className="text-xs text-slate-400 mt-3 text-center font-mono tabular-nums">
                      {release?.tagName
                        ? `Published Build: ${release.tagName}${release.apkSizeMb ? ` · ${release.apkSizeMb} MB` : ''}`
                        : 'Scan QR on Android phone or tap Download below'}
                    </p>
                  </div>
                </div>

                <div className="space-y-3 pt-2">
                  <a
                    href={apkDirectHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-[#00D2B4] text-[#05221D] text-sm font-bold flex items-center justify-center gap-2 hover:bg-[#19e3c6] active:scale-[0.99] transition-all whitespace-nowrap"
                  >
                    <Download className="h-4 w-4 shrink-0" />
                    <span className="truncate">
                      Download {release?.apkName || 'MyVPN.apk'}{' '}
                      {release?.tagName ? `(${release.tagName})` : ''}
                    </span>
                  </a>

                  <a
                    href={release?.htmlUrl || 'https://github.com/syedmeesum1/VPN/releases/latest'}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[#090D16] border border-[#222F48] text-slate-300 text-xs font-semibold flex items-center justify-center gap-2 hover:border-slate-600 transition-colors whitespace-nowrap"
                  >
                    <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                    <span>Open GitHub Mobile APK Releases</span>
                  </a>

                  <div className="pt-2 border-t border-[#222F48] flex items-center justify-between gap-2 text-xs">
                    <span className="text-slate-400 truncate font-mono">{apkDirectHref}</span>
                    <button
                      type="button"
                      onClick={() => handleCopyDirectLink('android-apk', apkDirectHref)}
                      className="min-h-[34px] px-2.5 py-1 rounded-lg bg-[#090D16] border border-[#222F48] text-slate-300 hover:text-white inline-flex items-center gap-1 text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {copiedLinkKey === 'android-apk' ? (
                        <>
                          <Check className="h-3 w-3 text-[#00D2B4]" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          <span>Copy APK Link</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </>
            )}
          </section>
        </div>
      </main>

      {/* iOS Safari "Add to Home Screen" Guided Sheet (Triggered only on user tap) */}
      {showIosHomeGuide && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-end sm:items-center justify-center p-4"
        >
          <div className="w-full max-w-md rounded-3xl bg-[#121929] border border-[#222F48] p-6 space-y-4">
            <h3 className="text-lg font-bold text-slate-50">
              Install MyVPN on iPhone / iPad Home Screen
            </h3>
            <div className="space-y-2.5 text-sm text-slate-300">
              <p>
                01. Open this page in <span className="text-slate-100 font-semibold">Safari</span> on your iPhone or iPad.
              </p>
              <p>
                02. Tap the <span className="text-[#00D2B4] font-semibold">Share</span> icon at the bottom of Safari.
              </p>
              <p>
                03. Scroll down and tap <span className="text-slate-100 font-semibold">Add to Home Screen</span> → tap <span className="text-slate-100 font-semibold">Add</span>.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowIosHomeGuide(false)}
              className="w-full min-h-[46px] rounded-xl bg-[#00D2B4] text-[#05221D] text-sm font-bold cursor-pointer"
            >
              Got It
            </button>
          </div>
        </div>
      )}

      {/* Fixed Bottom Mobile Tab Bar (<15% sticky cap) */}
      <nav
        aria-label="Mobile Navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 h-14 bg-[#121929]/95 backdrop-blur-md border-t border-[#222F48] grid grid-cols-5 items-center"
      >
        {(
          [
            { id: 'connect', label: 'Connect', icon: Shield },
            { id: 'locations', label: 'Locations', icon: Globe },
            { id: 'ios', label: 'iOS', icon: Smartphone },
            { id: 'extension', label: 'Chrome', icon: Laptop },
            { id: 'settings', label: 'Settings', icon: Settings },
          ] as const
        ).map((tabItem) => {
          const Icon = tabItem.icon;
          const active = activeTab === tabItem.id;
          return (
            <button
              key={tabItem.id}
              type="button"
              onClick={() => handleSelectNav(tabItem.id)}
              className={`min-h-[48px] flex flex-col items-center justify-center transition-colors cursor-pointer ${
                active ? 'text-[#00D2B4]' : 'text-slate-400'
              }`}
            >
              <Icon className="h-4 w-4 sm:h-5 sm:w-5" />
              <span className="text-[10px] font-medium tracking-tight mt-0.5 whitespace-nowrap">
                {tabItem.label}
              </span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}

export default App;
