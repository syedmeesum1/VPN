import React, { useState } from 'react';
import { Shield, Zap, Globe, Lock, Activity, Smartphone, Menu, X } from 'lucide-react';
import type { DnsMode } from './types';
import { WarpGeneratorPanel } from './components/WarpGeneratorPanel';
import { FreeServersPanel } from './components/FreeServersPanel';
import { StealthVpsPanel } from './components/StealthVpsPanel';
import { LeakAuditPanel } from './components/LeakAuditPanel';
import { ClientAppsPanel } from './components/ClientAppsPanel';

type NavTab = 'warp' | 'relays' | 'stealth' | 'audit' | 'apps';

const NAV_ITEMS: { id: NavTab; label: string; breadcrumb: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'warp', label: 'WARP+ & QR Unblock', breadcrumb: 'Instant WARP+ Clean IP & QR', icon: Zap },
  { id: 'relays', label: 'TCP-443 Free Servers', breadcrumb: 'Free OpenVPN TCP-443 Relays', icon: Globe },
  { id: 'stealth', label: 'Stealth TLS-443 VPS', breadcrumb: 'Pakistan Stealth TLS-443 Builder', icon: Lock },
  { id: 'audit', label: 'IP & Leak Check', breadcrumb: 'IP, DNS & WebRTC Leak Audit', icon: Activity },
  { id: 'apps', label: 'Android & Windows Apps', breadcrumb: 'Native Mobile & Desktop Clients', icon: Smartphone },
];

export function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('warp');
  const [dnsMode, setDnsMode] = useState<DnsMode>('adblock');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const currentNav = NAV_ITEMS.find((n) => n.id === activeTab) || NAV_ITEMS[0];

  const selectTab = (tab: NavTab) => {
    setActiveTab(tab);
    setMobileMenuOpen(false);
  };

  return (
    <div className="min-h-screen bg-[#0B0F19] text-slate-100 flex flex-col lg:flex-row">
      {/* Desktop Sidebar (264px width) */}
      <aside className="hidden lg:flex lg:w-[264px] lg:flex-col lg:shrink-0 border-r border-slate-800/90 bg-[#0E1422]">
        <div className="h-16 px-6 flex items-center border-b border-slate-800/90">
          <button
            type="button"
            onClick={() => setActiveTab('warp')}
            className="flex items-center gap-2.5 text-left cursor-pointer whitespace-nowrap shrink-0"
          >
            <Shield className="h-5 w-5 text-[#00D2B4]" />
            <span className="font-display text-lg font-bold tracking-tight text-white">
              MyVPN Stealth
            </span>
          </button>
        </div>

        <nav className="flex-1 px-3 py-5 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => selectTab(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-[#00D2B4]/12 text-[#00D2B4]'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/40'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-5 border-t border-slate-800/90 text-xs text-slate-400 space-y-1.5">
          <div className="font-medium text-slate-200">Active DNS Profile</div>
          <div className="font-mono text-slate-400 tabular-nums">
            {dnsMode === 'adblock'
              ? '94.140.14.14 · Unfiltered AdBlock'
              : dnsMode === 'google'
                ? '8.8.8.8 · Google Unfiltered'
                : '1.1.1.1 · Cloudflare Unfiltered'}
          </div>
          <div className="text-slate-500 pt-1">
            Telegram MTProto · IPv6 Shield · TLS 443
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar Contract: Breadcrumb on Left, 1 Primary Action on Right */}
        <header className="h-16 px-4 sm:px-8 border-b border-slate-800/90 bg-[#0B0F19]/95 flex items-center justify-between gap-8 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              aria-label="Toggle Menu"
              className="lg:hidden p-2 rounded-lg text-slate-300 hover:bg-slate-800"
            >
              {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="font-display font-semibold text-slate-300 whitespace-nowrap">
                MyVPN
              </span>
              <span className="text-slate-600" aria-hidden="true">/</span>
              <span className="font-medium text-slate-100 truncate">
                {currentNav.breadcrumb}
              </span>
            </div>
          </div>

          <div className="shrink-0">
            <button
              type="button"
              onClick={() => setActiveTab(activeTab === 'apps' ? 'warp' : 'apps')}
              className="px-4 py-2 rounded-lg bg-[#00D2B4] text-[#06201C] text-xs font-semibold hover:bg-[#14e2c5] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {activeTab === 'apps' ? 'Generate Free Config' : 'Get Android & PC App'}
            </button>
          </div>
        </header>

        {/* Mobile Slide-Down Navigation */}
        {mobileMenuOpen && (
          <nav className="lg:hidden border-b border-slate-800 bg-[#0E1422] px-4 py-3 space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectTab(item.id)}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium ${
                    active ? 'bg-[#00D2B4]/15 text-[#00D2B4]' : 'text-slate-300'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        )}

        {/* Viewport Workspace */}
        <main className="flex-1 px-4 sm:px-8 py-8 max-w-6xl w-full mx-auto">
          {activeTab === 'warp' && (
            <WarpGeneratorPanel dnsMode={dnsMode} onDnsModeChange={setDnsMode} />
          )}
          {activeTab === 'relays' && <FreeServersPanel dnsMode={dnsMode} />}
          {activeTab === 'stealth' && (
            <StealthVpsPanel dnsMode={dnsMode} onDnsModeChange={setDnsMode} />
          )}
          {activeTab === 'audit' && <LeakAuditPanel />}
          {activeTab === 'apps' && <ClientAppsPanel />}
        </main>

        <footer className="px-4 sm:px-8 py-5 border-t border-slate-800/70 text-xs text-slate-500 flex flex-col sm:flex-row items-center justify-between gap-2 max-w-6xl w-full mx-auto">
          <span>MyVPN Stealth Suite · WireGuard TLS-443 &amp; OpenVPN Anti-DPI Platform</span>
          <span>Encrypted Tunnel DNS · Zero Traffic Logging</span>
        </footer>
      </div>
    </div>
  );
}

export default App;
