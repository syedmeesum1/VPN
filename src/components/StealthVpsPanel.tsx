import React, { useEffect, useState } from 'react';
import { Copy, Check, Download, Terminal } from 'lucide-react';
import type { DnsMode } from '../types';

const SNI_DOMAINS = [
  { host: 'www.microsoft.com', note: 'Enterprise Microsoft CDN — never blocked on Pakistani ISPs' },
  { host: 'www.cloudflare.com', note: 'Cloudflare web front — blends with normal HTTPS traffic' },
  { host: 'www.bing.com', note: 'Search traffic SNI — low inspection profile' },
  { host: 'dl.google.com', note: 'Android / Chrome update host — whitelisted at full bandwidth' },
  { host: 'aws.amazon.com', note: 'Amazon Cloud HTTPS host' },
];

interface Props {
  dnsMode: DnsMode;
  onDnsModeChange: (m: DnsMode) => void;
}

export const StealthVpsPanel: React.FC<Props> = ({ dnsMode, onDnsModeChange }) => {
  const [clientName, setClientName] = useState('pakistan-phone');
  const [port, setPort] = useState(443);
  const [sni, setSni] = useState('www.microsoft.com');
  const [oneLiner, setOneLiner] = useState('');
  const [addDeviceCmd, setAddDeviceCmd] = useState('');
  const [copiedCmd, setCopiedCmd] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch('/api/stealth/script', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            clientName,
            port,
            sni,
            dnsMode: dnsMode === 'adblock' ? 'adblock' : 'cloudflare',
          }),
        });
        if (!res.ok) return;
        const d = await res.json();
        if (active) {
          setOneLiner(d.oneLiner);
          setAddDeviceCmd(d.addDeviceCmd);
        }
      } catch {
        // ignore
      }
    })();
    return () => {
      active = false;
    };
  }, [clientName, port, sni, dnsMode]);

  const copyCommand = async () => {
    if (!oneLiner) return;
    await navigator.clipboard.writeText(oneLiner);
    setCopiedCmd(true);
    setTimeout(() => setCopiedCmd(false), 2000);
  };

  return (
    <div className="space-y-8">
      <div className="max-w-3xl">
        <h1 className="text-2xl font-bold tracking-tight text-slate-50" style={{ textWrap: 'balance' }}>
          Pakistan Stealth TLS-443 Server Builder (Zero DPI Detection)
        </h1>
        <p className="mt-1.5 text-sm leading-relaxed text-slate-400">
          Plain WireGuard UDP and standard VPN protocols get throttled by national DPI firewalls. MyVPN Stealth wraps WireGuard inside genuine TLS on TCP port 443 with SHA-256 certificate pinning, TCP BBR speed acceleration, and a decoy nginx response for active probers.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 items-stretch">
        {/* Left Configurator */}
        <div className="lg:col-span-6 rounded-xl bg-[#131A2A] border border-slate-800/90 p-6 space-y-5">
          <h2 className="text-base font-semibold text-slate-100">
            Configure Your Private Stealth Node
          </h2>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                First Device Profile Name
              </label>
              <input
                type="text"
                value={clientName}
                onChange={(e) => setClientName(e.target.value)}
                placeholder="pakistan-phone"
                className="w-full rounded-lg bg-[#0B0F19] border border-slate-800 px-3 py-2 text-sm text-slate-100 font-mono focus:outline-none focus:border-[#00D2B4]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                HTTPS Listen Port
              </label>
              <select
                value={port}
                onChange={(e) => setPort(Number(e.target.value))}
                className="w-full rounded-lg bg-[#0B0F19] border border-slate-800 px-3 py-2 text-sm text-slate-100 font-mono focus:outline-none focus:border-[#00D2B4]"
              >
                <option value={443}>443 (Standard HTTPS — Best)</option>
                <option value={8443}>8443 (Alternate HTTPS Port)</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Camouflage TLS SNI Domain (What Your ISP Sees)
            </label>
            <select
              value={sni}
              onChange={(e) => setSni(e.target.value)}
              className="w-full rounded-lg bg-[#0B0F19] border border-slate-800 px-3 py-2 text-sm text-slate-100 font-mono focus:outline-none focus:border-[#00D2B4]"
            >
              {SNI_DOMAINS.map((item) => (
                <option key={item.host} value={item.host}>
                  {item.host} — {item.note}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Encrypted Tunnel DNS Resolver
            </label>
            <div className="flex items-center gap-1 rounded-lg bg-[#0B0F19] p-1 border border-slate-800">
              <button
                type="button"
                onClick={() => onDnsModeChange('adblock')}
                className={`flex-1 px-3 py-2 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  dnsMode === 'adblock' ? 'bg-[#00D2B4] text-[#06201C] font-semibold' : 'text-slate-300 hover:text-white'
                }`}
              >
                Unfiltered + AdBlock (94.140.14.14)
              </button>
              <button
                type="button"
                onClick={() => onDnsModeChange('cloudflare')}
                className={`flex-1 px-3 py-2 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  dnsMode !== 'adblock' ? 'bg-[#00D2B4] text-[#06201C] font-semibold' : 'text-slate-300 hover:text-white'
                }`}
              >
                Cloudflare Raw (1.1.1.1)
              </button>
            </div>
          </div>

          <div className="border-t border-slate-800 pt-4 flex flex-wrap gap-3">
            <a
              href="/api/download/server-script/setup-stealth.sh"
              className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800/60 px-3.5 py-2 text-xs font-medium text-slate-100 hover:bg-slate-800 transition-colors"
            >
              <Download className="h-3.5 w-3.5" />
              Download setup-stealth.sh
            </a>
            <a
              href="/api/download/server-script/setup.sh"
              className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800/60 px-3.5 py-2 text-xs font-medium text-slate-100 hover:bg-slate-800 transition-colors"
            >
              <Download className="h-3.5 w-3.5" />
              Download setup.sh
            </a>
          </div>
        </div>

        {/* Right Command & Architecture Breakdown */}
        <div className="lg:col-span-6 rounded-xl bg-[#131A2A] border border-slate-800/90 p-6 flex flex-col justify-between space-y-6">
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                <Terminal className="h-4 w-4 text-[#00D2B4]" />
                Run on Any Fresh Ubuntu / Debian VPS
              </div>
              <button
                type="button"
                onClick={copyCommand}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#00D2B4] px-3 py-1.5 text-xs font-semibold text-[#06201C] hover:bg-[#14e2c5] transition-colors cursor-pointer"
              >
                {copiedCmd ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedCmd ? 'Copied' : 'Copy Command'}
              </button>
            </div>

            <pre className="overflow-x-auto rounded-lg bg-[#0B0F19] border border-slate-800 p-3.5 text-xs font-mono text-[#00D2B4] select-all leading-relaxed">
              {oneLiner || 'Loading command...'}
            </pre>

            <div className="text-xs text-slate-400 space-y-1">
              <p>
                Works on Oracle Cloud Free Tier, Hetzner (€3.79/mo), DigitalOcean, Hostinger, or AWS Lightsail (pick Singapore, UAE, or Germany for lowest latency to Pakistan).
              </p>
              <p className="font-mono text-slate-300 pt-1">
                Add another phone/PC later: <span className="select-all text-slate-200">{addDeviceCmd}</span>
              </p>
            </div>
          </div>

          <div className="border-t border-slate-800 pt-4 space-y-2.5 text-xs text-slate-300">
            <div className="font-semibold text-slate-100">Built-In Stealth Upgrades Included in Script:</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 text-slate-400">
              <div>01. TLS 443 HTTPS framing hides WireGuard handshakes</div>
              <div>02. Decoy nginx 404 page defeats active ISP probing</div>
              <div>03. Linux TCP BBR boosts 4K video &amp; Telegram downloads</div>
              <div>04. IPv6 tunnel capture blocks dual-stack 4G IP leaks</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
