import React, { useEffect, useMemo, useState } from 'react';
import { Download, Copy, Check, RefreshCw, Search } from 'lucide-react';
import type { DnsMode, VpnServerProfile } from '../types';

interface Props {
  dnsMode: DnsMode;
}

function countryFlag(cc: string) {
  if (!cc || cc.length !== 2) return '';
  return cc
    .toUpperCase()
    .replace(/./g, (c) => String.fromCodePoint(127397 + c.charCodeAt(0)));
}

export const FreeServersPanel: React.FC<Props> = ({ dnsMode }) => {
  const [servers, setServers] = useState<VpnServerProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filterMode, setFilterMode] = useState<'all' | 'tcp443' | 'fast'>('tcp443');
  const [query, setQuery] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [selectedServer, setSelectedServer] = useState<VpnServerProfile | null>(null);

  const loadServers = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/servers/vpngate?dns=${encodeURIComponent(dnsMode)}`);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      const list = (data.servers || []) as VpnServerProfile[];
      setServers(list);
      if (list.length > 0 && !list.some((s) => s.isStealth443)) {
        setFilterMode('all');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load free OpenVPN servers.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadServers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dnsMode]);

  const filtered = useMemo(() => {
    return servers.filter((s) => {
      if (filterMode === 'tcp443' && !s.isStealth443) return false;
      if (filterMode === 'fast' && s.speedNum < 25) return false;
      if (query.trim()) {
        const q = query.toLowerCase();
        return (
          s.country.toLowerCase().includes(q) ||
          s.countryCode.toLowerCase().includes(q) ||
          s.ip.includes(q)
        );
      }
      return true;
    });
  }, [servers, filterMode, query]);

  const downloadOvpn = (srv: VpnServerProfile) => {
    const blob = new Blob([srv.config], { type: 'application/x-openvpn-profile;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `myvpn-${srv.countryCode.toLowerCase()}-${srv.ip.replace(/\./g, '-')}-${srv.port}.ovpn`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const copyOvpn = async (srv: VpnServerProfile) => {
    await navigator.clipboard.writeText(srv.config);
    setCopiedId(srv.id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="max-w-2xl">
          <h1 className="text-2xl font-bold tracking-tight text-slate-50" style={{ textWrap: 'balance' }}>
            Free OpenVPN TCP-443 Relay Directory
          </h1>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-400">
            Fetched live via our Singapore Cloud Relay so you can download working TCP Port 443 configs even when VPNGate is blocked by PTCL, Jazz, or Zong. Every config includes clean DNS and IPv6 leak blocking.
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={loadServers}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-[#131A2A] px-4 py-2 text-xs font-semibold text-slate-100 hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh Live Relay
        </button>
      </div>

      {/* Filter & Search Bar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-1 rounded-lg bg-[#131A2A] p-1 border border-slate-800 w-fit">
          <button
            type="button"
            onClick={() => setFilterMode('tcp443')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              filterMode === 'tcp443' ? 'bg-[#00D2B4] text-[#06201C] font-semibold' : 'text-slate-300 hover:text-white'
            }`}
          >
            TCP 443 Stealth
          </button>
          <button
            type="button"
            onClick={() => setFilterMode('fast')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              filterMode === 'fast' ? 'bg-[#00D2B4] text-[#06201C] font-semibold' : 'text-slate-300 hover:text-white'
            }`}
          >
            High Speed (25+ Mbps)
          </button>
          <button
            type="button"
            onClick={() => setFilterMode('all')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              filterMode === 'all' ? 'bg-[#00D2B4] text-[#06201C] font-semibold' : 'text-slate-300 hover:text-white'
            }`}
          >
            All Servers ({servers.length})
          </button>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="h-4 w-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by country or IP..."
            className="w-full rounded-lg bg-[#131A2A] border border-slate-800 pl-9 pr-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#00D2B4]"
          />
        </div>
      </div>

      {/* Data Table */}
      <div className="rounded-xl bg-[#131A2A] border border-slate-800/90 overflow-hidden">
        {loading ? (
          <div className="divide-y divide-slate-800/70">
            {Array.from({ length: 7 }).map((_, idx) => (
              <div key={idx} className="flex items-center justify-between px-5 py-3.5 animate-pulse">
                <div className="h-4 w-44 rounded bg-slate-800" />
                <div className="h-4 w-32 rounded bg-slate-800" />
                <div className="h-4 w-24 rounded bg-slate-800" />
                <div className="h-7 w-28 rounded bg-slate-800" />
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="p-10 text-center space-y-3">
            <p className="text-sm font-medium text-rose-400">{error}</p>
            <p className="text-xs text-slate-400">
              Use the WARP+ Clean-IP Generator tab for instant access, or retry fetching the relay list.
            </p>
            <button
              type="button"
              onClick={loadServers}
              className="rounded-lg bg-slate-800 px-4 py-2 text-xs font-medium text-slate-100 hover:bg-slate-700"
            >
              Try Again
            </button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <p className="text-sm font-medium text-slate-200">No servers match your current filter.</p>
            <button
              type="button"
              onClick={() => {
                setFilterMode('all');
                setQuery('');
              }}
              className="rounded-lg bg-[#00D2B4] px-4 py-2 text-xs font-semibold text-[#06201C]"
            >
              Show All Servers
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-xs font-semibold text-slate-400">
                  <th className="py-3 px-5">Country &amp; Region</th>
                  <th className="py-3 px-4">Endpoint</th>
                  <th className="py-3 px-4">Transport</th>
                  <th className="py-3 px-4 text-right">Speed</th>
                  <th className="py-3 px-4 text-right">Ping</th>
                  <th className="py-3 px-5 text-right">Config Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-sm">
                {filtered.map((srv) => (
                  <tr
                    key={srv.id}
                    className="hover:bg-slate-800/30 transition-colors"
                  >
                    <td className="py-2.5 px-5 font-medium text-slate-100 whitespace-nowrap">
                      <span className="mr-2">{countryFlag(srv.countryCode)}</span>
                      {srv.country}
                      <span className="text-xs text-slate-500 ml-1.5">· {srv.countryCode}</span>
                    </td>
                    <td className="py-2.5 px-4 font-mono text-xs text-slate-300 tabular-nums whitespace-nowrap">
                      {srv.ip}:{srv.port}
                    </td>
                    <td className="py-2.5 px-4 text-xs whitespace-nowrap">
                      <span className={srv.isStealth443 ? 'text-[#00D2B4] font-semibold' : 'text-slate-400'}>
                        {srv.isStealth443 ? 'TCP 443 (Firewall Bypass)' : `${srv.proto} ${srv.port}`}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono text-xs text-slate-200 tabular-nums whitespace-nowrap">
                      {srv.speedNum.toFixed(1)} Mbps
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono text-xs text-slate-400 tabular-nums whitespace-nowrap">
                      {srv.pingNum} ms
                    </td>
                    <td className="py-2.5 px-5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => downloadOvpn(srv)}
                          className="inline-flex items-center gap-1.5 rounded-md bg-[#00D2B4]/15 hover:bg-[#00D2B4]/25 text-[#00D2B4] px-2.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer"
                        >
                          <Download className="h-3.5 w-3.5" />
                          .ovpn
                        </button>
                        <button
                          type="button"
                          onClick={() => copyOvpn(srv)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800 transition-colors cursor-pointer"
                        >
                          {copiedId === srv.id ? (
                            <>
                              <Check className="h-3.5 w-3.5 text-[#00D2B4]" />
                              Copied
                            </>
                          ) : (
                            <>
                              <Copy className="h-3.5 w-3.5" />
                              Copy
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedServer(selectedServer?.id === srv.id ? null : srv)}
                          className="text-xs text-slate-400 hover:text-slate-200 px-1.5 py-1 cursor-pointer"
                        >
                          {selectedServer?.id === srv.id ? 'Hide' : 'Inspect'}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {selectedServer && (
        <div className="rounded-xl bg-[#131A2A] border border-slate-800/90 p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div className="text-sm font-semibold text-slate-100">
              {selectedServer.name} · Patched OpenVPN Profile (Clean DNS + IPv6 Block)
            </div>
            <button
              type="button"
              onClick={() => setSelectedServer(null)}
              className="text-xs text-slate-400 hover:text-white"
            >
              Close
            </button>
          </div>
          <pre className="max-h-56 overflow-auto rounded-lg bg-[#0B0F19] border border-slate-800 p-3 text-xs font-mono text-slate-300 select-all">
            {selectedServer.config}
          </pre>
        </div>
      )}
    </div>
  );
};
