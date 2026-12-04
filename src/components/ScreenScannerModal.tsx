import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { Color } from 'chess.js';
import { Check, Crosshair, Move, Square, X } from 'lucide-react';
import type { CropBox } from '../scanner/boardVision';

interface ScreenScannerModalProps {
  stream: MediaStream | null;
  crop: CropBox;
  orientation: Color;
  errorMessage: string | null;
  onChangeCrop: (next: CropBox) => void;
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

const PRESETS: { id: string; label: string; crop: CropBox }[] = [
  {
    id: 'top-half',
    label: 'Top-Half Split',
    crop: { x: 0.04, y: 0.06, w: 0.92, h: 0.42 },
  },
  {
    id: 'upper-center',
    label: 'Upper Board',
    crop: { x: 0.14, y: 0.08, w: 0.72, h: 0.44 },
  },
  {
    id: 'center-square',
    label: 'Center Board',
    crop: { x: 0.24, y: 0.12, w: 0.52, h: 0.76 },
  },
];

function clampCrop(c: CropBox): CropBox {
  const minSize = 0.12;
  const w = Math.max(minSize, Math.min(1, c.w));
  const h = Math.max(minSize, Math.min(1, c.h));
  const x = Math.max(0, Math.min(1 - w, c.x));
  const y = Math.max(0, Math.min(1 - h, c.y));
  return { x, y, w, h };
}

export const ScreenScannerModal: React.FC<ScreenScannerModalProps> = ({
  stream,
  crop,
  orientation,
  errorMessage,
  onChangeCrop,
  onLockAndStart,
  onCancel,
  onRetryCapture,
}) => {
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<PointerDrag | null>(null);
  const [videoRatio, setVideoRatio] = useState<number>(16 / 9);
  const [isVideoReady, setIsVideoReady] = useState<boolean>(false);

  // Bind live MediaStream to preview video
  useEffect(() => {
    const vid = previewVideoRef.current;
    if (!vid || !stream) return;

    vid.srcObject = stream;
    const handleMeta = () => {
      if (vid.videoWidth && vid.videoHeight) {
        setVideoRatio(vid.videoWidth / vid.videoHeight);
        setIsVideoReady(true);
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
  }, [stream]);

  // Apply square-aware preset matching the actual captured video aspect ratio
  const applyPreset = useCallback(
    (presetId: string) => {
      if (presetId === 'top-half') {
        // Fit a clean square chessboard inside the top half of the captured screen
        if (videoRatio < 1) {
          // Portrait mobile screen (e.g. 9:20 Android Split-Screen)
          const w = 0.94;
          const h = Math.min(0.46, w * videoRatio);
          onChangeCrop(clampCrop({ x: (1 - w) / 2, y: 0.05, w, h }));
        } else {
          // Landscape desktop/tablet screen
          const h = 0.48;
          const w = Math.min(0.9, h / videoRatio);
          onChangeCrop(clampCrop({ x: (1 - w) / 2, y: 0.04, w, h }));
        }
      } else if (presetId === 'upper-center') {
        if (videoRatio < 1) {
          const w = 0.88;
          const h = Math.min(0.42, w * videoRatio);
          onChangeCrop(clampCrop({ x: (1 - w) / 2, y: 0.1, w, h }));
        } else {
          const h = 0.62;
          const w = Math.min(0.85, h / videoRatio);
          onChangeCrop(clampCrop({ x: (1 - w) / 2, y: 0.06, w, h }));
        }
      } else {
        // Center square
        if (videoRatio < 1) {
          const w = 0.86;
          const h = Math.min(0.8, w * videoRatio);
          onChangeCrop(clampCrop({ x: (1 - w) / 2, y: (1 - h) / 2, w, h }));
        } else {
          const h = 0.78;
          const w = Math.min(0.85, h / videoRatio);
          onChangeCrop(clampCrop({ x: (1 - w) / 2, y: (1 - h) / 2, w, h }));
        }
      }
    },
    [videoRatio, onChangeCrop]
  );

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
    const min = 0.12;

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

  const topLeftLabel = orientation === 'w' ? 'a8' : 'h1';
  const bottomRightLabel = orientation === 'w' ? 'h1' : 'a8';

  return (
    <div
      className="fixed inset-0 z-50 bg-[#0B0F19]/90 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Screen Board Calibration"
    >
      <div className="w-full max-w-2xl max-h-[96dvh] bg-[#111827] border border-slate-700/80 rounded-2xl shadow-2xl flex flex-col overflow-hidden">
        {/* Compact Modal Header */}
        <div className="shrink-0 px-3.5 py-2.5 border-b border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Crosshair className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden="true" />
            <h2 className="text-xs sm:text-sm font-semibold text-slate-100 truncate">
              Align 8×8 Grid Over Live Chessboard
            </h2>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="min-w-[34px] min-h-[34px] rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition-colors shrink-0"
            aria-label="Close scanner calibration"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Error State (if permission denied or unsupported browser) */}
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
                Try Screen Capture Again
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
            {/* Quick Split-Screen Preset Buttons */}
            <div className="shrink-0 px-3.5 py-2 border-b border-slate-800/70 flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 flex-wrap">
                {PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => applyPreset(preset.id)}
                    className="flex items-center gap-1 px-2.5 py-1.5 min-h-[32px] rounded-lg bg-[#0B0F19] hover:bg-slate-800 border border-slate-700/80 text-[11px] font-medium text-slate-200 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Square className="w-3 h-3 text-emerald-400" aria-hidden="true" />
                    <span>{preset.label}</span>
                  </button>
                ))}
              </div>
              <span className="text-[11px] text-slate-400 hidden sm:inline">
                Drag box to move · Drag corners to resize
              </span>
            </div>

            {/* Live Screen Preview + Interactive 8x8 Calibration Overlay */}
            <div className="flex-1 min-h-0 p-2.5 sm:p-3.5 flex items-center justify-center bg-[#080B13] overflow-hidden">
              <div
                ref={frameRef}
                className="relative max-w-full max-h-full overflow-hidden rounded-lg border border-slate-800 bg-black select-none"
                style={{
                  aspectRatio: `${videoRatio}`,
                  height: 'min(48dvh, 420px)',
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
                    Waiting for screen video stream…
                  </div>
                )}

                {/* Dimmed outside mask */}
                {isVideoReady && (
                  <div
                    className="absolute border-2 border-emerald-400 shadow-[0_0_0_9999px_rgba(6,10,18,0.62)] cursor-move"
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
                    {/* Crisp 8x8 Alignment Grid */}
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
                            strokeWidth="0.5"
                          />
                          <line
                            x1={0}
                            y1={pos}
                            x2={80}
                            y2={pos}
                            stroke="#34D399"
                            strokeOpacity="0.65"
                            strokeWidth="0.5"
                          />
                        </React.Fragment>
                      ))}
                    </svg>

                    {/* Corner Orientation Markers (a8 / h1) */}
                    <span className="absolute top-0.5 left-1 font-mono text-[9px] font-bold text-emerald-300 bg-[#0B0F19]/80 px-1 rounded pointer-events-none">
                      {topLeftLabel}
                    </span>
                    <span className="absolute bottom-0.5 right-1 font-mono text-[9px] font-bold text-emerald-300 bg-[#0B0F19]/80 px-1 rounded pointer-events-none">
                      {bottomRightLabel}
                    </span>

                    {/* Center Drag Affordance */}
                    <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                      <div className="w-7 h-7 rounded-full bg-[#0B0F19]/65 border border-emerald-400/70 flex items-center justify-center">
                        <Move className="w-3.5 h-3.5 text-emerald-300" />
                      </div>
                    </div>

                    {/* 4 Corner Touch Resize Handles */}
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

            {/* Footer Controls */}
            <div className="shrink-0 px-3.5 py-2.5 border-t border-slate-800 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={onCancel}
                className="px-3.5 py-2 min-h-[40px] rounded-xl bg-[#0B0F19] border border-slate-700/80 text-xs font-medium text-slate-300 hover:text-slate-100 transition-colors whitespace-nowrap shrink-0"
              >
                Stop Scan
              </button>
              <button
                type="button"
                onClick={onLockAndStart}
                disabled={!isVideoReady}
                className="flex items-center gap-1.5 px-4 py-2 min-h-[40px] rounded-xl bg-emerald-500 hover:bg-emerald-400 active:scale-[0.98] disabled:opacity-40 text-[#0B0F19] text-xs sm:text-sm font-semibold transition-all whitespace-nowrap shrink-0"
              >
                <Check className="w-4 h-4" aria-hidden="true" />
                <span>Lock &amp; Start Auto-Sync</span>
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
