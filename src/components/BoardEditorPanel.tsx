import React from 'react';
import { Chess, type Color, type PieceSymbol, type Square } from 'chess.js';
import { Check, Hand, Trash2, X } from 'lucide-react';
import type { BoardPieceMap, EditTool } from './ChessBoard';
import { ChessPiece } from './ChessPieces';

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;
const RANKS = ['8', '7', '6', '5', '4', '3', '2', '1'] as const;
const PALETTE_PIECES: PieceSymbol[] = ['p', 'n', 'b', 'r', 'q', 'k'];

export interface FenValidationResult {
  valid: boolean;
  fen?: string;
  error?: string;
}

/**
 * Convert an arbitrary edited 64-square map + active turn into a standard 6-field FEN
 * and validate legality for Stockfish & chess.js.
 */
export function buildAndValidateCustomFen(
  board: BoardPieceMap,
  nextTurn: Color
): FenValidationResult {
  let whiteKings = 0;
  let blackKings = 0;
  let invalidPawnRank = false;

  const rankStrings: string[] = [];

  for (let r = 0; r < 8; r++) {
    let emptyRun = 0;
    let rowStr = '';
    const rankChar = RANKS[r];

    for (let c = 0; c < 8; c++) {
      const sq = `${FILES[c]}${rankChar}` as Square;
      const piece = board.get(sq);
      if (!piece) {
        emptyRun++;
      } else {
        if (emptyRun > 0) {
          rowStr += String(emptyRun);
          emptyRun = 0;
        }
        if (piece.type === 'k') {
          if (piece.color === 'w') whiteKings++;
          else blackKings++;
        }
        if (piece.type === 'p' && (rankChar === '1' || rankChar === '8')) {
          invalidPawnRank = true;
        }
        rowStr += piece.color === 'w' ? piece.type.toUpperCase() : piece.type;
      }
    }
    if (emptyRun > 0) rowStr += String(emptyRun);
    rankStrings.push(rowStr);
  }

  if (whiteKings !== 1 || blackKings !== 1) {
    return {
      valid: false,
      error: 'Board must have exactly 1 White King and 1 Black King.',
    };
  }
  if (invalidPawnRank) {
    return {
      valid: false,
      error: 'Pawns cannot be placed on rank 1 or rank 8.',
    };
  }

  // Infer valid castling rights strictly from home-square King & Rook occupancy
  let castling = '';
  const wKingHome = board.get('e1')?.color === 'w' && board.get('e1')?.type === 'k';
  const bKingHome = board.get('e8')?.color === 'b' && board.get('e8')?.type === 'k';
  if (wKingHome) {
    if (board.get('h1')?.color === 'w' && board.get('h1')?.type === 'r') castling += 'K';
    if (board.get('a1')?.color === 'w' && board.get('a1')?.type === 'r') castling += 'Q';
  }
  if (bKingHome) {
    if (board.get('h8')?.color === 'b' && board.get('h8')?.type === 'r') castling += 'k';
    if (board.get('a8')?.color === 'b' && board.get('a8')?.type === 'r') castling += 'q';
  }
  if (!castling) castling = '-';

  const candidateFen = `${rankStrings.join('/')} ${nextTurn} ${castling} - 0 1`;

  try {
    const validator = new Chess(candidateFen);
    // Ensure the side NOT to move is not left in check (illegal position)
    const oppTurn: Color = nextTurn === 'w' ? 'b' : 'w';
    const oppKingSq = Array.from(board.entries()).find(
      ([, p]) => p.color === oppTurn && p.type === 'k'
    )?.[0];
    if (oppKingSq && validator.isAttacked(oppKingSq, nextTurn)) {
      return {
        valid: false,
        error: `${oppTurn === 'w' ? 'White' : 'Black'} King cannot already be in check on ${
          nextTurn === 'w' ? 'White' : 'Black'
        }'s turn.`,
      };
    }
    return { valid: true, fen: validator.fen() };
  } catch {
    return {
      valid: false,
      error: 'Invalid chess position. Verify kings and pieces before finishing.',
    };
  }
}

interface BoardEditorPanelProps {
  editTool: EditTool;
  editTurn: Color;
  error: string | null;
  compact?: boolean;
  onSelectTool: (tool: EditTool) => void;
  onChangeTurn: (turn: Color) => void;
  onClearBoard: () => void;
  onCancel: () => void;
  onDone: () => void;
}

export const BoardEditorPanel: React.FC<BoardEditorPanelProps> = ({
  editTool,
  editTurn,
  error,
  compact = false,
  onSelectTool,
  onChangeTurn,
  onClearBoard,
  onCancel,
  onDone,
}) => {
  const isToolSelected = (color: Color, type: PieceSymbol) =>
    typeof editTool !== 'string' && editTool.color === color && editTool.type === type;

  const isMoveRemove = editTool === 'move-remove';

  return (
    <div
      className={`${
        compact
          ? 'shrink-0 border-t border-amber-500/35 bg-[#0F1626] pt-1.5 pb-safe px-1 flex flex-col gap-1.5'
          : 'p-4 flex flex-col gap-3'
      }`}
      aria-label="Live Board Editor Controls"
    >
      {/* Validation Error Banner (if any) */}
      {error && (
        <div
          role="alert"
          className="px-2.5 py-1.5 rounded-lg bg-amber-500/15 border border-amber-500/45 text-[11px] font-medium text-amber-300 leading-snug"
        >
          {error}
        </div>
      )}

      {/* White Spare-Piece Palette + Drag/Remove Tool */}
      <div className="flex items-center justify-between gap-1">
        <button
          type="button"
          onClick={() => onSelectTool('move-remove')}
          aria-pressed={isMoveRemove}
          title="Drag any piece freely or tap a piece to remove it"
          className={`flex items-center justify-center gap-1 px-2 min-h-[34px] rounded-lg border text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 ${
            isMoveRemove
              ? 'bg-amber-400/20 border-amber-400 text-amber-300'
              : 'bg-[#111827] border-slate-800 text-slate-400 hover:text-slate-200'
          }`}
        >
          <Hand className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Drag/Del</span>
        </button>

        <div className="flex items-center gap-1 flex-1 justify-end">
          {PALETTE_PIECES.map((type) => {
            const active = isToolSelected('w', type);
            return (
              <button
                key={`w-${type}`}
                type="button"
                onClick={() => onSelectTool({ color: 'w', type })}
                aria-pressed={active}
                aria-label={`Place White ${type}`}
                className={`w-8 h-8 sm:w-9 sm:h-9 rounded-lg p-1 border flex items-center justify-center transition-colors shrink-0 ${
                  active
                    ? 'bg-emerald-500/25 border-emerald-400 ring-1 ring-emerald-400'
                    : 'bg-[#162033] border-slate-700/70 hover:border-slate-500'
                }`}
              >
                <ChessPiece color="w" type={type} />
              </button>
            );
          })}
        </div>
      </div>

      {/* Black Spare-Piece Palette + Clear Helper */}
      <div className="flex items-center justify-between gap-1">
        <button
          type="button"
          onClick={onClearBoard}
          title="Clear all pieces except kings"
          className="flex items-center justify-center gap-1 px-2 min-h-[34px] rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-800 text-[11px] font-medium text-slate-400 hover:text-slate-200 transition-colors whitespace-nowrap shrink-0"
        >
          <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Clear</span>
        </button>

        <div className="flex items-center gap-1 flex-1 justify-end">
          {PALETTE_PIECES.map((type) => {
            const active = isToolSelected('b', type);
            return (
              <button
                key={`b-${type}`}
                type="button"
                onClick={() => onSelectTool({ color: 'b', type })}
                aria-pressed={active}
                aria-label={`Place Black ${type}`}
                className={`w-8 h-8 sm:w-9 sm:h-9 rounded-lg p-1 border flex items-center justify-center transition-colors shrink-0 ${
                  active
                    ? 'bg-emerald-500/25 border-emerald-400 ring-1 ring-emerald-400'
                    : 'bg-[#162033] border-slate-700/70 hover:border-slate-500'
                }`}
              >
                <ChessPiece color="b" type={type} />
              </button>
            );
          })}
        </div>
      </div>

      {/* Next Turn Toggle + Cancel / Done Action Row */}
      <div className="flex items-center justify-between gap-1.5 pt-0.5">
        {/* Next Turn: White / Black */}
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-[11px] font-medium text-slate-400 whitespace-nowrap">
            Next Turn:
          </span>
          <div
            className="flex items-center bg-[#0B0F19] border border-slate-800 rounded-lg p-0.5 shrink-0"
            role="group"
            aria-label="Next turn color"
          >
            <button
              type="button"
              onClick={() => onChangeTurn('w')}
              aria-pressed={editTurn === 'w'}
              className={`px-2 py-1 min-h-[30px] rounded-md text-[11px] font-semibold transition-colors whitespace-nowrap ${
                editTurn === 'w'
                  ? 'bg-slate-100 text-[#0B0F19]'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              White
            </button>
            <button
              type="button"
              onClick={() => onChangeTurn('b')}
              aria-pressed={editTurn === 'b'}
              className={`px-2 py-1 min-h-[30px] rounded-md text-[11px] font-semibold transition-colors whitespace-nowrap ${
                editTurn === 'b'
                  ? 'bg-emerald-500 text-[#0B0F19]'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Black
            </button>
          </div>
        </div>

        {/* Cancel & Done Buttons */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onCancel}
            className="flex items-center justify-center gap-1 px-2.5 min-h-[36px] rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-700/80 text-xs font-medium text-slate-300 transition-colors whitespace-nowrap"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Cancel</span>
          </button>
          <button
            type="button"
            onClick={onDone}
            className="flex items-center justify-center gap-1 px-3.5 min-h-[36px] rounded-lg bg-emerald-500 hover:bg-emerald-400 active:scale-[0.98] text-xs font-bold text-[#0B0F19] transition-all whitespace-nowrap"
          >
            <Check className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Done</span>
          </button>
        </div>
      </div>
    </div>
  );
};
