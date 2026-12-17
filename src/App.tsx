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
} from 'lucide-react';
import type { ReleaseInfoResponse, VpnServerProfile } from './types';

type MobileTab = 'connect' | 'locations' | 'settings' | 'apk';
type ConnectionMode = 'smart' | 'stealth' | 'warp';
type DnsChoice = 'cloudflare' | 'adblock';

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
  const [activeTab, setActiveTab] = useState<MobileTab>('connect');
  const [connMode, setConnMode] = useState<ConnectionMode>('smart');
  const [dnsMode, setDnsMode] = useState<DnsChoice>('cloudflare');
  const [autoReconnect, setAutoReconnect] = useState(true);
  const [batteryUnrestricted, setBatteryUnrestricted] = useState(true);

  const [servers, setServers] = useState<VpnServerProfile[]>([]);
  const [selectedId, setSelectedId] = useState<string>('warp-primary');
  const [loadingServers, setLoadingServers] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [locationFilter, setLocationFilter] = useState<'all' | 'americas' | 'europe' | 'asia'>('all');

  const [simConnected, setSimConnected] = useState(false);
  const [simConnecting, setSimConnecting] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);

  const [release, setRelease] = useState<ReleaseInfoResponse | null>(null);
  const [loadingRelease, setLoadingRelease] = useState(true);
  const [qrFailed, setQrFailed] = useState(false);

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
      const res = await fetch('/api/servers/vpngate');
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.servers)) {
          const incoming = (data.servers as VpnServerProfile[]).slice(0, 30);
          setServers([...incoming, warpBuiltin]);
          if (incoming[0]?.id) setSelectedId(incoming[0].id);
          return;
        }
      }
      setServers([warpBuiltin]);
    } catch {
      setServers([warpBuiltin]);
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

  useEffect(() => {
    loadMobileRelays();
    loadApkRelease();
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

  const allServers = servers.length > 0 ? servers : [warpBuiltin];
  const activeServer = allServers.find((s) => s.id === selectedId) || allServers[0];

  const filteredServers = allServers.filter((srv) => {
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const match =
        srv.name.toLowerCase().includes(q) ||
        srv.country.toLowerCase().includes(q) ||
        srv.countryCode.toLowerCase().includes(q) ||
        srv.ip.toLowerCase().includes(q);
      if (!match) return false;
    }
    const cc = (srv.countryCode || '').toUpperCase();
    if (locationFilter === 'americas') return ['US', 'CA', 'BR', 'MX'].includes(cc);
    if (locationFilter === 'europe') return ['DE', 'NL', 'FR', 'GB', 'CH', 'RO', 'SE', 'PL', 'IT', 'ES'].includes(cc);
    if (locationFilter === 'asia') return ['TH', 'KR', 'VN', 'TW', 'SG', 'IN', 'ID', 'JP'].includes(cc);
    return true;
  });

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
    }, 650);
  };

  const handleHotSwitch = (srv: VpnServerProfile) => {
    setSelectedId(srv.id);
    setActiveTab('connect');
    setSimConnecting(true);
    window.setTimeout(() => {
      setSimConnecting(false);
      setSimConnected(true);
    }, 550);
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
    release?.apkDownloadUrl || 'https://github.com/syedmeesum1/VPN/releases/latest';

  return (
    <div className="min-h-screen bg-[#090D16] text-slate-100 flex flex-col pb-20 lg:pb-0">
      {/* Top Bar Contract: Zone 1 Wordmark — Zone 2 Single-Line Nav Links — Zone 3 Primary Action */}
      <header className="sticky top-0 z-30 h-14 px-4 sm:px-8 border-b border-[#222F48]/80 bg-[#090D16]/90 backdrop-blur-md flex items-center justify-between gap-8">
        <button
          type="button"
          onClick={() => setActiveTab('connect')}
          className="font-display text-lg font-bold tracking-tight text-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
        >
          MyVPN Mobile
        </button>

        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-400">
          {(
            [
              { id: 'connect', label: 'Connect' },
              { id: 'locations', label: 'Locations' },
              { id: 'settings', label: 'Settings' },
              { id: 'apk', label: 'Install APK' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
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
            href={apkDirectHref}
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-[40px] px-4 py-2 rounded-xl bg-[#00D2B4] text-[#05221D] text-xs font-bold inline-flex items-center gap-2 hover:bg-[#19e3c6] transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5 shrink-0" />
            <span>Download APK</span>
          </a>
        </div>
      </header>

      {/* Responsive Mobile-First Canvas: Touch ergonomics on 375-430px, 2-column mobile + APK companion on lg: */}
      <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-8 py-6 lg:py-10">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
          {/* Left / Primary Column: Interactive Android Mobile Application UI */}
          <section
            className={`lg:col-span-7 rounded-3xl bg-[#121929] border border-[#222F48] p-5 sm:p-7 flex flex-col justify-between ${
              activeTab === 'apk' ? 'hidden lg:flex' : 'flex'
            }`}
          >
            {/* Mobile App Top Header Row */}
            <div className="flex items-center justify-between pb-4 border-b border-[#222F48]">
              <div>
                <h1 className="text-lg font-bold text-slate-50 tracking-tight">
                  MyVPN for Android
                </h1>
                <p className="text-xs text-slate-400 mt-0.5 font-mono tabular-nums">
                  {release?.tagName || 'v1.0.34'} · Live Ping Scanner · Global US / EU / Asia
                </p>
              </div>
              <span
                className={`text-xs font-mono font-semibold tabular-nums ${
                  simConnecting
                    ? 'text-amber-400'
                    : simConnected
                      ? 'text-[#00D2B4]'
                      : 'text-slate-400'
                }`}
              >
                {simConnecting ? 'Verifying Tunnel' : simConnected ? 'Protected' : 'Disconnected'}
              </span>
            </div>

            {/* SCREEN 1: CONNECT */}
            {(activeTab === 'connect' || activeTab === 'apk') && (
              <div className="py-5 space-y-6 flex-1 flex flex-col justify-between">
                {/* Smart Protocol Mode Segmented Control */}
                <div>
                  <div className="grid grid-cols-3 gap-1.5 p-1 rounded-2xl bg-[#090D16] border border-[#222F48]">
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
                          className={`min-h-[44px] px-3 py-2 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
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
                      ? 'Auto-verifies YouTube HD media & switches to TCP-443 if ISP blocks UDP'
                      : connMode === 'stealth'
                        ? 'Routes over HTTPS TCP Port 443 to bypass strict Wi-Fi and SIM firewalls'
                        : 'Cloudflare Dual-Stack MTU 1280 tunnel for low-ping YouTube & Telegram'}
                  </p>
                </div>

                {/* Tactile Mobile Shield Power Button */}
                <div className="flex flex-col items-center py-2">
                  <button
                    type="button"
                    onClick={handleToggleConnect}
                    aria-label={simConnected ? 'Disconnect VPN' : 'Connect VPN'}
                    className={`h-40 w-40 rounded-full flex flex-col items-center justify-center border-2 transition-transform active:scale-95 cursor-pointer ${
                      simConnecting
                        ? 'bg-amber-400/10 border-amber-400/50 text-amber-300'
                        : simConnected
                          ? 'bg-[#00D2B4] border-[#5EEAD4] text-[#05221D]'
                          : 'bg-[#090D16] border-[#2C3C5B] text-slate-100 hover:border-[#00D2B4]/60'
                    }`}
                  >
                    <Power className="h-9 w-9 mb-2" />
                    <span className="text-xs font-bold tracking-wider whitespace-nowrap">
                      {simConnecting
                        ? 'TESTING...'
                        : simConnected
                          ? 'DISCONNECT'
                          : 'QUICK CONNECT'}
                    </span>
                  </button>

                  <div className="mt-4 text-2xl font-mono font-bold tabular-nums text-slate-100">
                    {formatTimer(elapsedSec)}
                  </div>
                  <p className="text-xs text-slate-400 mt-1 text-center">
                    {simConnecting
                      ? `Verifying YouTube media throughput on ${activeServer.name}...`
                      : simConnected
                        ? `Active on Android preview · ${activeServer.name}`
                        : 'Interactive Mobile Preview · Install APK on phone for device-wide VPN'}
                  </p>
                </div>

                {/* Active Location + Live App Reachability */}
                <div className="space-y-4 pt-2 border-t border-[#222F48]">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-xs text-slate-400">Active Mobile Location</div>
                      <div className="text-sm font-semibold text-slate-100 truncate mt-0.5">
                        {countryFlag(activeServer.countryCode)} {activeServer.name}
                      </div>
                      <div className="text-xs text-slate-400 font-mono tabular-nums mt-0.5">
                        {activeServer.ip}:{activeServer.port} ·{' '}
                        {activeServer.id === 'warp-primary'
                          ? 'WARP+ 1280'
                          : activeServer.isStealth443
                            ? 'TCP 443'
                            : activeServer.proto}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={handleHopNext}
                        className="min-h-[44px] px-3.5 py-2 rounded-xl bg-[#090D16] border border-[#222F48] text-xs font-semibold text-slate-200 hover:border-slate-600 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Hop Next
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveTab('locations')}
                        className="min-h-[44px] px-3.5 py-2 rounded-xl bg-[#192236] text-xs font-semibold text-[#00D2B4] hover:bg-[#202c46] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Locations
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-3 pt-3 border-t border-[#222F48]/70 text-center">
                    <div>
                      <div className="text-xs text-slate-400">YouTube HD</div>
                      <div className="text-xs font-mono font-semibold tabular-nums text-slate-100 mt-1">
                        {simConnected ? `${activeServer.pingNum + 18} ms` : 'QUIC 1280 Ready'}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-400">Telegram</div>
                      <div className="text-xs font-mono font-semibold tabular-nums text-slate-100 mt-1">
                        {simConnected ? `${activeServer.pingNum + 26} ms` : 'MTProto Ready'}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-400">18+ &amp; Web</div>
                      <div className="text-xs font-mono font-semibold tabular-nums text-slate-100 mt-1">
                        {simConnected ? 'Unfiltered DNS' : '1.1.1.1 Shield'}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* SCREEN 2: LOCATIONS */}
            {activeTab === 'locations' && (
              <div className="py-5 space-y-4 flex-1 flex flex-col">
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search country or IP..."
                      className="w-full min-h-[44px] pl-10 pr-3 rounded-xl bg-[#090D16] border border-[#222F48] text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#00D2B4]"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={loadMobileRelays}
                    disabled={loadingServers}
                    aria-label="Refresh mobile servers"
                    className="min-h-[44px] min-w-[44px] px-3 rounded-xl bg-[#090D16] border border-[#222F48] text-slate-200 hover:border-[#00D2B4] inline-flex items-center justify-center cursor-pointer"
                  >
                    <RefreshCw className={`h-4 w-4 ${loadingServers ? 'animate-spin' : ''}`} />
                  </button>
                </div>

                <div className="grid grid-cols-4 gap-1.5 p-1 rounded-xl bg-[#090D16] border border-[#222F48]">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'americas', label: 'US & CA' },
                      { id: 'europe', label: 'Europe' },
                      { id: 'asia', label: 'Asia' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setLocationFilter(f.id)}
                      className={`min-h-[40px] px-2 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        locationFilter === f.id
                          ? 'bg-[#00D2B4] text-[#05221D]'
                          : 'text-slate-400 hover:text-slate-100'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                <div className="divide-y divide-[#222F48]/80 max-h-[380px] overflow-y-auto pr-1">
                  {filteredServers.map((srv) => {
                    const isSelected = srv.id === activeServer.id;
                    return (
                      <button
                        key={srv.id}
                        type="button"
                        onClick={() => handleHotSwitch(srv)}
                        className="w-full min-h-[60px] py-3 px-2 flex items-center justify-between gap-3 text-left hover:bg-[#192236]/50 transition-colors cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-slate-100 truncate">
                            {countryFlag(srv.countryCode)} {srv.name}
                          </div>
                          <div className="text-xs text-slate-400 font-mono tabular-nums mt-0.5 truncate">
                            {srv.id === 'warp-primary'
                              ? 'Dual-Stack · MTU 1280 · QUIC Ready'
                              : `${srv.isStealth443 ? 'TCP 443' : srv.proto} · ${srv.speedNum} Mbps · ${srv.pingNum} ms`}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span
                            className={`text-xs font-mono font-semibold ${
                              isSelected ? 'text-[#00D2B4]' : 'text-slate-400'
                            }`}
                          >
                            {isSelected ? (simConnected ? 'Live' : 'Selected') : 'Connect'}
                          </span>
                          <ChevronRight className="h-4 w-4 text-slate-500" />
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* SCREEN 3: MOBILE SETTINGS */}
            {activeTab === 'settings' && (
              <div className="py-5 divide-y divide-[#222F48] flex-1">
                <button
                  type="button"
                  onClick={() =>
                    setDnsMode((prev) => (prev === 'cloudflare' ? 'adblock' : 'cloudflare'))
                  }
                  className="w-full min-h-[64px] py-3.5 flex items-center justify-between gap-4 text-left cursor-pointer"
                >
                  <div>
                    <div className="text-sm font-semibold text-slate-100">
                      Tunnel DNS: {dnsMode === 'cloudflare' ? 'Cloudflare 1.1.1.1 Fast' : 'Unfiltered + AdBlock'}
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5">
                      {dnsMode === 'cloudflare'
                        ? 'Encrypted 1.1.1.1 DNS for YouTube 4K QUIC & Telegram'
                        : 'Blocks popup ads on 18+ sites while keeping all sites unblocked'}
                    </div>
                  </div>
                  <span className="text-xs font-semibold text-[#00D2B4] whitespace-nowrap shrink-0">
                    Switch
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setAutoReconnect((v) => !v)}
                  className="w-full min-h-[64px] py-3.5 flex items-center justify-between gap-4 text-left cursor-pointer"
                >
                  <div>
                    <div className="text-sm font-semibold text-slate-100">
                      Auto-Reconnect Native Watchdog
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5">
                      Heals VPN automatically across Wi-Fi and 4G SIM switches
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
                  <div>
                    <div className="text-sm font-semibold text-slate-100">
                      Background Anti-Kill Service
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5">
                      Single-process foreground lock keeps VPN active inside YouTube &amp; games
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

                <div className="py-4 text-xs text-slate-400 leading-relaxed">
                  Split Tunneling default keeps YouTube, Telegram, Chrome, and all installed apps protected inside the encrypted Android <code className="text-slate-200">VpnService</code> tunnel.
                </div>
              </div>
            )}

            {/* Mobile Card Bottom Switcher (Desktop Convenience) */}
            <div className="hidden lg:grid grid-cols-3 gap-2 pt-4 border-t border-[#222F48]">
              {(
                [
                  { id: 'connect', label: 'Connect', icon: Shield },
                  { id: 'locations', label: 'Locations', icon: Globe },
                  { id: 'settings', label: 'Settings', icon: Settings },
                ] as const
              ).map((t) => {
                const Icon = t.icon;
                const active = activeTab === t.id || (activeTab === 'apk' && t.id === 'connect');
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

          {/* Right / Companion Column: Direct Android Mobile APK Installer & QR */}
          <section
            className={`lg:col-span-5 rounded-3xl bg-[#121929] border border-[#222F48] p-5 sm:p-7 flex flex-col justify-between space-y-6 ${
              activeTab === 'apk' ? 'flex' : 'hidden lg:flex'
            }`}
          >
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Smartphone className="h-5 w-5 text-[#00D2B4] shrink-0" />
                  <h2
                    className="text-xl font-bold text-slate-50 tracking-tight"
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
                  className="min-h-[40px] min-w-[40px] rounded-xl bg-[#090D16] border border-[#222F48] text-slate-300 hover:text-white inline-flex items-center justify-center cursor-pointer"
                >
                  <RefreshCw className={`h-4 w-4 ${loadingRelease ? 'animate-spin' : ''}`} />
                </button>
              </div>

              <p className="text-sm text-slate-400 leading-relaxed">
                100% Native Android Mobile Application (<code className="text-slate-200">/mobile</code>) with WireGuard Dual-Stack MTU 1280 for YouTube QUIC, Stealth OpenVPN TCP-443, background keep-alive lock, and in-app auto-updater.
              </p>

              {/* Scannable Phone Camera QR for Direct MyVPN.apk Download */}
              <div className="py-4 flex flex-col items-center border-t border-b border-[#222F48]">
                {loadingRelease ? (
                  <div className="h-48 w-48 rounded-2xl bg-[#192236] animate-pulse" />
                ) : release?.apkQrDataUrl && !qrFailed ? (
                  <div className="rounded-2xl bg-white p-3">
                    <img
                      src={release.apkQrDataUrl}
                      alt="Scan with Android phone camera to download MyVPN.apk"
                      referrerPolicy="no-referrer"
                      onError={() => setQrFailed(true)}
                      className="h-44 w-44 object-contain"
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

              <div className="space-y-2.5 text-xs text-slate-300">
                <div className="font-semibold text-slate-100">What is embedded inside the Mobile APK:</div>
                <p className="text-slate-400">
                  01. MTU 1280 + Dual-Stack IPv4/IPv6 capture for instant YouTube HD &amp; Shorts
                </p>
                <p className="text-slate-400">
                  02. Smart Auto, Stealth TCP-443, and WARP+ modes with 1-tap server hot-switch
                </p>
                <p className="text-slate-400">
                  03. Built-in APK Auto-Update system connected to GitHub Releases &amp; Singapore relay
                </p>
              </div>
            </div>

            <div className="space-y-3 pt-2">
              <a
                href={apkDirectHref}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full min-h-[48px] px-5 py-3 rounded-xl bg-[#00D2B4] text-[#05221D] text-sm font-bold flex items-center justify-center gap-2 hover:bg-[#19e3c6] active:scale-[0.99] transition-all whitespace-nowrap"
              >
                <Download className="h-4 w-4 shrink-0" />
                <span>
                  Download {release?.apkName || 'MyVPN.apk'}{' '}
                  {release?.tagName ? `(${release.tagName})` : ''}
                </span>
              </a>

              <a
                href={release?.htmlUrl || 'https://github.com/syedmeesum1/VPN/releases'}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[#090D16] border border-[#222F48] text-slate-300 text-xs font-semibold flex items-center justify-center gap-2 hover:border-slate-600 transition-colors whitespace-nowrap"
              >
                <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                <span>Open GitHub Mobile APK Releases</span>
              </a>
            </div>
          </section>
        </div>
      </main>

      {/* Fixed Bottom Mobile Tab Bar (Pattern 1 from 10_mobile_touch_apps.md, <15% sticky cap) */}
      <nav
        aria-label="Mobile Navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 h-16 bg-[#121929]/95 backdrop-blur-md border-t border-[#222F48] grid grid-cols-4 items-center"
      >
        {(
          [
            { id: 'connect', label: 'Connect', icon: Shield },
            { id: 'locations', label: 'Locations', icon: Globe },
            { id: 'settings', label: 'Settings', icon: Settings },
            { id: 'apk', label: 'Install APK', icon: Download },
          ] as const
        ).map((tabItem) => {
          const Icon = tabItem.icon;
          const active = activeTab === tabItem.id;
          return (
            <button
              key={tabItem.id}
              type="button"
              onClick={() => setActiveTab(tabItem.id)}
              className={`min-h-[48px] flex flex-col items-center justify-center transition-colors cursor-pointer ${
                active ? 'text-[#00D2B4]' : 'text-slate-400'
              }`}
            >
              <Icon className="h-[22px] w-[22px]" />
              <span className="text-[10.5px] font-medium tracking-tight mt-1 whitespace-nowrap">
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
