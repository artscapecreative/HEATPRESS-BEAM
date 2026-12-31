import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  EyeOff,
  FlipHorizontal2,
  FlipVertical2,
  Lock,
  MonitorPlay,
  RotateCw,
  ScanLine,
  Unlock,
  Upload,
} from 'lucide-react';
import {
  INITIAL_ARTWORKS,
  INITIAL_JOB_MAPPINGS,
  PLACEMENT_PRESETS,
  PLATEN_TEMPLATES,
  createInitialCalibration,
  createInitialPressState,
  resolvePlaten,
} from './shared/catalog.ts';
import type {
  ArtworkItem,
  BlendMode,
  ControlTarget,
  GarmentType,
  GridColor,
  JobFileEntry,
  JobMapping,
  PresenceSnapshot,
  PressArtworkPlacement,
  PressId,
  PressState,
  ProjectorCalibration,
  StudioState,
  YoPrintDecodeResult,
  YoPrintMcpProbeResult,
  YoPrintStatus,
} from './types.ts';
import { ArtworkLibraryView } from './components/ArtworkLibraryView.tsx';
import { MultiFilePickerModal } from './components/MultiFilePickerModal.tsx';
import { PiSetupView } from './components/PiSetupView.tsx';
import { PlatenCanvas } from './components/PlatenCanvas.tsx';
import { ProjectorView } from './components/ProjectorView.tsx';
import { QrYoPrintView } from './components/QrYoPrintView.tsx';
import { playScanBeep } from './utils/sound.ts';

type NavTab = 'console' | 'artwork' | 'qr' | 'pi';

const GRID_COLORS: Array<{ value: GridColor; label: string }> = [
  { value: '#f59e0b', label: 'Amber' },
  { value: '#22d3ee', label: 'Cyan' },
  { value: '#ffffff', label: 'White' },
  { value: '#4ade80', label: 'Green' },
  { value: '#f43f5e', label: 'Red' },
];

export default function App() {
  // Determine if this window is booted directly into a headless Raspberry Pi projector view
  const initialQuery = useMemo(() => {
    if (typeof window === 'undefined') return { mode: 'controller' as const, press: 'A' as PressId };
    const params = new URLSearchParams(window.location.search);
    const mode = params.get('mode') === 'projector' ? 'projector' : 'controller';
    const pressParam = (params.get('press') || 'A').toUpperCase();
    const press: PressId = pressParam === 'B' ? 'B' : 'A';
    return { mode, press };
  }, []);

  const [projectorOverlayPress, setProjectorOverlayPress] = useState<PressId | null>(
    initialQuery.mode === 'projector' ? initialQuery.press : null
  );
  const [activeTab, setActiveTab] = useState<NavTab>('console');
  const [controlTarget, setControlTarget] = useState<ControlTarget>('A');
  const [nudgeStep, setNudgeStep] = useState<number>(0.25);

  const [presses, setPresses] = useState<Record<PressId, PressState>>({
    A: createInitialPressState('A'),
    B: createInitialPressState('B'),
  });
  const [calibrations, setCalibrations] = useState<Record<PressId, ProjectorCalibration>>({
    A: createInitialCalibration('A'),
    B: createInitialCalibration('B'),
  });
  const [artworks, setArtworks] = useState<ArtworkItem[]>(INITIAL_ARTWORKS);
  const [mappings, setMappings] = useState<JobMapping[]>(INITIAL_JOB_MAPPINGS);
  const [presence, setPresence] = useState<PresenceSnapshot>({
    controllers: 1,
    pressA: 0,
    pressB: 0,
    total: 1,
  });
  const [connected, setConnected] = useState(false);
  const [yoPrintStatus, setYoPrintStatus] = useState<YoPrintStatus | null>(null);

  const [scannerEnabled, setScannerEnabled] = useState(true);
  const [lastScanCode, setLastScanCode] = useState<string | null>(null);
  const [quickScanValue, setQuickScanValue] = useState('');
  const [pickerJob, setPickerJob] = useState<JobMapping | null>(null);
  const [toast, setToast] = useState<{ text: string; kind: 'info' | 'error' } | null>(null);

  const quickUploadRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const notify = useCallback((text: string, kind: 'info' | 'error' = 'info') => {
    setToast({ text, kind });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 3200);
  }, []);

  // Load initial YoPrint status (never exposes keys)
  useEffect(() => {
    fetch('/api/yoprint/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: YoPrintStatus | null) => {
        if (data) setYoPrintStatus(data);
      })
      .catch(() => undefined);
  }, []);

  // Real-time Server-Sent Events subscription with automatic reconnect
  useEffect(() => {
    const role = projectorOverlayPress
      ? projectorOverlayPress === 'B'
        ? 'pressB'
        : 'pressA'
      : 'controller';

    let es: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;

    const connect = () => {
      if (cancelled) return;
      es = new EventSource(`/api/events?role=${role}`);

      es.addEventListener('sync', (evt) => {
        const snap = JSON.parse((evt as MessageEvent).data) as StudioState;
        setConnected(true);
        setPresses(snap.presses);
        setCalibrations(snap.calibrations);
        setArtworks(snap.artworks);
        setMappings(snap.mappings);
        setPresence(snap.presence);
      });

      es.addEventListener('press:updated', (evt) => {
        const next = JSON.parse((evt as MessageEvent).data) as PressState;
        setPresses((prev) => ({ ...prev, [next.pressId]: next }));
      });

      es.addEventListener('calibration:updated', (evt) => {
        const next = JSON.parse((evt as MessageEvent).data) as ProjectorCalibration;
        setCalibrations((prev) => ({ ...prev, [next.pressId]: next }));
      });

      es.addEventListener('artwork:created', (evt) => {
        const item = JSON.parse((evt as MessageEvent).data) as ArtworkItem;
        setArtworks((prev) => (prev.some((a) => a.id === item.id) ? prev : [item, ...prev]));
      });

      es.addEventListener('artwork:deleted', (evt) => {
        const { id } = JSON.parse((evt as MessageEvent).data) as { id: string };
        setArtworks((prev) => prev.filter((a) => a.id !== id));
      });

      es.addEventListener('mapping:updated', (evt) => {
        const next = JSON.parse((evt as MessageEvent).data) as JobMapping[];
        setMappings(next);
      });

      es.addEventListener('presence:updated', (evt) => {
        const next = JSON.parse((evt as MessageEvent).data) as PresenceSnapshot;
        setPresence(next);
      });

      es.onerror = () => {
        setConnected(false);
        es?.close();
        if (!cancelled) {
          reconnectTimer = setTimeout(connect, 2000);
        }
      };
    };

    connect();
    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      es?.close();
    };
  }, [projectorOverlayPress]);

  // Helper to commit a press state patch optimistically + persist/broadcast via server
  const updatePress = useCallback(
    async (target: ControlTarget, patch: Record<string, unknown>, persist = true) => {
      const targets: PressId[] = target === 'BOTH' ? ['A', 'B'] : [target];
      setPresses((prev) => {
        const next = { ...prev };
        for (const id of targets) {
          const cur = prev[id];
          next[id] = {
            ...cur,
            ...(patch as Partial<PressState>),
            placement: patch.placement
              ? { ...cur.placement, ...(patch.placement as Partial<PressArtworkPlacement>) }
              : cur.placement,
            display: patch.display
              ? { ...cur.display, ...(patch.display as Partial<PressState['display']>) }
              : cur.display,
          };
        }
        return next;
      });

      if (!persist) return;
      try {
        await fetch(`/api/press/${target}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        });
      } catch {
        notify('Sync interrupted — retrying on reconnect', 'error');
      }
    },
    [notify]
  );

  const updateCalibration = useCallback(
    async (pressId: PressId, patch: Partial<ProjectorCalibration>) => {
      setCalibrations((prev) => ({
        ...prev,
        [pressId]: { ...prev[pressId], ...patch },
      }));
      try {
        await fetch(`/api/calibration/${pressId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        });
      } catch {
        // ignore transient errors during dragging
      }
    },
    []
  );

  const resetCalibration = useCallback(async (pressId: PressId) => {
    const resp = await fetch(`/api/calibration/${pressId}/reset`, { method: 'POST' });
    if (resp.ok) {
      const next = (await resp.json()) as ProjectorCalibration;
      setCalibrations((prev) => ({ ...prev, [pressId]: next }));
    }
  }, []);

  const activePressId: PressId = controlTarget === 'B' ? 'B' : 'A';
  const activePress = presses[activePressId];
  const activePlaten = resolvePlaten(
    activePress.platenId,
    activePress.customPlatenW,
    activePress.customPlatenH
  );

  const applyPreset = useCallback(
    (presetId: string, overrideWidth?: number, overrideAspect?: number) => {
      const preset = PLACEMENT_PRESETS.find((p) => p.id === presetId);
      if (!preset) return;
      const targets: PressId[] = controlTarget === 'BOTH' ? ['A', 'B'] : [controlTarget];
      for (const id of targets) {
        const pState = presses[id];
        const platen = resolvePlaten(pState.platenId, pState.customPlatenW, pState.customPlatenH);
        const curAspect =
          overrideAspect ??
          pState.placement.widthIn / Math.max(0.2, pState.placement.heightIn);
        const prelim = preset.getOffset(platen, (overrideWidth ?? preset.defaultWidthIn) / curAspect);
        const nextW = overrideWidth ?? prelim.widthIn;
        const nextH = Number((nextW / curAspect).toFixed(2));
        const finalPos = preset.getOffset(platen, nextH);
        void updatePress(id, {
          placement: {
            widthIn: Number(nextW.toFixed(2)),
            heightIn: nextH,
            xIn: Number(finalPos.xIn.toFixed(2)),
            yFromTopIn: Number(finalPos.yIn.toFixed(2)),
            presetId: preset.id,
            rotationDeg: 0,
          },
        });
      }
      notify(`Applied ${preset.label} preset`);
    },
    [controlTarget, notify, presses, updatePress]
  );

  const loadJobFileToPress = useCallback(
    (file: JobFileEntry, target: ControlTarget, job?: JobMapping) => {
      const targets: PressId[] = target === 'BOTH' ? ['A', 'B'] : [target];
      const preset = PLACEMENT_PRESETS.find((p) => p.id === file.presetId) ?? PLACEMENT_PRESETS[0];
      for (const id of targets) {
        const pState = presses[id];
        const platen = resolvePlaten(pState.platenId, pState.customPlatenW, pState.customPlatenH);
        const nextW = file.widthIn;
        const nextH = Number((nextW / Math.max(0.15, file.aspectRatio)).toFixed(2));
        const pos = preset.getOffset(platen, nextH);
        void updatePress(id, {
          activeJobCode: job?.code ?? pState.activeJobCode,
          activeJobTitle: job?.customerName ?? pState.activeJobTitle,
          display: { blackout: false },
          placement: {
            artworkId: file.id,
            artworkName: file.name,
            artworkUrl: file.url,
            widthIn: Number(nextW.toFixed(2)),
            heightIn: nextH,
            xIn: Number(pos.xIn.toFixed(2)),
            yFromTopIn: Number(pos.yIn.toFixed(2)),
            rotationDeg: 0,
            flipH: false,
            flipV: false,
            presetId: preset.id,
          },
        });
      }
      setPickerJob(null);
      setActiveTab('console');
      playScanBeep('load');
      notify(`Projected ${file.name} on ${target === 'BOTH' ? 'both presses' : `Press ${target}`}`);
    },
    [notify, presses, updatePress]
  );

  const handleLoadArtworkToPress = useCallback(
    (art: ArtworkItem, target: ControlTarget) => {
      loadJobFileToPress(
        {
          id: art.id,
          name: art.name,
          type: 'production_file',
          url: art.url,
          aspectRatio: art.aspectRatio,
          presetId: art.defaultPresetId,
          widthIn: art.defaultWidthIn,
          notes: art.notes,
        },
        target
      );
    },
    [loadJobFileToPress]
  );

  const handleDecodeCode = useCallback(
    async (rawCode: string) => {
      const code = rawCode.trim();
      if (!code) return;
      setLastScanCode(code);
      try {
        const resp = await fetch('/api/yoprint/decode', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code }),
        });
        const data = (await resp.json()) as YoPrintDecodeResult;
        if (data.found && data.job) {
          playScanBeep('ok');
          if (data.job.files.length === 1) {
            loadJobFileToPress(data.job.files[0], controlTarget, data.job);
          } else {
            setPickerJob(data.job);
            notify(`Found ${data.job.files.length} files for ${data.job.orderNumber}`);
          }
        } else {
          playScanBeep('error');
          notify(data.message || `No artwork found for "${code}"`, 'error');
        }
      } catch {
        playScanBeep('error');
        notify('Could not reach server to decode QR code.', 'error');
      }
    },
    [controlTarget, loadJobFileToPress, notify]
  );

  // Global USB / Bluetooth HID keyboard-wedge barcode scanner listener
  useEffect(() => {
    if (!scannerEnabled || projectorOverlayPress) return;
    let buffer = '';
    let lastKeyTime = 0;

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInputFocused =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if (isInputFocused) return;

      const now = Date.now();
      if (now - lastKeyTime > 80) {
        buffer = '';
      }
      lastKeyTime = now;

      if (e.key === 'Enter') {
        if (buffer.trim().length >= 3) {
          e.preventDefault();
          const scanned = buffer.trim();
          buffer = '';
          void handleDecodeCode(scanned);
        }
        buffer = '';
      } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        buffer += e.key;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleDecodeCode, projectorOverlayPress, scannerEnabled]);

  const handleUploadArtwork = useCallback(
    async (payload: {
      name: string;
      dataUrl: string;
      aspectRatio: number;
      defaultWidthIn: number;
      defaultPresetId: string;
      category: ArtworkItem['category'];
      notes?: string;
    }) => {
      const resp = await fetch('/api/artworks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!resp.ok) {
        const errData = (await resp.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || 'Upload failed.');
      }
      const created = (await resp.json()) as ArtworkItem;
      setArtworks((prev) => (prev.some((a) => a.id === created.id) ? prev : [created, ...prev]));
      notify(`Saved ${created.name}`);
      handleLoadArtworkToPress(created, controlTarget);
    },
    [controlTarget, handleLoadArtworkToPress, notify]
  );

  const handleQuickUploadFile = async (file: File) => {
    if (!file.type.startsWith('image/')) {
      notify('Please pick a PNG, JPG, WebP, or SVG image.', 'error');
      return;
    }
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('Read failed'));
      reader.readAsDataURL(file);
    });
    const aspectRatio = await new Promise<number>((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 1);
      img.onerror = () => resolve(1);
      img.src = dataUrl;
    });
    try {
      await handleUploadArtwork({
        name: file.name,
        dataUrl,
        aspectRatio: Number(aspectRatio.toFixed(3)),
        defaultWidthIn: activePress.placement.widthIn || 10,
        defaultPresetId: activePress.placement.presetId || 'full_front',
        category: 'Custom',
      });
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Upload failed', 'error');
    }
  };

  const handleDeleteArtwork = async (id: string) => {
    const resp = await fetch(`/api/artworks/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (resp.ok) {
      setArtworks((prev) => prev.filter((a) => a.id !== id));
      notify('Removed artwork');
    }
  };

  const handleCreateMapping = async (payload: {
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
  }) => {
    const resp = await fetch('/api/mappings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (resp.ok) {
      const created = (await resp.json()) as JobMapping;
      setMappings((prev) => {
        const idx = prev.findIndex((m) => m.code.toLowerCase() === created.code.toLowerCase());
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = created;
          return copy;
        }
        return [created, ...prev];
      });
      notify(`Saved QR mapping ${created.code}`);
    }
  };

  const handleDeleteMapping = async (id: string) => {
    const resp = await fetch(`/api/mappings/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (resp.ok) {
      setMappings((prev) => prev.filter((m) => m.id !== id));
      notify('Removed mapping');
    }
  };

  const handleProbeMcp = async (): Promise<YoPrintMcpProbeResult> => {
    const resp = await fetch('/api/yoprint/mcp/probe', { method: 'POST' });
    return (await resp.json()) as YoPrintMcpProbeResult;
  };

  const nudge = (dx: number, dy: number) => {
    void updatePress(controlTarget, {
      placement: {
        xIn: Number((activePress.placement.xIn + dx).toFixed(3)),
        yFromTopIn: Number((activePress.placement.yFromTopIn + dy).toFixed(3)),
      },
    });
  };

  // Dedicated overhead projector output kiosk mode
  if (projectorOverlayPress) {
    return (
      <ProjectorView
        pressId={projectorOverlayPress}
        press={presses[projectorOverlayPress]}
        calibration={calibrations[projectorOverlayPress]}
        connected={connected}
        onCalibrationChange={updateCalibration}
        onResetCalibration={resetCalibration}
        onExitToController={() => {
          setProjectorOverlayPress(null);
          if (window.location.search.includes('mode=projector')) {
            window.history.replaceState({}, '', window.location.pathname);
          }
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#0d1015] text-[#e8ecf2]">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="no-print sticky top-0 z-30 flex items-center justify-between gap-8 border-b border-slate-800/90 bg-[#0d1015]/95 px-6 py-3.5 backdrop-blur">
        <button
          type="button"
          onClick={() => setActiveTab('console')}
          className="font-display text-2xl font-bold tracking-wide text-white whitespace-nowrap shrink-0"
        >
          PlatenBeam
        </button>

        <nav className="flex items-center gap-6 overflow-x-auto text-sm font-medium">
          {([
            { id: 'console', label: 'Console' },
            { id: 'artwork', label: 'Artwork' },
            { id: 'qr', label: 'QR & YoPrint' },
            { id: 'pi', label: 'Pi Setup' },
          ] as const).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`whitespace-nowrap shrink-0 pb-0.5 transition-colors ${
                activeTab === item.id
                  ? 'border-b-2 border-amber-500 text-white'
                  : 'border-b-2 border-transparent text-slate-400 hover:text-white'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <button
          type="button"
          onClick={() => setProjectorOverlayPress(activePressId)}
          className="flex items-center gap-2 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-black whitespace-nowrap shrink-0 transition-colors hover:bg-amber-400"
        >
          <MonitorPlay className="h-4 w-4" />
          Open Projector
        </button>
      </header>

      {/* Main content */}
      {activeTab === 'console' && (
        <main className="mx-auto max-w-[1440px] px-4 py-5 sm:px-6">
          {/* Workspace control toolbar */}
          <div className="mb-5 flex flex-wrap items-center justify-between gap-4 border-b border-slate-800/80 pb-4">
            <div className="flex flex-wrap items-center gap-3">
              {/* Dual-press selector */}
              <div className="flex items-center gap-1 rounded-lg bg-[#161b24] p-1">
                {([
                  { id: 'A', label: `Press A${presence.pressA > 0 ? ` (${presence.pressA})` : ''}` },
                  { id: 'B', label: `Press B${presence.pressB > 0 ? ` (${presence.pressB})` : ''}` },
                  { id: 'BOTH', label: 'Both Linked' },
                ] as const).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setControlTarget(opt.id)}
                    className={`rounded-md px-3.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                      controlTarget === opt.id
                        ? opt.id === 'B'
                          ? 'bg-cyan-400 text-black'
                          : 'bg-amber-500 text-black'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <span className="text-xs text-slate-400 whitespace-nowrap">
                {connected ? 'Live sync active' : 'Reconnecting'}
                <span className="mx-1.5 text-slate-600">·</span>
                {activePress.activeJobCode ? activePress.activeJobCode : 'No job linked'}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Quick press-side barcode scan box */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (quickScanValue.trim()) {
                    void handleDecodeCode(quickScanValue);
                    setQuickScanValue('');
                  }
                }}
                className="flex items-center overflow-hidden rounded-lg border border-slate-700 bg-[#141820]"
              >
                <ScanLine className="ml-2.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                <input
                  type="text"
                  value={quickScanValue}
                  onChange={(e) => setQuickScanValue(e.target.value)}
                  placeholder="Scan QR / SO-1042"
                  className="w-36 bg-transparent px-2 py-1.5 font-mono text-xs text-white placeholder:text-slate-500 focus:outline-none sm:w-44"
                />
                <button
                  type="submit"
                  className="border-l border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
                >
                  Go
                </button>
              </form>

              <input
                ref={quickUploadRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleQuickUploadFile(file);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => quickUploadRef.current?.click()}
                className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#141820] px-3 py-1.5 text-xs font-medium text-slate-200 whitespace-nowrap hover:border-amber-500 hover:text-white"
              >
                <Upload className="h-3.5 w-3.5" />
                Upload Art
              </button>

              <button
                type="button"
                onClick={() =>
                  void updatePress(controlTarget, {
                    display: { blackout: !activePress.display.blackout },
                  })
                }
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                  activePress.display.blackout
                    ? 'bg-rose-500 text-white'
                    : 'border border-slate-700 bg-[#141820] text-slate-200 hover:border-slate-500'
                }`}
              >
                <EyeOff className="h-3.5 w-3.5" />
                {activePress.display.blackout ? 'Lights Off' : 'Blackout'}
              </button>
            </div>
          </div>

          {/* Primary 2-column stage + inspector */}
          <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
            {/* Platen Stage */}
            <div className="space-y-4">
              {controlTarget === 'BOTH' ? (
                <div className="grid gap-5 md:grid-cols-2">
                  {(['A', 'B'] as const).map((id) => (
                    <div key={id} className="space-y-2.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-white">
                          Press {id} · {presses[id].label}
                        </span>
                        <button
                          type="button"
                          onClick={() => setProjectorOverlayPress(id)}
                          className="text-amber-400 hover:text-amber-300"
                        >
                          Launch Press {id}
                        </button>
                      </div>
                      <PlatenCanvas
                        press={presses[id]}
                        interactive
                        onPlacementChange={(patch, commit = false) =>
                          void updatePress('BOTH', { placement: patch }, commit)
                        }
                      />
                    </div>
                  ))}
                </div>
              ) : (
                <div className="flex flex-col items-center">
                  <div className="mb-2.5 flex w-full max-w-[600px] items-center justify-between text-xs text-slate-400">
                    <span>
                      {activePress.label} · {activePlaten.name}
                    </span>
                    <span className="font-mono tabular-nums text-slate-300">
                      Drag art to align · Corner handle scales
                    </span>
                  </div>
                  <div className="w-full max-w-[600px]">
                    <PlatenCanvas
                      press={activePress}
                      interactive
                      onPlacementChange={(patch, commit = false) =>
                        void updatePress(controlTarget, { placement: patch }, commit)
                      }
                    />
                  </div>
                </div>
              )}

              {/* Quick horizontal artwork strip below canvas for one-tap swapping */}
              <div className="border-t border-slate-800/80 pt-4">
                <div className="mb-2.5 flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-400">
                    Quick Load Artwork → {controlTarget === 'BOTH' ? 'Both Presses' : `Press ${controlTarget}`}
                  </span>
                  <button
                    type="button"
                    onClick={() => setActiveTab('qr')}
                    className="text-xs text-amber-400 hover:text-amber-300"
                  >
                    Scan YoPrint Job QR
                  </button>
                </div>
                <div className="flex gap-3 overflow-x-auto pb-1">
                  {artworks.slice(0, 8).map((art) => {
                    const isActive = activePress.placement.artworkId === art.id;
                    return (
                      <button
                        key={art.id}
                        type="button"
                        onClick={() => handleLoadArtworkToPress(art, controlTarget)}
                        className={`flex w-36 shrink-0 items-center gap-2.5 rounded-lg border p-2 text-left transition-colors ${
                          isActive
                            ? 'border-amber-500 bg-amber-500/10'
                            : 'border-slate-800 bg-[#141820] hover:border-slate-600'
                        }`}
                      >
                        <div className="h-10 w-10 shrink-0 overflow-hidden rounded bg-black p-1">
                          <img
                            src={art.url}
                            alt={art.name}
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-contain"
                          />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-[11px] font-medium text-white">{art.name}</p>
                          <p className="font-mono text-[10px] text-slate-400">{art.category}</p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Right Precision Control Inspector */}
            <aside className="space-y-5 rounded-xl border border-slate-800 bg-[#141820] p-5">
              {/* 1. Platen Size */}
              <section>
                <h2 className="text-xs font-semibold text-slate-300">Platen Template</h2>
                <div className="mt-2 grid grid-cols-4 gap-1.5">
                  {PLATEN_TEMPLATES.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => void updatePress(controlTarget, { platenId: tpl.id })}
                      className={`rounded-md px-2 py-1.5 font-mono text-[11px] whitespace-nowrap transition-colors ${
                        activePress.platenId === tpl.id
                          ? 'bg-amber-500 font-semibold text-black'
                          : 'bg-[#0d1015] text-slate-300 hover:bg-slate-800'
                      }`}
                    >
                      {tpl.shortLabel}
                    </button>
                  ))}
                </div>
                {activePress.platenId === 'custom' && (
                  <div className="mt-2.5 grid grid-cols-2 gap-2">
                    <label className="text-[11px] text-slate-400">
                      Width (in)
                      <input
                        type="number"
                        min={3}
                        max={36}
                        step={0.5}
                        value={activePress.customPlatenW}
                        onChange={(e) =>
                          void updatePress(controlTarget, { customPlatenW: Number(e.target.value) || 16 })
                        }
                        className="mt-1 w-full rounded border border-slate-700 bg-[#0d1015] px-2 py-1 font-mono text-xs tabular-nums text-white"
                      />
                    </label>
                    <label className="text-[11px] text-slate-400">
                      Height (in)
                      <input
                        type="number"
                        min={3}
                        max={36}
                        step={0.5}
                        value={activePress.customPlatenH}
                        onChange={(e) =>
                          void updatePress(controlTarget, { customPlatenH: Number(e.target.value) || 20 })
                        }
                        className="mt-1 w-full rounded border border-slate-700 bg-[#0d1015] px-2 py-1 font-mono text-xs tabular-nums text-white"
                      />
                    </label>
                  </div>
                )}
              </section>

              {/* 2. Placement Presets */}
              <section className="border-t border-slate-800 pt-4">
                <h2 className="text-xs font-semibold text-slate-300">Placement Presets</h2>
                <div className="mt-2 grid grid-cols-2 gap-1.5">
                  {PLACEMENT_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => applyPreset(preset.id)}
                      className={`rounded-md px-2.5 py-2 text-left text-xs font-medium whitespace-nowrap transition-colors ${
                        activePress.placement.presetId === preset.id
                          ? 'bg-slate-200 text-[#0d1015]'
                          : 'bg-[#0d1015] text-slate-300 hover:bg-slate-800 hover:text-white'
                      }`}
                    >
                      {preset.shortLabel}
                    </button>
                  ))}
                </div>
              </section>

              {/* 3. Exact Size, Nudge & Transform */}
              <section className="space-y-3 border-t border-slate-800 pt-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-semibold text-slate-300">Size & Position</h2>
                  <button
                    type="button"
                    onClick={() =>
                      void updatePress(controlTarget, {
                        placement: { locked: !activePress.placement.locked },
                      })
                    }
                    className="flex items-center gap-1 text-[11px] text-slate-400 hover:text-white"
                  >
                    {activePress.placement.locked ? <Lock className="h-3 w-3 text-amber-400" /> : <Unlock className="h-3 w-3" />}
                    {activePress.placement.locked ? 'Locked' : 'Unlocked'}
                  </button>
                </div>

                <div>
                  <div className="mb-1 flex justify-between text-[11px] text-slate-400">
                    <span>Print Width</span>
                    <span className="font-mono tabular-nums text-white">
                      {activePress.placement.widthIn.toFixed(2)}" × {activePress.placement.heightIn.toFixed(2)}"
                    </span>
                  </div>
                  <input
                    type="range"
                    min={1.5}
                    max={Math.max(14, activePlaten.widthIn)}
                    step={0.125}
                    value={activePress.placement.widthIn}
                    onChange={(e) => {
                      const nextW = Number(e.target.value);
                      const aspect =
                        activePress.placement.widthIn / Math.max(0.2, activePress.placement.heightIn);
                      void updatePress(controlTarget, {
                        placement: {
                          widthIn: Number(nextW.toFixed(2)),
                          heightIn: Number((nextW / aspect).toFixed(2)),
                        },
                      });
                    }}
                    className="studio-slider w-full"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <label className="text-[11px] text-slate-400">
                    Center Offset X (in)
                    <input
                      type="number"
                      step={0.125}
                      value={activePress.placement.xIn}
                      onChange={(e) =>
                        void updatePress(controlTarget, {
                          placement: { xIn: Number(e.target.value) || 0 },
                        })
                      }
                      className="mt-1 w-full rounded border border-slate-700 bg-[#0d1015] px-2 py-1 font-mono text-xs tabular-nums text-white"
                    />
                  </label>
                  <label className="text-[11px] text-slate-400">
                    Collar Drop Y (in)
                    <input
                      type="number"
                      step={0.125}
                      value={activePress.placement.yFromTopIn}
                      onChange={(e) =>
                        void updatePress(controlTarget, {
                          placement: { yFromTopIn: Number(e.target.value) || 0 },
                        })
                      }
                      className="mt-1 w-full rounded border border-slate-700 bg-[#0d1015] px-2 py-1 font-mono text-xs tabular-nums text-white"
                    />
                  </label>
                </div>

                {/* Fine nudge pad */}
                <div className="flex items-center justify-between gap-2 pt-1">
                  <div className="flex items-center gap-1">
                    {[0.125, 0.25, 0.5].map((step) => (
                      <button
                        key={step}
                        type="button"
                        onClick={() => setNudgeStep(step)}
                        className={`rounded px-2 py-1 font-mono text-[10px] ${
                          nudgeStep === step
                            ? 'bg-slate-700 text-white'
                            : 'bg-[#0d1015] text-slate-400'
                        }`}
                      >
                        {step}"
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label="Nudge left"
                      onClick={() => nudge(-nudgeStep, 0)}
                      className="rounded bg-[#0d1015] p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="Nudge up"
                      onClick={() => nudge(0, -nudgeStep)}
                      className="rounded bg-[#0d1015] p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="Nudge down"
                      onClick={() => nudge(0, nudgeStep)}
                      className="rounded bg-[#0d1015] p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="Nudge right"
                      onClick={() => nudge(nudgeStep, 0)}
                      className="rounded bg-[#0d1015] p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
                    >
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() =>
                      void updatePress(controlTarget, {
                        placement: {
                          rotationDeg: (activePress.placement.rotationDeg + 90) % 360,
                        },
                      })
                    }
                    className="flex flex-1 items-center justify-center gap-1 rounded bg-[#0d1015] px-2 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
                  >
                    <RotateCw className="h-3.5 w-3.5" />
                    Rotate 90°
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void updatePress(controlTarget, {
                        placement: { flipH: !activePress.placement.flipH },
                      })
                    }
                    className={`flex flex-1 items-center justify-center gap-1 rounded px-2 py-1.5 text-xs ${
                      activePress.placement.flipH
                        ? 'bg-amber-500 font-medium text-black'
                        : 'bg-[#0d1015] text-slate-200 hover:bg-slate-800'
                    }`}
                  >
                    <FlipHorizontal2 className="h-3.5 w-3.5" />
                    Mirror
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void updatePress(controlTarget, {
                        placement: { flipV: !activePress.placement.flipV },
                      })
                    }
                    className={`flex flex-1 items-center justify-center gap-1 rounded px-2 py-1.5 text-xs ${
                      activePress.placement.flipV
                        ? 'bg-amber-500 font-medium text-black'
                        : 'bg-[#0d1015] text-slate-200 hover:bg-slate-800'
                    }`}
                  >
                    <FlipVertical2 className="h-3.5 w-3.5" />
                    Flip V
                  </button>
                </div>
              </section>

              {/* 4. Projection Visibility */}
              <section className="space-y-3 border-t border-slate-800 pt-4">
                <h2 className="text-xs font-semibold text-slate-300">Projection Contrast</h2>
                <div className="grid grid-cols-3 gap-1">
                  {([
                    { id: 'screen', label: 'Black=Off' },
                    { id: 'normal', label: 'Normal' },
                    { id: 'outline', label: 'High Contrast' },
                  ] as Array<{ id: BlendMode; label: string }>).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() =>
                        void updatePress(controlTarget, { placement: { blendMode: m.id } })
                      }
                      className={`rounded px-2 py-1.5 text-[11px] font-medium whitespace-nowrap ${
                        activePress.placement.blendMode === m.id
                          ? 'bg-amber-500 text-black'
                          : 'bg-[#0d1015] text-slate-300 hover:bg-slate-800'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
                <div>
                  <div className="mb-1 flex justify-between text-[11px] text-slate-400">
                    <span>Artwork Brightness</span>
                    <span className="font-mono tabular-nums text-slate-200">
                      {Math.round(activePress.placement.brightness * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.5}
                    max={2.0}
                    step={0.05}
                    value={activePress.placement.brightness}
                    onChange={(e) =>
                      void updatePress(controlTarget, {
                        placement: { brightness: Number(e.target.value) },
                      })
                    }
                    className="studio-slider w-full"
                  />
                </div>
              </section>

              {/* 5. Grid & Guides */}
              <section className="space-y-3 border-t border-slate-800 pt-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-semibold text-slate-300">Grid & Guides</h2>
                  <div className="flex items-center gap-1.5">
                    {GRID_COLORS.map((c) => (
                      <button
                        key={c.value}
                        type="button"
                        aria-label={`Grid color ${c.label}`}
                        onClick={() =>
                          void updatePress(controlTarget, { display: { gridColor: c.value } })
                        }
                        className={`h-4 w-4 rounded-full border ${
                          activePress.display.gridColor === c.value
                            ? 'scale-110 border-white'
                            : 'border-slate-700'
                        }`}
                        style={{ backgroundColor: c.value }}
                      />
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-1.5 text-xs">
                  {([
                    { key: 'showGrid', label: '1" Inch Grid' },
                    { key: 'showHalfInchGrid', label: '0.5" Sub-grid' },
                    { key: 'showCenterCrosshair', label: 'Center Laser' },
                    { key: 'showCollarDropRuler', label: 'Collar Ruler' },
                    { key: 'showGarmentOutline', label: 'Shirt Outline' },
                    { key: 'showPlatenBorder', label: 'Platen Frame' },
                  ] as const).map((item) => {
                    const active = activePress.display[item.key];
                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() =>
                          void updatePress(controlTarget, {
                            display: { [item.key]: !active },
                          })
                        }
                        className={`rounded-md px-2.5 py-1.5 text-left text-[11px] font-medium transition-colors ${
                          active
                            ? 'bg-slate-700 text-white'
                            : 'bg-[#0d1015] text-slate-500 hover:text-slate-300'
                        }`}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>

                <label className="block text-[11px] text-slate-400">
                  Garment Template
                  <select
                    value={activePress.display.garmentType}
                    onChange={(e) =>
                      void updatePress(controlTarget, {
                        display: { garmentType: e.target.value as GarmentType },
                      })
                    }
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0d1015] px-2.5 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none"
                  >
                    <option value="tee">Crewneck Tee</option>
                    <option value="hoodie">Pullover Hoodie</option>
                    <option value="polo">Polo / Placket</option>
                    <option value="crewneck">Sweatshirt</option>
                    <option value="tote">Tote Bag</option>
                    <option value="none">No Garment Outline</option>
                  </select>
                </label>
              </section>

              {/* 6. Projector Quick Launch */}
              <section className="flex gap-2 border-t border-slate-800 pt-4">
                <button
                  type="button"
                  onClick={() => setProjectorOverlayPress('A')}
                  className="flex-1 rounded-lg bg-[#0d1015] px-3 py-2 text-xs font-medium text-amber-300 hover:bg-slate-800"
                >
                  Press A Screen
                </button>
                <button
                  type="button"
                  onClick={() => setProjectorOverlayPress('B')}
                  className="flex-1 rounded-lg bg-[#0d1015] px-3 py-2 text-xs font-medium text-cyan-300 hover:bg-slate-800"
                >
                  Press B Screen
                </button>
              </section>
            </aside>
          </div>
        </main>
      )}

      {activeTab === 'artwork' && (
        <ArtworkLibraryView
          artworks={artworks}
          onUploadArtwork={handleUploadArtwork}
          onDeleteArtwork={handleDeleteArtwork}
          onLoadToPress={handleLoadArtworkToPress}
        />
      )}

      {activeTab === 'qr' && (
        <QrYoPrintView
          mappings={mappings}
          artworks={artworks}
          yoPrintStatus={yoPrintStatus}
          scannerEnabled={scannerEnabled}
          lastScanCode={lastScanCode}
          onToggleScanner={setScannerEnabled}
          onDecodeCode={handleDecodeCode}
          onCreateMapping={handleCreateMapping}
          onDeleteMapping={handleDeleteMapping}
          onProbeMcp={handleProbeMcp}
        />
      )}

      {activeTab === 'pi' && (
        <PiSetupView onOpenProjector={(pressId) => setProjectorOverlayPress(pressId)} />
      )}

      {/* Multi-file YoPrint QR Picker Modal */}
      {pickerJob && (
        <MultiFilePickerModal
          job={pickerJob}
          defaultTarget={controlTarget}
          onSelectFile={loadJobFileToPress}
          onClose={() => setPickerJob(null)}
        />
      )}

      {/* Subtle transient feedback toast */}
      {toast && (
        <div
          className={`no-print fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-lg border px-4 py-2.5 text-xs font-medium shadow-xl ${
            toast.kind === 'error'
              ? 'border-rose-500/60 bg-rose-950/95 text-rose-100'
              : 'border-slate-700 bg-[#181d27]/95 text-white'
          }`}
        >
          {toast.text}
        </div>
      )}
    </div>
  );
}
