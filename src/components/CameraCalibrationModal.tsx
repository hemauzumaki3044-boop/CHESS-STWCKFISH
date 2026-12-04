import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { Color } from 'chess.js';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Camera,
  Check,
  Crosshair,
  Flashlight,
  Move,
  X,
} from 'lucide-react';
import type { CropBox } from '../scanner/boardVision';

interface CameraCalibrationModalProps {
  stream: MediaStream | null;
  crop: CropBox;
  orientation: Color;
  torchSupported: boolean;
  torchOn: boolean;
  errorMessage: string | null;
  onChangeCrop: (next: CropBox) => void;
  onToggleTorch: () => void;
  onLockAndStart: () => void;
  onCancel: () => void;
  onRetryCapture: () => void;
}

type DragMode = 'move' | 'nw' | 'ne' | 'sw' | 'se';

interface PointerDrag {
  mode: DragMode;
  startX: number;
  startY: number;
  startCrop: CropBox;
}

interface PinchState {
  startDist: number;
  startCrop: CropBox;
}

function clampCrop(c: CropBox): CropBox {
  const minSize = 0.16;
  const w = Math.max(minSize, Math.min(1, c.w));
  const h = Math.max(minSize, Math.min(1, c.h));
  const x = Math.max(0, Math.min(1 - w, c.x));
  const y = Math.max(0, Math.min(1 - h, c.y));
  return { x, y, w, h };
}

export const CameraCalibrationModal: React.FC<CameraCalibrationModalProps> = ({
  stream,
  crop,
  orientation,
  torchSupported,
  torchOn,
  errorMessage,
  onChangeCrop,
  onToggleTorch,
  onLockAndStart,
  onCancel,
  onRetryCapture,
}) => {
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<PointerDrag | null>(null);
  const pinchRef = useRef<PinchState | null>(null);

  const [videoRatio, setVideoRatio] = useState<number>(16 / 9);
  const [isVideoReady, setIsVideoReady] = useState<boolean>(false);
  const initializedSquareRef = useRef<boolean>(false);

  // Bind live rear-camera MediaStream to preview video
  useEffect(() => {
    const vid = previewVideoRef.current;
    if (!vid || !stream) return;

    vid.srcObject = stream;
    const handleMeta = () => {
      if (vid.videoWidth && vid.videoHeight) {
        const ratio = vid.videoWidth / vid.videoHeight;
        setVideoRatio(ratio);
        setIsVideoReady(true);

        // Auto-center a crisp square 8x8 overlay on initial camera boot
        if (!initializedSquareRef.current) {
          initializedSquareRef.current = true;
          const sizePct = 0.72;
          if (ratio >= 1) {
            const h = sizePct;
            const w = Math.min(0.92, h / ratio);
            onChangeCrop(clampCrop({ x: (1 - w) / 2, y: (1 - h) / 2, w, h }));
          } else {
            const w = Math.min(0.88, sizePct);
            const h = Math.min(0.92, w * ratio);
            onChangeCrop(clampCrop({ x: (1 - w) / 2, y: (1 - h) / 2, w, h }));
          }
        }
      }
    };

    vid.addEventListener('loadedmetadata', handleMeta);
    vid.play().catch(() => {});
    if (vid.readyState >= 1) {
      handleMeta();
    }

    return () => {
      vid.removeEventListener('loadedmetadata', handleMeta);
      vid.srcObject = null;
    };
  }, [stream, onChangeCrop]);

  // Compute current square scale factor [0.25..0.96] for the slider
  const maxSquareSide = videoRatio >= 1 ? crop.h : crop.w;
  const sliderValue = Math.round(Math.max(25, Math.min(96, maxSquareSide * 100)));

  const handleSizeSlider = useCallback(
    (pct: number) => {
      const frac = pct / 100;
      const cx = crop.x + crop.w / 2;
      const cy = crop.y + crop.h / 2;
      let w: number;
      let h: number;
      if (videoRatio >= 1) {
        h = frac;
        w = Math.min(0.98, h / videoRatio);
      } else {
        w = frac;
        h = Math.min(0.98, w * videoRatio);
      }
      onChangeCrop(clampCrop({ x: cx - w / 2, y: cy - h / 2, w, h }));
    },
    [crop, videoRatio, onChangeCrop]
  );

  const nudge = useCallback(
    (dx: number, dy: number) => {
      onChangeCrop(clampCrop({ ...crop, x: crop.x + dx, y: crop.y + dy }));
    },
    [crop, onChangeCrop]
  );

  const centerGrid = useCallback(() => {
    onChangeCrop(clampCrop({ ...crop, x: (1 - crop.w) / 2, y: (1 - crop.h) / 2 }));
  }, [crop, onChangeCrop]);

  // Pointer drag / corner resize handlers
  const startDrag = (mode: DragMode) => (e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = {
      mode,
      startX: e.clientX,
      startY: e.clientY,
      startCrop: { ...crop },
    };
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    const rect = frameRef.current?.getBoundingClientRect();
    if (!drag || !rect || rect.width === 0 || rect.height === 0) return;

    const dx = (e.clientX - drag.startX) / rect.width;
    const dy = (e.clientY - drag.startY) / rect.height;
    const s = drag.startCrop;
    const min = 0.16;

    let next: CropBox = { ...s };
    if (drag.mode === 'move') {
      next = { x: s.x + dx, y: s.y + dy, w: s.w, h: s.h };
    } else if (drag.mode === 'se') {
      next = { x: s.x, y: s.y, w: Math.max(min, s.w + dx), h: Math.max(min, s.h + dy) };
    } else if (drag.mode === 'sw') {
      const newX = Math.max(0, Math.min(s.x + s.w - min, s.x + dx));
      next = { x: newX, y: s.y, w: s.x + s.w - newX, h: Math.max(min, s.h + dy) };
    } else if (drag.mode === 'ne') {
      const newY = Math.max(0, Math.min(s.y + s.h - min, s.y + dy));
      next = { x: s.x, y: newY, w: Math.max(min, s.w + dx), h: s.y + s.h - newY };
    } else if (drag.mode === 'nw') {
      const newX = Math.max(0, Math.min(s.x + s.w - min, s.x + dx));
      const newY = Math.max(0, Math.min(s.y + s.h - min, s.y + dy));
      next = { x: newX, y: newY, w: s.x + s.w - newX, h: s.y + s.h - newY };
    }

    onChangeCrop(clampCrop(next));
  };

  const endDrag = (e: React.PointerEvent) => {
    if (dragRef.current) {
      try {
        if ((e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)) {
          (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }
      dragRef.current = null;
    }
  };

  // Two-finger pinch-to-resize on touch devices
  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      const t0 = e.touches[0];
      const t1 = e.touches[1];
      const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
      if (dist > 10) {
        dragRef.current = null;
        pinchRef.current = { startDist: dist, startCrop: { ...crop } };
      }
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && pinchRef.current) {
      const t0 = e.touches[0];
      const t1 = e.touches[1];
      const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
      const scale = dist / pinchRef.current.startDist;
      const s = pinchRef.current.startCrop;
      const cx = s.x + s.w / 2;
      const cy = s.y + s.h / 2;
      const nextW = Math.max(0.16, Math.min(0.98, s.w * scale));
      const nextH = Math.max(0.16, Math.min(0.98, s.h * scale));
      onChangeCrop(clampCrop({ x: cx - nextW / 2, y: cy - nextH / 2, w: nextW, h: nextH }));
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (e.touches.length < 2) {
      pinchRef.current = null;
    }
  };

  const topLeftLabel = orientation === 'w' ? 'a8' : 'h1';
  const bottomRightLabel = orientation === 'w' ? 'h1' : 'a8';

  return (
    <div
      className="fixed inset-0 z-50 bg-[#0B0F19]/92 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Rear Camera Chessboard Alignment"
    >
      <div className="w-full max-w-2xl max-h-[96dvh] bg-[#111827] border border-slate-700/80 rounded-2xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="shrink-0 px-3.5 py-2.5 border-b border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Camera className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden="true" />
            <h2 className="text-xs sm:text-sm font-semibold text-slate-100 truncate">
              Camera Auto-Scan — Align 8×8 Grid
            </h2>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onToggleTorch}
              disabled={!torchSupported}
              aria-pressed={torchOn}
              title={
                torchSupported
                  ? torchOn
                    ? 'Turn off camera torch'
                    : 'Turn on camera torch for low light'
                  : 'Torch not supported on this camera'
              }
              className={`flex items-center gap-1.5 px-2.5 py-1.5 min-h-[34px] rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-40 ${
                torchOn
                  ? 'bg-amber-400/20 border-amber-400/70 text-amber-300'
                  : 'bg-[#0B0F19] border-slate-700/80 text-slate-300 hover:text-slate-100'
              }`}
            >
              <Flashlight className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Torch</span>
            </button>
            <button
              type="button"
              onClick={onCancel}
              className="min-w-[34px] min-h-[34px] rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition-colors shrink-0"
              aria-label="Close camera calibration"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Error State */}
        {errorMessage ? (
          <div className="p-5 flex flex-col items-center text-center gap-3">
            <p className="text-xs sm:text-sm text-slate-200 max-w-md leading-relaxed">
              {errorMessage}
            </p>
            <div className="flex items-center gap-2.5 mt-1">
              <button
                type="button"
                onClick={onRetryCapture}
                className="px-4 py-2 min-h-[40px] rounded-xl bg-emerald-500 hover:bg-emerald-400 text-[#0B0F19] text-xs font-semibold transition-colors whitespace-nowrap"
              >
                Retry Rear Camera
              </button>
              <button
                type="button"
                onClick={onCancel}
                className="px-4 py-2 min-h-[40px] rounded-xl bg-[#0B0F19] border border-slate-700 text-slate-300 hover:text-slate-100 text-xs font-medium transition-colors whitespace-nowrap"
              >
                Back to Manual Board
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Live Camera Feed + Semi-Transparent 8x8 Grid Overlay (Pinch & Drag supported) */}
            <div
              className="flex-1 min-h-0 p-2 sm:p-3 flex items-center justify-center bg-[#060911] overflow-hidden"
              onTouchStart={handleTouchStart}
              onTouchMove={handleTouchMove}
              onTouchEnd={handleTouchEnd}
            >
              <div
                ref={frameRef}
                className="relative max-w-full max-h-full overflow-hidden rounded-xl border border-slate-800 bg-black select-none"
                style={{
                  aspectRatio: `${videoRatio}`,
                  height: 'min(44dvh, 380px)',
                  width: 'auto',
                  maxWidth: '100%',
                  touchAction: 'none',
                }}
              >
                <video
                  ref={previewVideoRef}
                  muted
                  playsInline
                  autoPlay
                  className="w-full h-full object-fill pointer-events-none block"
                />

                {!isVideoReady && (
                  <div className="absolute inset-0 flex items-center justify-center bg-[#0B0F19]/80 text-xs text-slate-300">
                    Starting rear camera…
                  </div>
                )}

                {isVideoReady && (
                  <div
                    className="absolute border-2 border-emerald-400 bg-emerald-500/[0.04] shadow-[0_0_0_9999px_rgba(6,10,18,0.58)] cursor-move"
                    style={{
                      left: `${crop.x * 100}%`,
                      top: `${crop.y * 100}%`,
                      width: `${crop.w * 100}%`,
                      height: `${crop.h * 100}%`,
                      touchAction: 'none',
                    }}
                    onPointerDown={startDrag('move')}
                    onPointerMove={handlePointerMove}
                    onPointerUp={endDrag}
                    onPointerCancel={endDrag}
                  >
                    {/* Crisp Semi-Transparent 8x8 Grid */}
                    <svg
                      viewBox="0 0 80 80"
                      preserveAspectRatio="none"
                      className="w-full h-full pointer-events-none"
                      aria-hidden="true"
                    >
                      {[10, 20, 30, 40, 50, 60, 70].map((pos) => (
                        <React.Fragment key={pos}>
                          <line
                            x1={pos}
                            y1={0}
                            x2={pos}
                            y2={80}
                            stroke="#34D399"
                            strokeOpacity="0.65"
                            strokeWidth="0.55"
                          />
                          <line
                            x1={0}
                            y1={pos}
                            x2={80}
                            y2={pos}
                            stroke="#34D399"
                            strokeOpacity="0.65"
                            strokeWidth="0.55"
                          />
                        </React.Fragment>
                      ))}
                    </svg>

                    {/* Orientation Corner Markers */}
                    <span className="absolute top-0.5 left-1 font-mono text-[9px] font-bold text-emerald-300 bg-[#0B0F19]/80 px-1 rounded pointer-events-none">
                      {topLeftLabel}
                    </span>
                    <span className="absolute bottom-0.5 right-1 font-mono text-[9px] font-bold text-emerald-300 bg-[#0B0F19]/80 px-1 rounded pointer-events-none">
                      {bottomRightLabel}
                    </span>

                    {/* Center Drag Handle */}
                    <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                      <div className="w-7 h-7 rounded-full bg-[#0B0F19]/60 border border-emerald-400/70 flex items-center justify-center">
                        <Move className="w-3.5 h-3.5 text-emerald-300" />
                      </div>
                    </div>

                    {/* 4 Corner Resize Handles */}
                    {(
                      [
                        { mode: 'nw', pos: '-top-3 -left-3 cursor-nwse-resize' },
                        { mode: 'ne', pos: '-top-3 -right-3 cursor-nesw-resize' },
                        { mode: 'sw', pos: '-bottom-3 -left-3 cursor-nesw-resize' },
                        { mode: 'se', pos: '-bottom-3 -right-3 cursor-nwse-resize' },
                      ] as const
                    ).map((handle) => (
                      <div
                        key={handle.mode}
                        onPointerDown={startDrag(handle.mode)}
                        onPointerMove={handlePointerMove}
                        onPointerUp={endDrag}
                        onPointerCancel={endDrag}
                        style={{ touchAction: 'none' }}
                        className={`absolute ${handle.pos} w-7 h-7 flex items-center justify-center z-20`}
                        aria-label={`Resize ${handle.mode} corner`}
                      >
                        <span className="w-3.5 h-3.5 rounded-sm bg-emerald-400 border-2 border-[#0B0F19] shadow-md" />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Compact Slider & Precision Nudge Controls */}
            <div className="shrink-0 px-3.5 py-2 border-t border-slate-800/80 bg-[#0E1422] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              {/* Grid Size Slider */}
              <label className="flex items-center gap-2.5 flex-1 min-w-0">
                <span className="text-[11px] font-medium text-slate-400 whitespace-nowrap">
                  Grid Size
                </span>
                <input
                  type="range"
                  min={25}
                  max={96}
                  value={sliderValue}
                  onChange={(e) => handleSizeSlider(Number(e.target.value))}
                  className="flex-1 accent-emerald-500 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
                  aria-label="Resize 8x8 alignment grid"
                />
                <span className="font-mono tabular-nums text-[11px] text-emerald-400 w-8 text-right shrink-0">
                  {sliderValue}%
                </span>
              </label>

              {/* Precision Nudge Controls */}
              <div className="flex items-center justify-center sm:justify-end gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => nudge(-0.015, 0)}
                  className="min-w-[34px] min-h-[34px] rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-800 flex items-center justify-center text-slate-300"
                  aria-label="Nudge grid left"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => nudge(0, -0.015)}
                  className="min-w-[34px] min-h-[34px] rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-800 flex items-center justify-center text-slate-300"
                  aria-label="Nudge grid up"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={centerGrid}
                  className="min-w-[34px] min-h-[34px] rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-800 flex items-center justify-center text-emerald-400"
                  title="Center 8x8 grid"
                  aria-label="Center 8x8 grid"
                >
                  <Crosshair className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => nudge(0, 0.015)}
                  className="min-w-[34px] min-h-[34px] rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-800 flex items-center justify-center text-slate-300"
                  aria-label="Nudge grid down"
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => nudge(0.015, 0)}
                  className="min-w-[34px] min-h-[34px] rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-800 flex items-center justify-center text-slate-300"
                  aria-label="Nudge grid right"
                >
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Footer Action Bar */}
            <div className="shrink-0 px-3.5 py-2.5 border-t border-slate-800 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={onCancel}
                className="px-3.5 py-2 min-h-[40px] rounded-xl bg-[#0B0F19] border border-slate-700/80 text-xs font-medium text-slate-300 hover:text-slate-100 transition-colors whitespace-nowrap shrink-0"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={onLockAndStart}
                disabled={!isVideoReady}
                className="flex items-center gap-1.5 px-4 py-2 min-h-[40px] rounded-xl bg-emerald-500 hover:bg-emerald-400 active:scale-[0.98] disabled:opacity-40 text-[#0B0F19] text-xs sm:text-sm font-semibold transition-all whitespace-nowrap shrink-0"
              >
                <Check className="w-4 h-4" aria-hidden="true" />
                <span>Lock Board &amp; Start</span>
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
