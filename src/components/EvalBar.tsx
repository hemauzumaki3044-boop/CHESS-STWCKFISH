import React from 'react';
import type { Color } from 'chess.js';
import { evalToWhitePercent, formatEvalScore } from '../engine/stockfishService';

interface EvalBarProps {
  scoreCp: number | null;
  scoreMate: number | null;
  orientation: Color;
  height: number;
}

export const EvalBar: React.FC<EvalBarProps> = ({ scoreCp, scoreMate, orientation, height }) => {
  const whitePct = evalToWhitePercent(scoreCp, scoreMate);
  const label = formatEvalScore(scoreCp, scoreMate);

  // Determine if White's bar grows from the bottom (White orientation) or top (Black orientation)
  const whiteAtBottom = orientation === 'w';
  const whiteWinning = scoreMate !== null ? scoreMate > 0 : (scoreCp ?? 0) >= 0;

  // Place score text on the winning side's end so it has maximum contrast
  const labelAtBottom = (whiteAtBottom && whiteWinning) || (!whiteAtBottom && !whiteWinning);

  return (
    <div
      className="relative shrink-0 w-6 sm:w-7 rounded-lg overflow-hidden bg-[#1A2234] border border-slate-700/60 select-none flex flex-col"
      style={{ height }}
      aria-label={`Position evaluation ${label}`}
      title={`Evaluation: ${label}`}
    >
      {/* White advantage fill layer (animated with GPU transform scaleY) */}
      <div
        className="absolute inset-x-0 bg-[#E2E8F0] transition-transform duration-200 ease-out will-change-transform"
        style={{
          top: whiteAtBottom ? 'auto' : 0,
          bottom: whiteAtBottom ? 0 : 'auto',
          height: '100%',
          transformOrigin: whiteAtBottom ? 'bottom' : 'top',
          transform: `scaleY(${whitePct / 100})`,
        }}
      />

      {/* Center 50% equilibrium hairline */}
      <div className="absolute inset-x-0 top-1/2 h-px bg-emerald-500/50 z-10 pointer-events-none" />

      {/* Crisp Eval Text */}
      <span
        className={`absolute inset-x-0 z-20 text-center font-mono tabular-nums text-[9px] sm:text-[10px] font-bold leading-none px-0.5 pointer-events-none ${
          labelAtBottom ? 'bottom-1.5' : 'top-1.5'
        } ${whiteWinning ? 'text-[#0B0F19]' : 'text-slate-100'}`}
      >
        {label}
      </span>
    </div>
  );
};
