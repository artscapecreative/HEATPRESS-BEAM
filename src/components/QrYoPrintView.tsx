import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Camera, ExternalLink, Plus, Printer, RefreshCw, ScanLine, Trash2 } from 'lucide-react';
import { PLACEMENT_PRESETS } from '../shared/catalog.ts';
import type { ArtworkItem, JobMapping, YoPrintMcpProbeResult, YoPrintStatus } from '../types.ts';

interface QrYoPrintViewProps {
  mappings: JobMapping[];
  artworks: ArtworkItem[];
  yoPrintStatus: YoPrintStatus | null;
  scannerEnabled: boolean;
  lastScanCode: string | null;
  onToggleScanner: (enabled: boolean) => void;
  onDecodeCode: (code: string) => Promise<void>;
  onCreateMapping: (payload: {
    code: string;
    orderNumber: string;
    customerName: string;
    jobTitle: string;
    garmentSummary: string;
    files: Array<{
      name: string;
      type: 'production_file' | 'mockup';
      url: string;
      aspectRatio: number;
      presetId: string;
      widthIn: number;
    }>;
  }) => Promise<void>;
  onDeleteMapping: (id: string) => Promise<void>;
  onProbeMcp: () => Promise<YoPrintMcpProbeResult>;
}

const QrLabelCanvas: React.FC<{ value: string }> = ({ value }) => {
  const [dataUrl, setDataUrl] = useState<string>('');
  useEffect(() => {
    let active = true;
    QRCode.toDataURL(value, { width: 180, margin: 1, color: { dark: '#000000', light: '#ffffff' } })
      .then((url) => {
        if (active) setDataUrl(url);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [value]);

  if (!dataUrl) return <div className="h-24 w-24 rounded bg-white/10" />;
  return <img src={dataUrl} alt={`QR code for ${value}`} className="h-24 w-24 rounded bg-white p-1" />;
};

export const QrYoPrintView: React.FC<QrYoPrintViewProps> = ({
  mappings,
  artworks,
  yoPrintStatus,
  scannerEnabled,
  lastScanCode,
  onToggleScanner,
  onDecodeCode,
  onCreateMapping,
  onDeleteMapping,
  onProbeMcp,
}) => {
  const [manualCode, setManualCode] = useState('');
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<YoPrintMcpProbeResult | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);

  // Create mapping form state
  const [newCode, setNewCode] = useState('');
  const [newOrder, setNewOrder] = useState('');
  const [newCustomer, setNewCustomer] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [selectedArtworkIds, setSelectedArtworkIds] = useState<string[]>(
    artworks.slice(0, 2).map((a) => a.id)
  );
  const [formMsg, setFormMsg] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  const stopCamera = () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  };

  const startCameraScanner = async () => {
    setCameraError(null);
    const DetectorCtor = (window as unknown as {
      BarcodeDetector?: new (opts: { formats: string[] }) => {
        detect: (el: HTMLVideoElement) => Promise<Array<{ rawValue?: string }>>;
      };
    }).BarcodeDetector;

    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Camera access is not available in this browser.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
      });
      streamRef.current = stream;
      setCameraActive(true);
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }

      if (!DetectorCtor) {
        setCameraError('Live QR decoding requires Chromium BarcodeDetector. Use a USB barcode scanner or enter the code manually.');
        return;
      }

      const detector = new DetectorCtor({ formats: ['qr_code', 'code_128', 'code_39', 'ean_13'] });
      let lastSeen = 0;

      const scanLoop = async () => {
        if (!videoRef.current || !streamRef.current) return;
        try {
          const results = await detector.detect(videoRef.current);
          const value = results[0]?.rawValue?.trim();
          if (value && Date.now() - lastSeen > 2200) {
            lastSeen = Date.now();
            void onDecodeCode(value);
          }
        } catch {
          // ignore transient frame errors
        }
        rafRef.current = requestAnimationFrame(() => void scanLoop());
      };
      rafRef.current = requestAnimationFrame(() => void scanLoop());
    } catch {
      setCameraError('Camera permission denied. Allow camera access or use a USB/Bluetooth barcode scanner.');
    }
  };

  const handleProbe = async () => {
    setProbing(true);
    try {
      const result = await onProbeMcp();
      setProbeResult(result);
    } finally {
      setProbing(false);
    }
  };

  const handleSaveMapping = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormMsg(null);
    if (!newCode.trim()) {
      setFormMsg('Enter the exact QR or barcode string printed on your YoPrint label.');
      return;
    }
    const chosen = artworks.filter((a) => selectedArtworkIds.includes(a.id));
    if (chosen.length === 0) {
      setFormMsg('Select at least one artwork file to attach.');
      return;
    }
    await onCreateMapping({
      code: newCode.trim(),
      orderNumber: newOrder.trim() || newCode.trim(),
      customerName: newCustomer.trim() || 'Print Shop Job',
      jobTitle: newTitle.trim() || `${chosen.length} artwork file${chosen.length > 1 ? 's' : ''}`,
      garmentSummary: 'Custom QR Mapping',
      files: chosen.map((art) => ({
        name: art.name,
        type: 'production_file',
        url: art.url,
        aspectRatio: art.aspectRatio,
        presetId: art.defaultPresetId,
        widthIn: art.defaultWidthIn,
      })),
    });
    setNewCode('');
    setNewOrder('');
    setNewCustomer('');
    setNewTitle('');
    setFormMsg('Mapping saved. Scan or click Test Scan to launch the file picker.');
  };

  return (
    <div className="mx-auto max-w-6xl space-y-8 px-6 py-8">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800 pb-6 no-print">
        <div>
          <h1 className="font-display text-3xl font-semibold tracking-wide text-white">
            QR Scanner & YoPrint Integration
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Scan any YoPrint job label or custom QR code to pull production files and choose which print goes onto Press A or Press B.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onToggleScanner(!scannerEnabled)}
          className={`rounded-lg px-3.5 py-2 text-xs font-medium whitespace-nowrap transition-colors ${
            scannerEnabled
              ? 'bg-amber-500 text-black'
              : 'border border-slate-700 bg-[#141820] text-slate-300'
          }`}
        >
          {scannerEnabled ? 'USB Scanner Active (Global)' : 'USB Scanner Paused'}
        </button>
      </div>

      {/* Live YoPrint MCP & REST connection panel */}
      <div className="grid gap-6 lg:grid-cols-[1.25fr_1fr] no-print">
        <div className="rounded-xl border border-slate-800 bg-[#141820] p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-white">
                YoPrint MCP Server Connection
              </h2>
              <p className="mt-1 font-mono text-xs text-amber-400">
                {yoPrintStatus?.mcpUrl || 'https://mcp.yoprint.com/mcp'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleProbe()}
              disabled={probing}
              className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0d1015] px-3 py-1.5 text-xs font-medium text-white whitespace-nowrap transition-colors hover:border-amber-500 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${probing ? 'animate-spin' : ''}`} />
              {probing ? 'Checking...' : 'Check Connection'}
            </button>
          </div>

          <p className="mt-3 text-sm leading-relaxed text-slate-300">
            YoPrint’s MCP server uses interactive browser OAuth sign-in by default — no static API key is needed when connecting from an MCP client (like Claude or Cursor). For an unattended Raspberry Pi kiosk scanning barcodes all day, PlatenBeam supports three ways to connect:
          </p>

          <dl className="mt-4 divide-y divide-slate-800 border-t border-slate-800 text-xs">
            <div className="flex items-center justify-between gap-4 py-2.5">
              <dt className="text-slate-400">1. MCP Token (server secret)</dt>
              <dd className="font-mono text-slate-200">
                {yoPrintStatus?.mcpTokenConfigured ? 'Configured · YOPRINT_MCP_TOKEN' : 'Not set · Add YOPRINT_MCP_TOKEN'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-2.5">
              <dt className="text-slate-400">2. REST API decode_barcode</dt>
              <dd className="font-mono text-slate-200">
                {yoPrintStatus?.configured
                  ? `Connected · ${yoPrintStatus.teamSlug}`
                  : 'Not set · YOPRINT_API_KEY + YOPRINT_TEAM_SLUG'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-2.5">
              <dt className="text-slate-400">3. Local QR Mapping</dt>
              <dd className="font-mono text-emerald-400">Active · {mappings.length} jobs ready</dd>
            </div>
          </dl>

          {probeResult && (
            <div className="mt-4 rounded-lg border border-slate-700 bg-[#0d1015] p-3.5 text-xs">
              <p className="font-mono text-slate-200">
                {probeResult.reachable
                  ? `MCP Endpoint Reachable (HTTP ${probeResult.status})`
                  : 'Unable to reach MCP endpoint'}
                {probeResult.requiresOAuth ? ' · OAuth browser authorization required' : ''}
              </p>
              {probeResult.toolsCount !== undefined && (
                <p className="mt-1 text-emerald-400">
                  Authenticated successfully · {probeResult.toolsCount} tools discovered
                </p>
              )}
              {probeResult.error && (
                <p className="mt-1 text-rose-400">{probeResult.error}</p>
              )}
              {probeResult.authChallenge && (
                <p className="mt-1 break-all font-mono text-[11px] text-slate-400">
                  Auth challenge: {probeResult.authChallenge}
                </p>
              )}
            </div>
          )}

          <div className="mt-4 flex flex-wrap gap-3 text-xs">
            <a
              href="https://secure.yoprint.com"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-slate-300 underline decoration-slate-600 underline-offset-4 hover:text-amber-400"
            >
              Open YoPrint Dashboard
              <ExternalLink className="h-3 w-3" />
            </a>
            <span className="text-slate-600">·</span>
            <span className="text-slate-400">
              Enable QR labels in YoPrint: Configuration → Settings → General → PDF Advanced Settings
            </span>
          </div>
        </div>

        {/* Manual & Camera QR scanner box */}
        <div className="flex flex-col rounded-xl border border-slate-800 bg-[#141820] p-6">
          <h2 className="text-base font-semibold text-white">Scan or Test a Code</h2>
          <p className="mt-1 text-xs text-slate-400">
            Pull the trigger on any USB/Bluetooth scanner anywhere in the app, or type a code below.
          </p>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (manualCode.trim()) {
                void onDecodeCode(manualCode.trim());
                setManualCode('');
              }
            }}
            className="mt-4 flex gap-2"
          >
            <input
              type="text"
              value={manualCode}
              onChange={(e) => setManualCode(e.target.value)}
              placeholder="e.g. YP-JOB:SO-1042"
              className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-[#0d1015] px-3 py-2 font-mono text-sm text-white placeholder:text-slate-600 focus:border-amber-500 focus:outline-none"
            />
            <button
              type="submit"
              className="flex items-center gap-1.5 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-black whitespace-nowrap hover:bg-amber-400"
            >
              <ScanLine className="h-4 w-4" />
              Load
            </button>
          </form>

          {lastScanCode && (
            <p className="mt-2 font-mono text-[11px] text-slate-400">
              Last scanned: <span className="text-white">{lastScanCode}</span>
            </p>
          )}

          <div className="mt-4 border-t border-slate-800 pt-4">
            {!cameraActive ? (
              <button
                type="button"
                onClick={() => void startCameraScanner()}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-700 bg-[#0d1015] px-4 py-2.5 text-xs font-medium text-slate-200 hover:border-amber-500 hover:text-white"
              >
                <Camera className="h-4 w-4" />
                Use iPad / Webcam QR Scanner
              </button>
            ) : (
              <div className="space-y-2">
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  className="aspect-video w-full rounded-lg border border-slate-700 bg-black object-cover"
                />
                <button
                  type="button"
                  onClick={stopCamera}
                  className="w-full rounded-lg bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
                >
                  Stop Camera
                </button>
              </div>
            )}
            {cameraError && <p className="mt-2 text-xs text-amber-300">{cameraError}</p>}
          </div>
        </div>
      </div>

      {/* Printable QR job cards */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-white">
              Mapped Job QR Labels
            </h2>
            <p className="text-xs text-slate-400">
              Print these real scannable QR codes to test with your handheld scanner or stick onto job travelers.
            </p>
          </div>
          <button
            type="button"
            onClick={() => window.print()}
            className="no-print flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#141820] px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-slate-500"
          >
            <Printer className="h-3.5 w-3.5" />
            Print QR Labels
          </button>
        </div>

        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {mappings.map((job) => (
            <div
              key={job.id}
              className="flex flex-col justify-between rounded-xl border border-slate-800 bg-[#141820] p-4"
            >
              <div className="flex items-start gap-4">
                <QrLabelCanvas value={job.code} />
                <div className="min-w-0 flex-1">
                  <p className="font-mono text-xs text-amber-400">{job.code}</p>
                  <h3 className="mt-1 text-sm font-semibold text-white">{job.customerName}</h3>
                  <p className="mt-0.5 text-xs text-slate-400">{job.jobTitle}</p>
                  <p className="mt-2 font-mono text-[11px] text-slate-500">
                    {job.files.length} file{job.files.length === 1 ? '' : 's'} attached
                  </p>
                </div>
              </div>

              <div className="mt-3 space-y-1 border-t border-slate-800/80 pt-3">
                {job.files.map((f) => {
                  const preset = PLACEMENT_PRESETS.find((p) => p.id === f.presetId)?.shortLabel ?? f.presetId;
                  return (
                    <p key={f.id} className="truncate font-mono text-[11px] text-slate-400">
                      {preset} · {f.widthIn}" W · {f.name}
                    </p>
                  );
                })}
              </div>

              <div className="no-print mt-4 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void onDecodeCode(job.code)}
                  className="flex-1 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-amber-500 hover:text-black"
                >
                  Test Scan ({job.files.length} files)
                </button>
                {job.source === 'local' && (
                  <button
                    type="button"
                    onClick={() => void onDeleteMapping(job.id)}
                    aria-label={`Delete mapping ${job.code}`}
                    className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Add custom mapping form */}
      <form
        onSubmit={(e) => void handleSaveMapping(e)}
        className="no-print rounded-xl border border-slate-800 bg-[#141820] p-6"
      >
        <h2 className="text-base font-semibold text-white">
          Link a YoPrint QR Code to Production Files
        </h2>
        <p className="mt-1 text-xs text-slate-400">
          Scan any printed YoPrint job QR code into the box below, then select one or more uploaded artwork files to trigger the multi-file picker immediately.
        </p>

        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label className="mb-1 block text-xs text-slate-400">QR / Barcode Value</label>
            <input
              type="text"
              value={newCode}
              onChange={(e) => setNewCode(e.target.value)}
              placeholder="Scan or type code"
              className="w-full rounded-lg border border-slate-700 bg-[#0d1015] px-3 py-2 font-mono text-sm text-white placeholder:text-slate-600 focus:border-amber-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-400">Order #</label>
            <input
              type="text"
              value={newOrder}
              onChange={(e) => setNewOrder(e.target.value)}
              placeholder="SO-1060"
              className="w-full rounded-lg border border-slate-700 bg-[#0d1015] px-3 py-2 text-sm text-white placeholder:text-slate-600 focus:border-amber-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-400">Customer Name</label>
            <input
              type="text"
              value={newCustomer}
              onChange={(e) => setNewCustomer(e.target.value)}
              placeholder="Harbor Run Club"
              className="w-full rounded-lg border border-slate-700 bg-[#0d1015] px-3 py-2 text-sm text-white placeholder:text-slate-600 focus:border-amber-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-400">Job Title</label>
            <input
              type="text"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Tees — Front + Back"
              className="w-full rounded-lg border border-slate-700 bg-[#0d1015] px-3 py-2 text-sm text-white placeholder:text-slate-600 focus:border-amber-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="mt-4">
          <span className="mb-2 block text-xs text-slate-400">
            Select artwork files to include (select multiple for the multi-file picker):
          </span>
          <div className="flex flex-wrap gap-2">
            {artworks.map((art) => {
              const checked = selectedArtworkIds.includes(art.id);
              return (
                <button
                  key={art.id}
                  type="button"
                  onClick={() =>
                    setSelectedArtworkIds((prev) =>
                      prev.includes(art.id) ? prev.filter((id) => id !== art.id) : [...prev, art.id]
                    )
                  }
                  className={`rounded-lg border px-3 py-1.5 text-xs transition-colors ${
                    checked
                      ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                      : 'border-slate-700 bg-[#0d1015] text-slate-400 hover:text-white'
                  }`}
                >
                  {art.name}
                </button>
              );
            })}
          </div>
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
          {formMsg ? (
            <p className="text-xs text-amber-300">{formMsg}</p>
          ) : (
            <span />
          )}
          <button
            type="submit"
            className="flex items-center gap-1.5 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-black hover:bg-amber-400"
          >
            <Plus className="h-4 w-4" />
            Save QR Mapping
          </button>
        </div>
      </form>
    </div>
  );
};
