import React, { useState } from 'react';
import { Check, Copy, Download, ExternalLink } from 'lucide-react';

interface PiSetupViewProps {
  onOpenProjector: (pressId: 'A' | 'B') => void;
}

const CopyBlock: React.FC<{ label: string; code: string }> = ({ label, code }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="overflow-hidden rounded-lg border border-slate-800 bg-[#0d1015]">
      <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
        <span className="text-xs font-medium text-slate-300">{label}</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="flex items-center gap-1 rounded px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800 hover:text-white"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="overflow-x-auto p-3.5 font-mono text-xs leading-relaxed text-slate-200">
        <code>{code}</code>
      </pre>
    </div>
  );
};

export const PiSetupView: React.FC<PiSetupViewProps> = ({ onOpenProjector }) => {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const controllerUrl = origin;
  const pressAUrl = `${origin}/?mode=projector&press=A`;
  const pressBUrl = `${origin}/?mode=projector&press=B`;

  const [mountHeightIn, setMountHeightIn] = useState(44);
  const [throwRatio, setThrowRatio] = useState(0.5);
  const projectedWidthIn = Number((mountHeightIn / throwRatio).toFixed(1));
  const projectedHeightIn = Number((projectedWidthIn * (9 / 16)).toFixed(1));

  const installScript = `sudo apt update && sudo apt install -y chromium unclutter xdotool

# Disable screen blanking on Raspberry Pi OS (X11/LXDE)
cat << 'EOF' >> ~/.config/lxsession/LXDE-pi/autostart
@xset s off
@xset -dpms
@xset s noblank
@unclutter -idle 0.5 -root
EOF`;

  const dualHdmiScript = `#!/usr/bin/env bash
# Dual-projector launcher for Raspberry Pi 4 / Pi 5 (HDMI-0 = Press A, HDMI-1 = Press B)
sleep 6

# Launch Press A projector on primary display (0,0)
chromium --kiosk --incognito --noerrdialogs --disable-infobars \\
  --window-position=0,0 --app="${pressAUrl}" &

# Launch Press B projector on secondary display (offset by Display 1 width, e.g. 1920px)
chromium --kiosk --incognito --noerrdialogs --disable-infobars \\
  --window-position=1920,0 --user-data-dir=/tmp/chrome-press-b \\
  --app="${pressBUrl}" &`;

  const singlePressScript = `# Single-Pi kiosk launcher (run on Pi dedicated to Press A)
chromium --kiosk --incognito --noerrdialogs --disable-infobars \\
  --autoplay-policy=no-user-gesture-required \\
  --app="${pressAUrl}"`;

  return (
    <div className="mx-auto max-w-5xl space-y-10 px-6 py-8">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800 pb-6">
        <div>
          <h1 className="font-display text-3xl font-semibold tracking-wide text-white">
            Raspberry Pi & Barcode Scanner Setup
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-400">
            One Raspberry Pi 4 or 5 has two micro-HDMI ports, so a single board can drive both overhead heat press projectors while you run the controls from an iPad.
          </p>
        </div>
        <a
          href="/api/export/zip"
          download="platenbeam.zip"
          className="inline-flex items-center gap-2 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-black whitespace-nowrap transition-colors hover:bg-amber-400"
        >
          <Download className="h-4 w-4" />
          Download Project ZIP
        </a>
      </div>

      {/* Step 1: Station URLs */}
      <section className="space-y-4">
        <div>
          <h2 className="text-lg font-semibold text-white">01. Your Live Station URLs</h2>
          <p className="mt-1 text-sm text-slate-400">
            Any change you make or QR code you scan on the iPad pushes instantaneously to both projector URLs below.
          </p>
        </div>

        <div className="grid gap-4 md:grid-cols-3">
          {[
            {
              title: 'iPad / Operator Console',
              url: controllerUrl,
              note: 'Bookmarks on iPad home screen',
              action: null,
            },
            {
              title: 'Press A Overhead Projector',
              url: pressAUrl,
              note: 'HDMI-0 fullscreen kiosk',
              action: () => onOpenProjector('A'),
            },
            {
              title: 'Press B Overhead Projector',
              url: pressBUrl,
              note: 'HDMI-1 fullscreen kiosk',
              action: () => onOpenProjector('B'),
            },
          ].map((card) => (
            <div key={card.title} className="rounded-xl border border-slate-800 bg-[#141820] p-4">
              <p className="text-sm font-semibold text-white">{card.title}</p>
              <p className="mt-0.5 text-xs text-slate-400">{card.note}</p>
              <p className="mt-3 break-all rounded bg-[#0d1015] p-2 font-mono text-[11px] text-amber-300">
                {card.url}
              </p>
              {card.action && (
                <button
                  type="button"
                  onClick={card.action}
                  className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-slate-200 hover:text-amber-400"
                >
                  Open preview window
                  <ExternalLink className="h-3 w-3" />
                </button>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* Step 2: Kiosk script */}
      <section className="space-y-4">
        <div>
          <h2 className="text-lg font-semibold text-white">02. Configure Raspberry Pi OS Kiosk Mode</h2>
          <p className="mt-1 text-sm text-slate-400">
            Install Chromium + cursor hiding and prevent the Pi from dimming or blanking the projectors between shirts.
          </p>
        </div>
        <CopyBlock label="Install dependencies & disable screen sleep" code={installScript} />
        <CopyBlock label="Dual-HDMI launcher (1 Pi powering Press A & Press B)" code={dualHdmiScript} />
        <CopyBlock label="Single-projector launcher (if using 1 Pi per press)" code={singlePressScript} />
      </section>

      {/* Step 3: USB Barcode scanner */}
      <section className="space-y-4">
        <div>
          <h2 className="text-lg font-semibold text-white">03. Pair Your USB / Bluetooth Barcode Scanner</h2>
          <p className="mt-1 text-sm text-slate-400">
            Most handheld 2D QR scanners work out of the box with zero drivers on Raspberry Pi and iPads when set to USB HID Keyboard mode.
          </p>
        </div>

        <div className="grid gap-4 md:grid-cols-3">
          <div className="rounded-xl border border-slate-800 bg-[#141820] p-4">
            <h3 className="text-sm font-semibold text-white">HID Keyboard Mode</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              Scan the “USB HID / Keyboard” barcode in your scanner manual so it types scanned QR codes directly into the browser without special drivers.
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#141820] p-4">
            <h3 className="text-sm font-semibold text-white">Append Enter / CR Suffix</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              Make sure your scanner sends a trailing Enter (Carriage Return) key after each scan. PlatenBeam detects rapid typing ending in Enter anywhere on the page.
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#141820] p-4">
            <h3 className="text-sm font-semibold text-white">Where to Plug It In</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              Plug the USB scanner into your press-side controller (iPad via Lightning/USB-C adapter, mini-PC, or Bluetooth paired to the iPad running the console).
            </p>
          </div>
        </div>
      </section>

      {/* Step 4: Overhead projector throw calculator */}
      <section className="space-y-4">
        <div>
          <h2 className="text-lg font-semibold text-white">04. Overhead Mounting & Throw Distance Check</h2>
          <p className="mt-1 text-sm text-slate-400">
            Use a short-throw projector (0.45–0.65 throw ratio) so you can mount it comfortably 24–42 inches above the heat press without hitting your head or the top heat platen handle.
          </p>
        </div>

        <div className="grid gap-6 rounded-xl border border-slate-800 bg-[#141820] p-6 md:grid-cols-2">
          <div className="space-y-4">
            <div>
              <label className="mb-1 flex justify-between text-xs text-slate-300">
                <span>Lens Height Above Platen</span>
                <span className="font-mono tabular-nums text-amber-400">{mountHeightIn}"</span>
              </label>
              <input
                type="range"
                min={18}
                max={96}
                value={mountHeightIn}
                onChange={(e) => setMountHeightIn(Number(e.target.value))}
                className="studio-slider w-full"
              />
            </div>

            <div>
              <label className="mb-1 flex justify-between text-xs text-slate-300">
                <span>Projector Throw Ratio</span>
                <span className="font-mono tabular-nums text-amber-400">{throwRatio.toFixed(2)}:1</span>
              </label>
              <input
                type="range"
                min={0.3}
                max={1.8}
                step={0.05}
                value={throwRatio}
                onChange={(e) => setThrowRatio(Number(e.target.value))}
                className="studio-slider w-full"
              />
              <p className="mt-1 text-[11px] text-slate-500">
                Short-throw ≈ 0.50 · Standard office ≈ 1.20–1.50
              </p>
            </div>
          </div>

          <div className="flex flex-col justify-center rounded-lg border border-slate-800 bg-[#0d1015] p-5">
            <p className="text-xs text-slate-400">Estimated 16:9 Image Footprint on Press</p>
            <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-white">
              {projectedWidthIn}" × {projectedHeightIn}"
            </p>
            <p className="mt-2 text-xs leading-relaxed text-slate-400">
              {projectedWidthIn >= 20 && projectedHeightIn >= 20
                ? 'Covers a 16" × 20" platen with comfortable margin for 4-corner keystone squaring.'
                : 'Image is smaller than a 16" × 20" platen. Raise the mount height or pick a shorter-throw lens.'}
            </p>
          </div>
        </div>
      </section>

      {/* Step 5: Calibrating on the press */}
      <section className="rounded-xl border border-slate-800 bg-[#141820] p-6">
        <h2 className="text-base font-semibold text-white">
          05. Five-Minute First-Time Alignment
        </h2>
        <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-slate-300">
          <li>Lay a blank 16" × 20" cardstock sheet (or use a tape measure) directly on your lower heat platen.</li>
          <li>Open the Press A Projector URL in Chromium fullscreen and double-click (or press <span className="font-mono text-amber-300">C</span>) to show the 4-corner keystone handles.</li>
          <li>Toggle <span className="font-mono text-amber-300">Test Pattern</span> (<span className="font-mono">T</span>) and drag the four corners until the projected amber border sits flush on all four edges of the platen.</li>
          <li>Verify 1" grid ticks against a physical ruler — fine-tune Scale and Offset X/Y until 10 grid squares measure exactly 10 inches.</li>
          <li>Repeat once for Press B. Calibration saves automatically on the server and reloads every time the Raspberry Pi reboots.</li>
        </ol>
      </section>
    </div>
  );
};
