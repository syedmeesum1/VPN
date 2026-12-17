import React, { useEffect, useState } from 'react';
import { Download, ExternalLink, Smartphone, Monitor } from 'lucide-react';
import type { ReleaseInfoResponse } from '../types';

export const ClientAppsPanel: React.FC = () => {
  const [release, setRelease] = useState<ReleaseInfoResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch('/api/releases/latest');
        if (res.ok) {
          const data = (await res.json()) as ReleaseInfoResponse;
          if (active) setRelease(data);
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="space-y-8">
      <div className="max-w-3xl">
        <h1 className="text-2xl font-bold tracking-tight text-slate-50" style={{ textWrap: 'balance' }}>
          MyVPN Native Clients for Android &amp; Windows
        </h1>
        <p className="mt-1.5 text-sm leading-relaxed text-slate-400">
          Your repository includes native OS-level VPN clients for Android (Expo + WireGuard/OpenVPN Java engine) and Windows (Electron system tunnel service), upgraded with automatic WARP Clean-IP port rotation, IPv6 leak shield, and Singapore relay fallback.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-2 items-stretch">
        {/* Android App Panel */}
        <div className="rounded-xl bg-[#131A2A] border border-slate-800/90 p-6 flex flex-col justify-between space-y-6">
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <Smartphone className="h-5 w-5 text-[#00D2B4]" />
                <h2 className="text-lg font-semibold text-slate-100">MyVPN for Android (APK)</h2>
              </div>
              {release?.tagName && (
                <span className="text-xs font-mono text-slate-400 tabular-nums">
                  {release.tagName} {release.apkSizeMb ? `· ${release.apkSizeMb} MB` : ''}
                </span>
              )}
            </div>

            <p className="text-sm text-slate-400 leading-relaxed">
              Full device-wide Android VpnService supporting Stealth TLS-443, WireGuard, Cloudflare WARP+ Clean-IP auto-rotation, OpenVPN TCP-443 free relays, QR code scanner, and per-app Split Tunneling (e.g., keep local Pakistani banking apps outside the VPN while Telegram &amp; browsers stay encrypted).
            </p>

            <div className="border-t border-slate-800 pt-4 space-y-2 text-xs text-slate-300">
              <div className="font-semibold text-slate-200">Upgraded in /mobile:</div>
              <p className="text-slate-400">· Smart Protocol Mode (Auto / Stealth TCP-443 / WARP+ Dual-Stack MTU 1280 for YouTube QUIC)</p>
              <p className="text-slate-400">· Real 2-stage YouTube media throughput &amp; Telegram latency diagnostics over TRANSPORT_VPN</p>
              <p className="text-slate-400">· Full Dual-Stack IPv4+IPv6 tunnel capture prevents Android allowFamily IPv6 bypass leaks</p>
              <p className="text-slate-400">· Foreground anti-kill watchdog + Cloud Run Singapore mirror fallback for Pakistan ISPs</p>
            </div>
          </div>

          <div className="pt-2 flex flex-wrap items-center gap-3">
            {loading ? (
              <div className="h-10 w-44 rounded-lg bg-slate-800 animate-pulse" />
            ) : release?.apkDownloadUrl ? (
              <a
                href={release.apkDownloadUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 rounded-lg bg-[#00D2B4] px-4 py-2.5 text-sm font-semibold text-[#06201C] hover:bg-[#14e2c5] transition-colors"
              >
                <Download className="h-4 w-4" />
                Download {release.apkName || 'MyVPN.apk'}
              </a>
            ) : (
              <a
                href={release?.htmlUrl || 'https://github.com/syedmeesum1/VPN/releases'}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 rounded-lg bg-[#00D2B4] px-4 py-2.5 text-sm font-semibold text-[#06201C] hover:bg-[#14e2c5] transition-colors"
              >
                <ExternalLink className="h-4 w-4" />
                Open GitHub APK Releases
              </a>
            )}
            <span className="text-xs text-slate-500">
              Pushing to GitHub automatically compiles a fresh signed APK via GitHub Actions.
            </span>
          </div>
        </div>

        {/* Windows Desktop Panel */}
        <div className="rounded-xl bg-[#131A2A] border border-slate-800/90 p-6 flex flex-col justify-between space-y-6">
          <div className="space-y-4">
            <div className="flex items-center gap-2.5">
              <Monitor className="h-5 w-5 text-[#00D2B4]" />
              <h2 className="text-lg font-semibold text-slate-100">MyVPN for Windows (Desktop)</h2>
            </div>

            <p className="text-sm text-slate-400 leading-relaxed">
              System-wide Windows Electron client (<code className="text-slate-200">/app</code>) with system tray support, built-in local TLS-443 Stealth bridge, WireGuard NT kernel tunnel integration, and OpenVPN TCP-443 client support for Telegram Desktop and all browsers.
            </p>

            <div className="border-t border-slate-800 pt-4 space-y-2">
              <div className="text-xs font-semibold text-slate-200">Run on Windows (Administrator PowerShell):</div>
              <pre className="rounded-lg bg-[#0B0F19] border border-slate-800 p-3 text-xs font-mono text-slate-300 select-all">
{`cd app
npm install
npm start`}
              </pre>
            </div>
          </div>

          <div className="border-t border-slate-800 pt-4 text-xs text-slate-400">
            Tip: You can also import any <code className="text-slate-200">.conf</code> or <code className="text-slate-200">.ovpn</code> downloaded from the tabs on the left directly into MyVPN Windows (<strong className="text-slate-200">Servers → + Add → Import</strong>) or official WireGuard / OpenVPN Connect on iOS &amp; macOS.
          </div>
        </div>
      </div>
    </div>
  );
};
