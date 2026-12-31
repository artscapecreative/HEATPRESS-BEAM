import React, { useEffect, useMemo, useRef, useState } from 'react';
import { resolvePlaten } from '../shared/catalog.ts';
import type { GarmentType, PressArtworkPlacement, PressState } from '../types.ts';

interface PlatenCanvasProps {
  press: PressState;
  interactive?: boolean;
  projectorMode?: boolean;
  onPlacementChange?: (patch: Partial<PressArtworkPlacement>, commit?: boolean) => void;
  className?: string;
}

function getGarmentPath(type: GarmentType, w: number, h: number): string | null {
  const cx = w / 2;
  if (type === 'none') return null;
  if (type === 'tote') {
    const bw = Math.min(w * 0.86, 14);
    const bh = Math.min(h * 0.82, 16);
    const left = cx - bw / 2;
    const top = Math.max(1.2, (h - bh) / 2);
    return `M ${cx - 2.6} ${top} C ${cx - 2.6} ${top - 2.4}, ${cx + 2.6} ${top - 2.4}, ${cx + 2.6} ${top} M ${left} ${top} H ${left + bw} V ${top + bh} H ${left} Z`;
  }
  const neckW = type === 'hoodie' ? 3.2 : type === 'polo' ? 2.5 : 2.7;
  const neckDrop = type === 'polo' ? 1.3 : type === 'hoodie' ? 0.9 : 1.15;
  const shoulderW = Math.min(w * 0.94, 15.5);
  const shHalf = shoulderW / 2;
  const topY = 0.35;
  const shoulderDrop = type === 'hoodie' ? 1.8 : 1.45;
  const collarBase =
    type === 'polo'
      ? `M ${cx - neckW} ${topY} Q ${cx} ${topY + neckDrop * 1.4} ${cx + neckW} ${topY} M ${cx - 0.55} ${topY + neckDrop * 0.95} V ${topY + 4.2} H ${cx + 0.55} V ${topY + neckDrop * 0.95}`
      : type === 'hoodie'
        ? `M ${cx - neckW} ${topY} Q ${cx} ${topY + neckDrop * 1.5} ${cx + neckW} ${topY} M ${cx - neckW - 0.4} ${topY} Q ${cx} ${topY - 0.55} ${cx + neckW + 0.4} ${topY}`
        : `M ${cx - neckW} ${topY} Q ${cx} ${topY + neckDrop * 1.6} ${cx + neckW} ${topY}`;

  return `${collarBase} M ${cx - neckW} ${topY} L ${cx - shHalf} ${topY + shoulderDrop} V ${h - 0.35} M ${cx + neckW} ${topY} L ${cx + shHalf} ${topY + shoulderDrop} V ${h - 0.35}`;
}

export const PlatenCanvas: React.FC<PlatenCanvasProps> = ({
  press,
  interactive = false,
  projectorMode = false,
  onPlacementChange,
  className = '',
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [imgError, setImgError] = useState(false);
  const [dragState, setDragState] = useState<{
    mode: 'move' | 'resize';
    startX: number;
    startY: number;
    initXIn: number;
    initYIn: number;
    initWIn: number;
    initHIn: number;
    aspect: number;
    pxPerIn: number;
  } | null>(null);

  const platen = useMemo(
    () => resolvePlaten(press.platenId, press.customPlatenW, press.customPlatenH),
    [press.platenId, press.customPlatenW, press.customPlatenH]
  );

  const { placement, display } = press;
  const gridColor = display.gridColor;

  useEffect(() => {
    setImgError(false);
  }, [placement.artworkUrl]);

  // Render SVG coordinates directly in physical inches (viewBox = 0 0 W H)
  const majorLinesX = useMemo(() => {
    const arr: number[] = [];
    for (let x = 1; x < platen.widthIn; x++) arr.push(x);
    return arr;
  }, [platen.widthIn]);

  const majorLinesY = useMemo(() => {
    const arr: number[] = [];
    for (let y = 1; y < platen.heightIn; y++) arr.push(y);
    return arr;
  }, [platen.heightIn]);

  const halfLinesX = useMemo(() => {
    const arr: number[] = [];
    for (let x = 0.5; x < platen.widthIn; x += 1) arr.push(x);
    return arr;
  }, [platen.widthIn]);

  const halfLinesY = useMemo(() => {
    const arr: number[] = [];
    for (let y = 0.5; y < platen.heightIn; y += 1) arr.push(y);
    return arr;
  }, [platen.heightIn]);

  const garmentPath = useMemo(
    () => (display.showGarmentOutline ? getGarmentPath(display.garmentType, platen.widthIn, platen.heightIn) : null),
    [display.showGarmentOutline, display.garmentType, platen.widthIn, platen.heightIn]
  );

  const artLeftPct = ((platen.widthIn / 2 + placement.xIn - placement.widthIn / 2) / platen.widthIn) * 100;
  const artTopPct = (placement.yFromTopIn / platen.heightIn) * 100;
  const artWidthPct = (placement.widthIn / platen.widthIn) * 100;
  const artHeightPct = (placement.heightIn / platen.heightIn) * 100;

  const beginDrag = (e: React.PointerEvent, mode: 'move' | 'resize') => {
    if (!interactive || placement.locked || !containerRef.current || !onPlacementChange) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = containerRef.current.getBoundingClientRect();
    const pxPerIn = rect.width / platen.widthIn;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDragState({
      mode,
      startX: e.clientX,
      startY: e.clientY,
      initXIn: placement.xIn,
      initYIn: placement.yFromTopIn,
      initWIn: placement.widthIn,
      initHIn: placement.heightIn,
      aspect: placement.widthIn / Math.max(0.2, placement.heightIn),
      pxPerIn,
    });
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragState || !onPlacementChange) return;
    const dxIn = (e.clientX - dragState.startX) / dragState.pxPerIn;
    const dyIn = (e.clientY - dragState.startY) / dragState.pxPerIn;
    const snap = (v: number) => Math.round(v * 8) / 8; // 1/8" precision snap

    if (dragState.mode === 'move') {
      onPlacementChange(
        {
          xIn: Number(snap(dragState.initXIn + dxIn).toFixed(3)),
          yFromTopIn: Number(snap(dragState.initYIn + dyIn).toFixed(3)),
        },
        false
      );
    } else {
      const nextW = Math.max(1.25, Math.min(platen.widthIn + 2, dragState.initWIn + dxIn * 2));
      const nextH = nextW / dragState.aspect;
      onPlacementChange(
        {
          widthIn: Number(snap(nextW).toFixed(2)),
          heightIn: Number(nextH.toFixed(2)),
        },
        false
      );
    }
  };

  const endDrag = () => {
    if (!dragState || !onPlacementChange) return;
    setDragState(null);
    onPlacementChange(
      {
        xIn: placement.xIn,
        yFromTopIn: placement.yFromTopIn,
        widthIn: placement.widthIn,
        heightIn: placement.heightIn,
      },
      true
    );
  };

  // Pure black blackout state for projector safety/loading between garments
  if (display.blackout && projectorMode) {
    return <div className={`relative h-full w-full bg-black select-none ${className}`} />;
  }

  const filterCss =
    placement.blendMode === 'outline'
      ? `grayscale(1) contrast(3.2) brightness(${placement.brightness * 1.15})`
      : `brightness(${placement.brightness}) contrast(${placement.contrast})`;

  return (
    <div
      ref={containerRef}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      className={`relative select-none overflow-hidden ${
        projectorMode ? 'h-full w-full bg-black' : 'w-full bg-[#050608] shadow-[0_0_0_1px_rgba(255,255,255,0.08)]'
      } ${className}`}
      style={{
        ...(projectorMode ? {} : { aspectRatio: `${platen.widthIn} / ${platen.heightIn}` }),
        borderRadius: projectorMode ? 0 : '8px',
        touchAction: interactive ? 'none' : 'auto',
      }}
    >
      {/* Platen physical subtle grid background (never illuminates projector blackout) */}
      {!projectorMode && display.blackout && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/95 text-center px-6">
          <div>
            <p className="font-display text-2xl font-semibold tracking-wide text-amber-400">
              Projector Blackout Active
            </p>
            <p className="mt-1 text-xs text-slate-400">
              Output is pure #000000 black (zero light on platen)
            </p>
          </div>
        </div>
      )}

      {/* Precision SVG grid & ruler layer (1 unit = 1 physical inch) */}
      <svg
        viewBox={`0 0 ${platen.widthIn} ${platen.heightIn}`}
        className="pointer-events-none absolute inset-0 h-full w-full"
        style={{ opacity: display.blackout ? 0.15 : 1 }}
      >
        {/* 0.5" minor grid */}
        {display.showGrid && display.showHalfInchGrid && (
          <g stroke={gridColor} strokeOpacity={display.gridOpacity * 0.2} strokeWidth={0.025}>
            {halfLinesX.map((x) => (
              <line key={`hx-${x}`} x1={x} y1={0} x2={x} y2={platen.heightIn} />
            ))}
            {halfLinesY.map((y) => (
              <line key={`hy-${y}`} x1={0} y1={y} x2={platen.widthIn} y2={y} />
            ))}
          </g>
        )}

        {/* 1" major grid */}
        {display.showGrid && (
          <g stroke={gridColor} strokeOpacity={display.gridOpacity * 0.42} strokeWidth={0.04}>
            {majorLinesX.map((x) => (
              <line key={`mx-${x}`} x1={x} y1={0} x2={x} y2={platen.heightIn} />
            ))}
            {majorLinesY.map((y) => (
              <line key={`my-${y}`} x1={0} y1={y} x2={platen.widthIn} y2={y} />
            ))}
          </g>
        )}

        {/* Garment collar & shoulder outline */}
        {garmentPath && (
          <path
            d={garmentPath}
            fill="none"
            stroke="#ffffff"
            strokeOpacity={projectorMode ? 0.55 : 0.34}
            strokeWidth={projectorMode ? 0.09 : 0.07}
            strokeDasharray="0.4 0.28"
          />
        )}

        {/* Center laser crosshairs */}
        {display.showCenterCrosshair && (
          <g stroke={gridColor} strokeOpacity={Math.min(1, display.gridOpacity + 0.22)}>
            <line
              x1={platen.widthIn / 2}
              y1={0}
              x2={platen.widthIn / 2}
              y2={platen.heightIn}
              strokeWidth={projectorMode ? 0.08 : 0.06}
              strokeDasharray="0.45 0.25"
            />
            <line
              x1={0}
              y1={platen.heightIn / 2}
              x2={platen.widthIn}
              y2={platen.heightIn / 2}
              strokeWidth={projectorMode ? 0.08 : 0.06}
              strokeDasharray="0.45 0.25"
            />
            <circle
              cx={platen.widthIn / 2}
              cy={platen.heightIn / 2}
              r={0.35}
              fill="none"
              strokeWidth={0.06}
            />
          </g>
        )}

        {/* Collar-drop ruler ticks down center spine */}
        {display.showCollarDropRuler && (
          <g>
            {[1, 2, 3, 4, 5, 6, 7, 8].map((inch) => {
              if (inch >= platen.heightIn) return null;
              const isMajorDrop = inch === 3 || inch === 4;
              return (
                <g key={`drop-${inch}`}>
                  <line
                    x1={platen.widthIn / 2 - (isMajorDrop ? 0.65 : 0.32)}
                    y1={inch}
                    x2={platen.widthIn / 2 + (isMajorDrop ? 0.65 : 0.32)}
                    y2={inch}
                    stroke={gridColor}
                    strokeOpacity={isMajorDrop ? 0.95 : 0.6}
                    strokeWidth={isMajorDrop ? 0.065 : 0.04}
                  />
                  <text
                    x={platen.widthIn / 2 + (isMajorDrop ? 0.85 : 0.5)}
                    y={inch + 0.14}
                    fill={gridColor}
                    fillOpacity={isMajorDrop ? 0.95 : 0.65}
                    fontSize={0.44}
                    fontFamily="IBM Plex Mono, monospace"
                    fontWeight={isMajorDrop ? 600 : 400}
                  >
                    {inch}"
                  </text>
                </g>
              );
            })}
          </g>
        )}

        {/* Outer platen edge frame & corner registration L-brackets */}
        {display.showPlatenBorder && (
          <g>
            <rect
              x={0.06}
              y={0.06}
              width={platen.widthIn - 0.12}
              height={platen.heightIn - 0.12}
              rx={platen.cornerRadiusIn}
              fill="none"
              stroke={gridColor}
              strokeOpacity={projectorMode ? 0.95 : 0.8}
              strokeWidth={projectorMode ? 0.12 : 0.09}
            />
            {/* Corner L-brackets for quick physical press bed lining */}
            {[
              `M 0.25 1.35 V 0.25 H 1.35`,
              `M ${platen.widthIn - 1.35} 0.25 H ${platen.widthIn - 0.25} V 1.35`,
              `M 0.25 ${platen.heightIn - 1.35} V ${platen.heightIn - 0.25} H 1.35`,
              `M ${platen.widthIn - 1.35} ${platen.heightIn - 0.25} H ${platen.widthIn - 0.25} V ${platen.heightIn - 1.35}`,
            ].map((d, i) => (
              <path
                key={i}
                d={d}
                fill="none"
                stroke="#ffffff"
                strokeOpacity={0.9}
                strokeWidth={0.12}
              />
            ))}
          </g>
        )}

        {/* Top edge dimension label */}
        {display.showDimensionsLabel && (
          <text
            x={platen.widthIn / 2}
            y={0.62}
            textAnchor="middle"
            fill="#ffffff"
            fillOpacity={0.78}
            fontSize={0.44}
            fontFamily="IBM Plex Mono, monospace"
          >
            {platen.widthIn}" × {platen.heightIn}" PLATEN · {press.pressId === 'A' ? 'PRESS A' : 'PRESS B'}
          </text>
        )}
      </svg>

      {/* Projected artwork layer */}
      {placement.artworkUrl && !display.blackout && (
        <div
          onPointerDown={(e) => beginDrag(e, 'move')}
          className={`absolute ${interactive && !placement.locked ? 'cursor-move' : 'pointer-events-none'} ${
            dragState?.mode === 'move' ? 'ring-1 ring-amber-400' : ''
          }`}
          style={{
            left: `${artLeftPct}%`,
            top: `${artTopPct}%`,
            width: `${artWidthPct}%`,
            height: `${artHeightPct}%`,
            transform: `rotate(${placement.rotationDeg}deg) scale(${placement.flipH ? -1 : 1}, ${placement.flipV ? -1 : 1})`,
            transformOrigin: 'center center',
            opacity: placement.opacity,
            mixBlendMode: placement.blendMode === 'normal' ? 'normal' : 'screen',
          }}
        >
          {!imgError ? (
            <img
              src={placement.artworkUrl}
              alt={placement.artworkName}
              referrerPolicy="no-referrer"
              draggable={false}
              onError={() => setImgError(true)}
              className="h-full w-full object-contain pointer-events-none"
              style={{ filter: filterCss }}
            />
          ) : (
            <div className="flex h-full w-full flex-col items-center justify-center border border-dashed border-amber-400/70 bg-black/70 p-2 text-center">
              <span className="font-mono text-xs text-amber-300">{placement.artworkName}</span>
              <span className="text-[10px] text-slate-400">Preview unavailable</span>
            </div>
          )}

          {/* Crisp bounding guide box on interactive controller canvas */}
          {interactive && (
            <div
              className={`pointer-events-none absolute inset-0 border border-dashed ${
                placement.locked ? 'border-slate-500/60' : 'border-amber-400/80'
              }`}
            >
              {/* Small crosshair dot in center of artwork */}
              <div className="absolute left-1/2 top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full border border-amber-400 bg-black/40" />
            </div>
          )}

          {/* Bottom-right resize handle (controller only) */}
          {interactive && !placement.locked && (
            <button
              type="button"
              aria-label="Resize artwork proportionally"
              onPointerDown={(e) => beginDrag(e, 'resize')}
              className="absolute -bottom-2 -right-2 flex h-5 w-5 cursor-nwse-resize items-center justify-center rounded-sm border border-black bg-amber-400 text-[9px] font-bold text-black shadow-md"
              style={{
                transform: `scale(${placement.flipH ? -1 : 1}, ${placement.flipV ? -1 : 1})`,
              }}
            >
              ↘
            </button>
          )}
        </div>
      )}

      {/* Subtle live measurement readout along bottom of platen */}
      {display.showDimensionsLabel && placement.artworkUrl && !display.blackout && (
        <div
          className="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 whitespace-nowrap bg-black/75 px-2 py-0.5 font-mono text-[11px] tabular-nums text-white/90"
          style={{ borderRadius: '3px' }}
        >
          {placement.widthIn.toFixed(2)}" × {placement.heightIn.toFixed(2)}" · Drop {placement.yFromTopIn.toFixed(2)}" · X{' '}
          {placement.xIn >= 0 ? `+${placement.xIn.toFixed(2)}"` : `${placement.xIn.toFixed(2)}"`}
          {placement.rotationDeg !== 0 ? ` · ${placement.rotationDeg}°` : ''}
        </div>
      )}

      {/* Corner registration indicator */}
      {interactive && !placement.artworkUrl && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-6 text-center">
          <div>
            <p className="text-sm font-medium text-slate-300">No artwork loaded</p>
            <p className="mt-1 text-xs text-slate-500">Upload a transfer, pick from library, or scan a YoPrint QR code</p>
          </div>
        </div>
      )}
    </div>
  );
};
