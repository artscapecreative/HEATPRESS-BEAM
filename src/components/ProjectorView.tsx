import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, Minimize2, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { resolvePlaten } from '../shared/catalog.ts';
import type { PressId, PressState, ProjectorCalibration } from '../types.ts';
import { buildKeystoneTransform } from '../utils/homography.ts';
import { PlatenCanvas } from './PlatenCanvas.tsx';

interface ProjectorViewProps {
  pressId: PressId;
  press: PressState;
  calibration: ProjectorCalibration;
  connected: boolean;
  onCalibrationChange: (pressId: PressId, patch: Partial<ProjectorCalibration>) => Promise<void>;
  onResetCalibration: (pressId: PressId) => Promise<void>;
  onExitToController: () => void;
}

type CornerKey = 'tl' | 'tr' | 'br' | 'bl';

export const ProjectorView: React.FC<ProjectorViewProps> = ({
  pressId,
  press,
  calibration,
  connected,
  onCalibrationChange,
  onResetCalibration,
  onExitToController,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [stageSize, setStageSize] = useState({ width: 1280, height: 720 });
  const [showOverlay, setShowOverlay] = useState(false);
  const [showCalibrationHud, setShowCalibrationHud] = useState(false);
  const [cursorHidden, setCursorHidden] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [activeCorner, setActiveCorner] = useState<CornerKey | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Track viewport / stage dimensions for exact platen fit & 4-corner keystone homography
  useEffect(() => {
    const el = stageRef.current;
    const update = () => {
      if (stageRef.current) {
        const rect = stageRef.current.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          setStageSize({ width: rect.width, height: rect.height });
        }
      }
    };
    update();
    const observer = typeof ResizeObserver !== 'undefined' && el ? new ResizeObserver(update) : null;
    if (observer && el) observer.observe(el);
    window.addEventListener('resize', update);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', update);
    };
  }, []);

  // Auto-hide cursor and minimal chrome on unattended overhead Pi kiosk
  useEffect(() => {
    const poke = () => {
      setCursorHidden(false);
      setShowOverlay(true);
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
      if (!showCalibrationHud) {
        hideTimerRef.current = setTimeout(() => {
          setCursorHidden(true);
          setShowOverlay(false);
        }, 2800);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'c') setShowCalibrationHud((v) => !v);
      if (e.key.toLowerCase() === 't') {
        void onCalibrationChange(pressId, { showTestPattern: !calibration.showTestPattern });
      }
      if (e.key.toLowerCase() === 'f') {
        if (!document.fullscreenElement) {
          void document.documentElement.requestFullscreen?.();
        } else {
          void document.exitFullscreen?.();
        }
      }
      if (e.key === 'Escape') {
        setShowCalibrationHud(false);
      }
    };
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));

    poke();
    window.addEventListener('mousemove', poke);
    window.addEventListener('touchstart', poke);
    window.addEventListener('keydown', onKey);
    document.addEventListener('fullscreenchange', onFsChange);
    return () => {
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
      window.removeEventListener('mousemove', poke);
      window.removeEventListener('touchstart', poke);
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('fullscreenchange', onFsChange);
    };
  }, [calibration.showTestPattern, onCalibrationChange, pressId, showCalibrationHud]);

  const platen = useMemo(
    () => resolvePlaten(press.platenId, press.customPlatenW, press.customPlatenH),
    [press.platenId, press.customPlatenW, press.customPlatenH]
  );

  // Compute exact fitted pixel dimensions so the platen canvas always preserves
  // exact inch aspect ratio (preventing SVG vs. artwork desync on wide 16:9 screens)
  const fittedSize = useMemo(() => {
    const pad = 16;
    const isQuarterTurn = calibration.mountRotation === 90 || calibration.mountRotation === 270;
    const availW = Math.max(100, (isQuarterTurn ? stageSize.height : stageSize.width) - pad * 2);
    const availH = Math.max(100, (isQuarterTurn ? stageSize.width : stageSize.height) - pad * 2);
    const aspect = platen.widthIn / platen.heightIn;
    const scale = Math.max(0.35, Math.min(1.25, calibration.scalePct / 100));

    let baseW = availW;
    let baseH = baseW / aspect;
    if (baseH > availH) {
      baseH = availH;
      baseW = baseH * aspect;
    }

    return {
      width: Math.round(baseW * scale),
      height: Math.round(baseH * scale),
    };
  }, [
    calibration.mountRotation,
    calibration.scalePct,
    platen.heightIn,
    platen.widthIn,
    stageSize.height,
    stageSize.width,
  ]);

  const keystoneTransform = useMemo(
    () => buildKeystoneTransform(calibration, stageSize.width, stageSize.height),
    [calibration, stageSize.height, stageSize.width]
  );

  const handleCornerPointerMove = (e: React.PointerEvent) => {
    if (!activeCorner || !stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * 100;
    const py = ((e.clientY - rect.top) / rect.height) * 100;
    const clampDelta = (v: number) => Math.max(-24, Math.min(24, Number(v.toFixed(2))));

    let dx = 0;
    let dy = 0;
    if (activeCorner === 'tl') {
      dx = clampDelta(px);
      dy = clampDelta(py);
    } else if (activeCorner === 'tr') {
      dx = clampDelta(px - 100);
      dy = clampDelta(py);
    } else if (activeCorner === 'br') {
      dx = clampDelta(px - 100);
      dy = clampDelta(py - 100);
    } else {
      dx = clampDelta(px);
      dy = clampDelta(py - 100);
    }

    void onCalibrationChange(pressId, {
      corners: {
        ...calibration.corners,
        [activeCorner]: { x: dx, y: dy },
      },
    });
  };

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      void document.documentElement.requestFullscreen?.();
    } else {
      void document.exitFullscreen?.();
    }
  };

  const cornerPos = (corner: CornerKey) => {
    const c = calibration.corners[corner];
    if (corner === 'tl') return { left: `${c.x}%`, top: `${c.y}%` };
    if (corner === 'tr') return { left: `${100 + c.x}%`, top: `${c.y}%` };
    if (corner === 'br') return { left: `${100 + c.x}%`, top: `${100 + c.y}%` };
    return { left: `${c.x}%`, top: `${100 + c.y}%` };
  };

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center overflow-hidden bg-black select-none ${
        cursorHidden && !showCalibrationHud ? 'cursor-none' : ''
      }`}
      onDoubleClick={() => setShowCalibrationHud((v) => !v)}
      onPointerMove={handleCornerPointerMove}
      onPointerUp={() => setActiveCorner(null)}
    >
      {/* Pure black full-viewport calibration plane */}
      <div ref={stageRef} className="relative flex h-full w-full items-center justify-center overflow-hidden bg-black">
        <div
          className="relative flex h-full w-full items-center justify-center"
          style={{
            transformOrigin: '0 0',
            transform: keystoneTransform,
          }}
        >
          <div
            className="relative shrink-0"
            style={{
              width: `${fittedSize.width}px`,
              height: `${fittedSize.height}px`,
              transform: `translate(${calibration.offsetXpx}px, ${calibration.offsetYpx}px) rotate(${calibration.mountRotation}deg) scale(${calibration.flipH ? -1 : 1}, ${calibration.flipV ? -1 : 1})`,
              transformOrigin: 'center center',
            }}
          >
            <PlatenCanvas
              press={press}
              projectorMode
              interactive={false}
            />

            {/* Calibration alignment test grid overlay scoped cleanly to platen bounds */}
            {calibration.showTestPattern && (
              <div className="pointer-events-none absolute inset-0 border-4 border-cyan-400">
                <div className="absolute inset-0 bg-[linear-gradient(to_right,rgba(34,211,238,0.22)_1px,transparent_1px),linear-gradient(to_bottom,rgba(34,211,238,0.22)_1px,transparent_1px)] bg-[size:48px_48px]" />
                <div className="absolute left-1/2 top-0 h-full w-px bg-cyan-300" />
                <div className="absolute left-0 top-1/2 h-px w-full bg-cyan-300" />
                <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap bg-black/90 px-3 py-1.5 text-center font-mono text-xs text-cyan-300">
                  CALIBRATION TEST · PRESS {pressId}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* 4-corner draggable keystone handles when calibrating */}
        {showCalibrationHud && (
          <div className="pointer-events-none absolute inset-4 z-30">
            {(['tl', 'tr', 'br', 'bl'] as CornerKey[]).map((key) => (
              <button
                key={key}
                type="button"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  setActiveCorner(key);
                }}
                style={cornerPos(key)}
                className="pointer-events-auto absolute flex h-9 w-9 -translate-x-1/2 -translate-y-1/2 cursor-grab items-center justify-center rounded-full border-2 border-white bg-amber-500 font-mono text-[10px] font-bold text-black shadow-lg active:cursor-grabbing"
                title={`Drag ${key.toUpperCase()} keystone corner`}
              >
                {key.toUpperCase()}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Subtle corner badge when enabled (very dim so it does not bleed onto dark fabric) */}
      {calibration.showStatusBadge && !press.display.blackout && (
        <div className="pointer-events-none fixed left-3 top-3 z-20 flex items-center gap-2 font-mono text-[10px] text-white/35">
          <span>PRESS {pressId}</span>
          <span>·</span>
          <span>{connected ? 'LIVE' : 'RECONNECTING'}</span>
          {press.activeJobCode && (
            <>
              <span>·</span>
              <span>{press.activeJobCode}</span>
            </>
          )}
        </div>
      )}

      {/* Revealable kiosk bar (only on mouse move / touch) */}
      {(showOverlay || showCalibrationHud) && (
        <div className="fixed right-4 top-4 z-40 flex items-center gap-2 rounded-lg border border-slate-700/80 bg-[#12161d]/95 p-1.5 backdrop-blur">
          <span className="px-2 font-mono text-xs text-slate-300">
            Press {pressId} Projector
          </span>
          <button
            type="button"
            onClick={() => setShowCalibrationHud((v) => !v)}
            className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
              showCalibrationHud
                ? 'bg-amber-500 text-black'
                : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Calibrate
          </button>
          <button
            type="button"
            onClick={toggleFullscreen}
            className="flex items-center gap-1.5 rounded-md bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-200 whitespace-nowrap hover:bg-slate-700"
          >
            {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            {isFullscreen ? 'Exit Full' : 'Fullscreen'}
          </button>
          <button
            type="button"
            onClick={onExitToController}
            className="flex items-center gap-1 rounded-md bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-200 whitespace-nowrap hover:bg-slate-700"
          >
            <X className="h-3.5 w-3.5" />
            Controller
          </button>
        </div>
      )}

      {/* Compact floating calibration panel */}
      {showCalibrationHud && (
        <div
          className="fixed bottom-4 left-1/2 z-40 w-[min(94vw,680px)] -translate-x-1/2 rounded-lg border border-slate-700 bg-[#12161d]/95 p-4 shadow-2xl backdrop-blur"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="mb-3 flex items-center justify-between gap-4">
            <div>
              <h2 className="text-sm font-semibold text-white">
                Press {pressId} Overhead Keystone & Mount Calibration
              </h2>
              <p className="text-xs text-slate-400">
                Drag the four amber corner handles to square the projection to your platen.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void onResetCalibration(pressId)}
              className="flex items-center gap-1 rounded-md border border-slate-700 px-2.5 py-1.5 text-xs text-slate-200 whitespace-nowrap hover:bg-slate-800"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset
            </button>
          </div>

          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">Mount Rotation</label>
              <div className="flex gap-1">
                {([0, 90, 180, 270] as const).map((deg) => (
                  <button
                    key={deg}
                    type="button"
                    onClick={() => void onCalibrationChange(pressId, { mountRotation: deg })}
                    className={`flex-1 rounded px-1.5 py-1 font-mono text-[11px] ${
                      calibration.mountRotation === deg
                        ? 'bg-amber-500 font-semibold text-black'
                        : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    }`}
                  >
                    {deg}°
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="mb-1 flex justify-between text-[11px] text-slate-400">
                <span>Scale</span>
                <span className="font-mono tabular-nums text-slate-200">{calibration.scalePct}%</span>
              </label>
              <input
                type="range"
                min={40}
                max={125}
                value={calibration.scalePct}
                onChange={(e) => void onCalibrationChange(pressId, { scalePct: Number(e.target.value) })}
                className="studio-slider w-full"
              />
            </div>

            <div>
              <label className="mb-1 flex justify-between text-[11px] text-slate-400">
                <span>Offset X</span>
                <span className="font-mono tabular-nums text-slate-200">{calibration.offsetXpx}px</span>
              </label>
              <input
                type="range"
                min={-300}
                max={300}
                value={calibration.offsetXpx}
                onChange={(e) => void onCalibrationChange(pressId, { offsetXpx: Number(e.target.value) })}
                className="studio-slider w-full"
              />
            </div>

            <div>
              <label className="mb-1 flex justify-between text-[11px] text-slate-400">
                <span>Offset Y</span>
                <span className="font-mono tabular-nums text-slate-200">{calibration.offsetYpx}px</span>
              </label>
              <input
                type="range"
                min={-300}
                max={300}
                value={calibration.offsetYpx}
                onChange={(e) => void onCalibrationChange(pressId, { offsetYpx: Number(e.target.value) })}
                className="studio-slider w-full"
              />
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-800 pt-3">
            <button
              type="button"
              onClick={() => void onCalibrationChange(pressId, { flipH: !calibration.flipH })}
              className={`rounded-md px-2.5 py-1.5 text-xs ${
                calibration.flipH ? 'bg-amber-500 font-medium text-black' : 'bg-slate-800 text-slate-200'
              }`}
            >
              Flip Horizontal
            </button>
            <button
              type="button"
              onClick={() => void onCalibrationChange(pressId, { flipV: !calibration.flipV })}
              className={`rounded-md px-2.5 py-1.5 text-xs ${
                calibration.flipV ? 'bg-amber-500 font-medium text-black' : 'bg-slate-800 text-slate-200'
              }`}
            >
              Flip Vertical
            </button>
            <button
              type="button"
              onClick={() => void onCalibrationChange(pressId, { showTestPattern: !calibration.showTestPattern })}
              className={`rounded-md px-2.5 py-1.5 text-xs ${
                calibration.showTestPattern ? 'bg-cyan-400 font-medium text-black' : 'bg-slate-800 text-slate-200'
              }`}
            >
              Test Pattern (T)
            </button>
            <button
              type="button"
              onClick={() => void onCalibrationChange(pressId, { showStatusBadge: !calibration.showStatusBadge })}
              className={`rounded-md px-2.5 py-1.5 text-xs ${
                calibration.showStatusBadge ? 'bg-slate-700 text-white' : 'bg-slate-800 text-slate-400'
              }`}
            >
              Corner Label
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
