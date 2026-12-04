import React, { useEffect, useRef, useState } from 'react';
import { Crosshair, Flashlight, RefreshCw, Square as StopIcon } from 'lucide-react';
import type { CropBox } from '../scanner/boardVision';

interface CameraMiniDockProps {
  stream: MediaStream | null;
  crop: CropBox;
  lastSyncedSan: string | null;
  resyncFlash: boolean;
  torchSupported: boolean;
  torchOn: boolean;
  onResyncBoard: () => void;
  onAdjustGrid: () => void;
  onToggleTorch: () => void;
  onStopCamera: () => void;
}

/**
 * Compact 160px-height docked live rear-camera mini-preview sitting neatly above
 * the digital chessboard so both the physical/external board and Stockfish arrow remain visible.
 */
export const CameraMiniDock: React.FC<CameraMiniDockProps> = ({
  stream,
  crop,
  lastSyncedSan,
  resyncFlash,
  torchSupported,
  torchOn,
  onResyncBoard,
  onAdjustGrid,
  onToggleTorch,
  onStopCamera,
}) => {
  const miniVideoRef = useRef<HTMLVideoElement | null>(null);
  const [videoRatio, setVideoRatio] = useState<number>(16 / 9);

  useEffect(() => {
    const vid = miniVideoRef.current;
    if (!vid || !stream) return;
    vid.srcObject = stream;
    const handleMeta = () => {
      if (vid.videoWidth && vid.videoHeight) {
        setVideoRatio(vid.videoWidth / vid.videoHeight);
      }
    };
    vid.addEventListener('loadedmetadata', handleMeta);
    vid.play().catch(() => {});
    if (vid.readyState >= 1) handleMeta();

    return () => {
      vid.removeEventListener('loadedmetadata', handleMeta);
      vid.srcObject = null;
    };
  }, [stream]);

  return (
    <div
      className="shrink-0 h-[160px] w-full border-b border-slate-800/80 bg-[#0D1320] py-1.5 flex items-center justify-center gap-2.5 overflow-hidden"
      aria-label="Live camera scanner mini-preview"
    >
      {/* Live Video Preview Frame with Locked 8x8 Emerald Overlay */}
      <div
        className="relative h-full max-w-[62%] rounded-xl overflow-hidden border border-emerald-500/45 bg-black shrink-0"
        style={{ aspectRatio: `${videoRatio}` }}
      >
        <video
          ref={miniVideoRef}
          muted
          playsInline
          autoPlay
          className="w-full h-full object-fill block pointer-events-none"
        />

        {/* Locked 8x8 Grid Overlay matching exact canvas crop coordinates */}
        <div
          className="absolute border border-emerald-400/90 pointer-events-none"
          style={{
            left: `${crop.x * 100}%`,
            top: `${crop.y * 100}%`,
            width: `${crop.w * 100}%`,
            height: `${crop.h * 100}%`,
          }}
        >
          <svg
            viewBox="0 0 80 80"
            preserveAspectRatio="none"
            className="w-full h-full"
            aria-hidden="true"
          >
            {[10, 20, 30, 40, 50, 60, 70].map((pos) => (
              <React.Fragment key={pos}>
                <line x1={pos} y1={0} x2={pos} y2={80} stroke="#34D399" strokeOpacity="0.45" strokeWidth="0.6" />
                <line x1={0} y1={pos} x2={80} y2={pos} stroke="#34D399" strokeOpacity="0.45" strokeWidth="0.6" />
              </React.Fragment>
            ))}
          </svg>
        </div>

        {/* Live Telemetry Micro-Label */}
        <div className="absolute top-1 left-1.5 flex items-center gap-1.5 bg-[#0B0F19]/80 px-1.5 py-0.5 rounded text-[10px] font-medium text-emerald-300 pointer-events-none">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shrink-0" aria-hidden="true" />
          <span>{resyncFlash ? 'Re-Synced' : '4 FPS Live'}</span>
        </div>
      </div>

      {/* Compact Control Stack beside the 160px Camera Preview */}
      <div className="flex flex-col justify-between h-full py-0.5 min-w-[124px] max-w-[170px] flex-1">
        <div className="min-w-0">
          <div className="text-[11px] font-semibold text-slate-200 truncate">
            Camera Auto-Scan
          </div>
          <div className="text-[11px] font-mono tabular-nums text-slate-400 truncate mt-0.5">
            {lastSyncedSan ? `Last: ${lastSyncedSan}` : 'Watching board…'}
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <button
            type="button"
            onClick={onResyncBoard}
            className="flex items-center justify-center gap-1.5 px-2.5 py-1.5 min-h-[34px] rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 active:scale-[0.98] border border-emerald-500/50 text-[11px] font-semibold text-emerald-300 transition-all whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Re-Sync Board</span>
          </button>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onAdjustGrid}
              className="flex-1 flex items-center justify-center gap-1 px-2 py-1.5 min-h-[32px] rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-700/80 text-[11px] font-medium text-slate-200 transition-colors whitespace-nowrap"
              title="Re-align 8x8 grid"
            >
              <Crosshair className="w-3 h-3 text-emerald-400 shrink-0" aria-hidden="true" />
              <span>Grid</span>
            </button>

            {torchSupported && (
              <button
                type="button"
                onClick={onToggleTorch}
                aria-pressed={torchOn}
                className={`min-w-[32px] min-h-[32px] rounded-lg border flex items-center justify-center transition-colors shrink-0 ${
                  torchOn
                    ? 'bg-amber-400/20 border-amber-400/70 text-amber-300'
                    : 'bg-[#111827] border-slate-700/80 text-slate-300 hover:text-slate-100'
                }`}
                aria-label={torchOn ? 'Turn off torch' : 'Turn on torch'}
                title={torchOn ? 'Torch On' : 'Torch Off'}
              >
                <Flashlight className="w-3.5 h-3.5" />
              </button>
            )}

            <button
              type="button"
              onClick={onStopCamera}
              className="min-w-[32px] min-h-[32px] px-2 rounded-lg bg-rose-500/15 hover:bg-rose-500/30 border border-rose-500/40 flex items-center justify-center text-rose-300 transition-colors shrink-0"
              aria-label="Stop camera scan"
              title="Stop Camera"
            >
              <StopIcon className="w-2.5 h-2.5 fill-current" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
