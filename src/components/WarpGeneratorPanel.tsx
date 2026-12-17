import React, { useEffect, useState } from 'react';
import { Copy, Check, Download, RefreshCw, QrCode } from 'lucide-react';
import type { DnsMode, WarpGenerateResponse, WarpPresetId } from '../types';

const PRESET_OPTIONS: { id: WarpPresetId; label: string; portInfo: string }[] = [
  { id: 'pk-4500', label: 'Pakistan Clean IP (Port 4500)', portInfo: '188.114.96.3:4500 · Best for Jazz, Zong & PTCL' },
  { id: 'pk-500', label: 'Pakistan Alternate (Port 500)', portInfo: '188.114.97.3:500 · IKEv2 UDP bypass port' },
  { id: 'pk-854', label: 'Cloudflare Assigned PoP (Port 4500)', portInfo: 'Auto-assigned 162.159.192.x:4500 · Dual-Stack QUIC Ready' },
  { id: 'pk-1701', label: '4G Mobile Fallback (Port 1701)', portInfo: '162.159.195.1:1701 · Alternate LTE carrier route' },
  { id: 'default-2408', label: 'Standard WARP (Port 2408)', portInfo: '162.159.193.10:2408 · Default fiber endpoint' },
];

const DNS_OPTIONS: { id: DnsMode; title: string; desc: string }[] = [
  {
    id: 'adblock',
    title: 'Unfiltered + AdBlock DNS (94.140.14.14)',
    desc: 'Unblocks Telegram and all 18+ sites while blocking malicious popup ads and trackers.',
  },
  {
    id: 'cloudflare',
    title: 'Cloudflare Unfiltered (1.1.1.1)',
    desc: 'Raw fast DNS inside encrypted tunnel with zero content restrictions.',
  },
  {
    id: 'google',
    title: 'Google Unfiltered (8.8.8.8)',
    desc: 'Reliable global resolver routed strictly through the VPN tunnel.',
  },
];

interface Props {
  dnsMode: DnsMode;
  onDnsModeChange: (mode: DnsMode) => void;
}

export const WarpGeneratorPanel: React.FC<Props> = ({ dnsMode, onDnsModeChange }) => {
  const [preset, setPreset] = useState<WarpPresetId>('pk-4500');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<WarpGenerateResponse | null>(null);
  const [copied, setCopied] = useState(false);

  // Custom QR converter state
  const [customMode, setCustomMode] = useState(false);
  const [customText, setCustomText] = useState('');
  const [customQr, setCustomQr] = useState<string | null>(null);
  const [customErr, setCustomErr] = useState<string | null>(null);

  const generateWarp = async (selectedPreset = preset, selectedDns = dnsMode) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/warp/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpointPreset: selectedPreset, dnsMode: selectedDns }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      setResult(data as WarpGenerateResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not generate WARP configuration.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    generateWarp(preset, dnsMode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleCopy = async (text: string) => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2200);
  };

  const handleDownload = () => {
    if (!result) return;
    const blob = new Blob([result.profile.config], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `myvpn-pk-${preset}.conf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleCustomQr = async (e: React.FormEvent) => {
    e.preventDefault();
    setCustomErr(null);
    setCustomQr(null);
    try {
      const res = await fetch('/api/qr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: customText }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Failed to render QR');
      setCustomQr(data.qrDataUrl);
    } catch (err) {
      setCustomErr(err instanceof Error ? err.message : 'Invalid config');
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="max-w-2xl">
          <h1 className="text-2xl font-bold tracking-tight text-slate-50" style={{ textWrap: 'balance' }}>
            Instant Free WireGuard &amp; WARP+ Clean-IP Generator
          </h1>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-400">
            Generates a fresh Cloudflare WireGuard keypair using non-throttled ports (4500, 500, 854) and IPv6 leak capture so Telegram, video streaming, and restricted websites open smoothly in Pakistan.
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-lg bg-[#131A2A] p-1 border border-slate-800 shrink-0">
          <button
            type="button"
            onClick={() => setCustomMode(false)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              !customMode ? 'bg-[#00D2B4] text-[#06201C] font-semibold' : 'text-slate-300 hover:text-white'
            }`}
          >
            WARP+ Generator
          </button>
          <button
            type="button"
            onClick={() => setCustomMode(true)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              customMode ? 'bg-[#00D2B4] text-[#06201C] font-semibold' : 'text-slate-300 hover:text-white'
            }`}
          >
            Custom Config to QR
          </button>
        </div>
      </div>

      {!customMode ? (
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 items-stretch">
          {/* Left Configuration Controls */}
          <div className="lg:col-span-7 rounded-xl bg-[#131A2A] border border-slate-800/90 p-6 flex flex-col justify-between space-y-6">
            <div className="space-y-6">
              <div>
                <label className="block text-sm font-semibold text-slate-200 mb-2">
                  1. Select Pakistan ISP Anti-Block Endpoint
                </label>
                <div className="divide-y divide-slate-800/80 border-t border-b border-slate-800/80">
                  {PRESET_OPTIONS.map((opt) => {
                    const active = preset === opt.id;
                    return (
                      <label
                        key={opt.id}
                        className="flex items-center justify-between py-3 cursor-pointer hover:bg-slate-800/20 px-2 transition-colors"
                      >
                        <div className="pr-4">
                          <div className="text-sm font-medium text-slate-100">{opt.label}</div>
                          <div className="text-xs text-slate-400 font-mono mt-0.5">{opt.portInfo}</div>
                        </div>
                        <input
                          type="radio"
                          name="warpPreset"
                          checked={active}
                          onChange={() => {
                            setPreset(opt.id);
                            generateWarp(opt.id, dnsMode);
                          }}
                          className="h-4 w-4 accent-[#00D2B4]"
                        />
                      </label>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="block text-sm font-semibold text-slate-200 mb-2">
                  2. Tunnel DNS Mode (Anti-Censorship &amp; Popup Protection)
                </label>
                <div className="divide-y divide-slate-800/80 border-t border-b border-slate-800/80">
                  {DNS_OPTIONS.map((d) => (
                    <label
                      key={d.id}
                      className="flex items-center justify-between py-3 cursor-pointer hover:bg-slate-800/20 px-2 transition-colors"
                    >
                      <div className="pr-4">
                        <div className="text-sm font-medium text-slate-100">{d.title}</div>
                        <div className="text-xs text-slate-400 mt-0.5">{d.desc}</div>
                      </div>
                      <input
                        type="radio"
                        name="dnsMode"
                        checked={dnsMode === d.id}
                        onChange={() => {
                          onDnsModeChange(d.id);
                          generateWarp(preset, d.id);
                        }}
                        className="h-4 w-4 accent-[#00D2B4]"
                      />
                    </label>
                  ))}
                </div>
              </div>
            </div>

            <div className="pt-2 flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={loading}
                onClick={() => generateWarp(preset, dnsMode)}
                className="inline-flex items-center gap-2 rounded-lg bg-[#00D2B4] px-4 py-2.5 text-sm font-semibold text-[#06201C] hover:bg-[#14e2c5] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
                {loading ? 'Registering Fresh Keypair...' : 'Generate New Identity'}
              </button>

              {result && (
                <>
                  <button
                    type="button"
                    onClick={handleDownload}
                    className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800/60 px-4 py-2.5 text-sm font-medium text-slate-100 hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Download className="h-4 w-4" />
                    Download .conf
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCopy(result.profile.config)}
                    className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800/60 px-4 py-2.5 text-sm font-medium text-slate-100 hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {copied ? <Check className="h-4 w-4 text-[#00D2B4]" /> : <Copy className="h-4 w-4" />}
                    {copied ? 'Copied Config' : 'Copy Config'}
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Right QR & Config Output */}
          <div className="lg:col-span-5 rounded-xl bg-[#131A2A] border border-slate-800/90 p-6 flex flex-col justify-between">
            {error ? (
              <div className="my-auto text-center py-10 space-y-3">
                <p className="text-sm font-medium text-rose-400">{error}</p>
                <button
                  type="button"
                  onClick={() => generateWarp(preset, dnsMode)}
                  className="rounded-lg bg-slate-800 px-4 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
                >
                  Retry Registration
                </button>
              </div>
            ) : loading && !result ? (
              <div className="space-y-4 animate-pulse py-6">
                <div className="mx-auto h-56 w-56 rounded-xl bg-slate-800/80" />
                <div className="h-4 w-3/4 mx-auto rounded bg-slate-800/80" />
                <div className="h-32 w-full rounded-lg bg-slate-800/80" />
              </div>
            ) : result ? (
              <div className="space-y-5">
                <div className="text-center">
                  <div className="text-sm font-semibold text-slate-100">
                    Scan in MyVPN Android or WireGuard App
                  </div>
                  <div className="mt-1 text-xs text-slate-400 font-mono tabular-nums">
                    {result.profile.endpoint} · MTU 1280 · IPv6 Shield Active
                  </div>
                </div>

                <div className="mx-auto w-fit rounded-xl bg-white p-3">
                  <img
                    src={result.qrDataUrl}
                    alt="WireGuard Configuration QR Code"
                    referrerPolicy="no-referrer"
                    className="h-52 w-52 object-contain"
                  />
                </div>

                <div className="border-t border-slate-800/90 pt-4">
                  <div className="flex items-center justify-between text-xs text-slate-400 mb-2">
                    <span>Generated WireGuard Profile</span>
                    <span className="font-mono tabular-nums">DNS {result.profile.dns}</span>
                  </div>
                  <pre className="max-h-48 overflow-auto rounded-lg bg-[#0B0F19] p-3 text-xs leading-relaxed text-slate-300 font-mono select-all border border-slate-800/80">
                    {result.profile.config}
                  </pre>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 rounded-xl bg-[#131A2A] border border-slate-800/90 p-6">
          <form onSubmit={handleCustomQr} className="lg:col-span-7 space-y-4">
            <div>
              <h2 className="text-base font-semibold text-slate-100">
                Convert Any Stealth TLS-443 or WireGuard Config to QR
              </h2>
              <p className="text-xs text-slate-400 mt-1">
                Paste the output from <code className="text-slate-200">setup-stealth.sh</code> (starting with <code className="text-slate-200"># wg-tls:</code>) or any WireGuard <code className="text-slate-200">.conf</code> to scan on your phone.
              </p>
            </div>
            <textarea
              rows={9}
              value={customText}
              onChange={(e) => setCustomText(e.target.value)}
              placeholder={`# wg-tls: 203.0.113.10:443 sni=www.microsoft.com key=... pin=...\n[Interface]\nPrivateKey = ...\nAddress = 10.8.0.2/32, fd00:10:8::2/128\nDNS = 94.140.14.14, 94.140.15.15\nMTU = 1280\n\n[Peer]\nPublicKey = ...\nEndpoint = 127.0.0.1:51820\nAllowedIPs = 0.0.0.0/0, ::/0`}
              className="w-full rounded-lg bg-[#0B0F19] border border-slate-800 p-3 text-xs font-mono text-slate-200 focus:outline-none focus:border-[#00D2B4]"
              required
            />
            {customErr && <p className="text-xs text-rose-400">{customErr}</p>}
            <button
              type="submit"
              className="inline-flex items-center gap-2 rounded-lg bg-[#00D2B4] px-4 py-2 text-sm font-semibold text-[#06201C] hover:bg-[#14e2c5] transition-colors cursor-pointer"
            >
              <QrCode className="h-4 w-4" />
              Generate Scannable QR
            </button>
          </form>

          <div className="lg:col-span-5 flex flex-col items-center justify-center border-t lg:border-t-0 lg:border-l border-slate-800 pt-6 lg:pt-0 lg:pl-6">
            {customQr ? (
              <div className="text-center space-y-3">
                <div className="rounded-xl bg-white p-3 inline-block">
                  <img
                    src={customQr}
                    alt="Custom VPN Config QR"
                    referrerPolicy="no-referrer"
                    className="h-56 w-56 object-contain"
                  />
                </div>
                <p className="text-xs text-slate-400">
                  Open MyVPN Android → Servers → Tap QR to import immediately.
                </p>
              </div>
            ) : (
              <p className="text-xs text-slate-500 text-center max-w-xs">
                Your generated QR code will appear here for instant camera scanning in MyVPN Mobile.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
