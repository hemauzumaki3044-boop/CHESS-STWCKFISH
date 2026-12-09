import React, { useCallback, useMemo, useRef, useState } from 'react';
import type { Chess, Color, PieceSymbol, Square } from 'chess.js';
import { ChessPiece } from './ChessPieces';

export type BoardPieceMap = Map<Square, { color: Color; type: PieceSymbol }>;
export type EditTool = 'move-remove' | { color: Color; type: PieceSymbol };

interface ChessBoardProps {
  chess: Chess;
  fen: string;
  orientation: Color;
  boardSize: number;
  bestMoveFrom: string | null;
  bestMoveTo: string | null;
  lastMoveFrom: string | null;
  lastMoveTo: string | null;
  autoPromoteQueen: boolean;
  onMove: (from: Square, to: Square, promotion?: PieceSymbol) => boolean;
  /* Live Board Editor props */
  editMode?: boolean;
  editBoard?: BoardPieceMap | null;
  editTool?: EditTool;
  onEditMovePiece?: (from: Square, to: Square) => void;
  onEditTapSquare?: (square: Square) => void;
}

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;
const RANKS = ['8', '7', '6', '5', '4', '3', '2', '1'] as const;
const PROMO_PIECES: PieceSymbol[] = ['q', 'r', 'b', 'n'];

function squareToCoords(sq: string, orientation: Color): { col: number; row: number } {
  const fileIdx = sq.charCodeAt(0) - 97; // 0..7
  const rankIdx = 8 - parseInt(sq[1], 10); // 0..7 (rank 8 -> 0, rank 1 -> 7)
  if (orientation === 'w') {
    return { col: fileIdx, row: rankIdx };
  }
  return { col: 7 - fileIdx, row: 7 - rankIdx };
}

function coordsToSquare(col: number, row: number, orientation: Color): Square | null {
  if (col < 0 || col > 7 || row < 0 || row > 7) return null;
  const fileIdx = orientation === 'w' ? col : 7 - col;
  const rankIdx = orientation === 'w' ? row : 7 - row;
  return `${FILES[fileIdx]}${RANKS[rankIdx]}` as Square;
}

interface DragState {
  from: Square;
  piece: { color: Color; type: PieceSymbol };
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
  isDragging: boolean;
  hoverSquare: Square | null;
}

export const ChessBoard: React.FC<ChessBoardProps> = ({
  chess,
  fen,
  orientation,
  boardSize,
  bestMoveFrom,
  bestMoveTo,
  lastMoveFrom,
  lastMoveTo,
  autoPromoteQueen,
  onMove,
  editMode = false,
  editBoard = null,
  editTool = 'move-remove',
  onEditMovePiece,
  onEditTapSquare,
}) => {
  const boardRef = useRef<HTMLDivElement | null>(null);
  const [selectedSquare, setSelectedSquare] = useState<Square | null>(null);
  const [dragState, setDragState] = useState<DragState | null>(null);
  const [pendingPromo, setPendingPromo] = useState<{ from: Square; to: Square; color: Color } | null>(null);

  // Sync piece map from editBoard (when editing) or chess.js (when playing)
  const boardMap = useMemo(() => {
    if (editMode && editBoard) {
      return editBoard;
    }
    void fen;
    const map: BoardPieceMap = new Map();
    const grid = chess.board();
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const cell = grid[r][c];
        if (cell) {
          map.set(cell.square, { color: cell.color, type: cell.type });
        }
      }
    }
    return map;
  }, [chess, fen, editMode, editBoard]);

  // Checked king square highlight (hidden in Edit Mode)
  const checkedKingSquare = useMemo<Square | null>(() => {
    if (editMode) return null;
    void fen;
    if (!chess.inCheck()) return null;
    const turn = chess.turn();
    for (const [sq, piece] of boardMap.entries()) {
      if (piece.type === 'k' && piece.color === turn) return sq;
    }
    return null;
  }, [chess, fen, boardMap, editMode]);

  // Legal destination squares for currently selected OR dragged piece (normal play mode only)
  const activeOrigin = editMode ? null : dragState?.from ?? selectedSquare;
  const legalTargets = useMemo(() => {
    void fen;
    const map = new Map<Square, { isCapture: boolean; isPromotion: boolean }>();
    if (!activeOrigin || editMode) return map;
    const moves = chess.moves({ square: activeOrigin, verbose: true });
    for (const m of moves) {
      map.set(m.to as Square, {
        isCapture: Boolean(m.captured) || m.flags.includes('e'),
        isPromotion: m.flags.includes('p') || Boolean(m.promotion),
      });
    }
    return map;
  }, [chess, fen, activeOrigin, editMode]);

  const tryCommitMove = useCallback(
    (from: Square, to: Square): boolean => {
      const moves = chess.moves({ square: from, verbose: true });
      const matching = moves.filter((m) => m.to === to);
      if (matching.length === 0) return false;

      const isPromo = matching.some((m) => Boolean(m.promotion) || m.flags.includes('p'));
      if (isPromo && !autoPromoteQueen) {
        const piece = boardMap.get(from);
        setPendingPromo({ from, to, color: piece?.color ?? chess.turn() });
        setSelectedSquare(null);
        return true;
      }

      const ok = onMove(from, to, isPromo ? 'q' : undefined);
      if (ok) {
        setSelectedSquare(null);
      }
      return ok;
    },
    [chess, autoPromoteQueen, boardMap, onMove]
  );

  const clientPointToSquare = useCallback(
    (clientX: number, clientY: number): Square | null => {
      const rect = boardRef.current?.getBoundingClientRect();
      if (!rect || rect.width === 0) return null;
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      const col = Math.floor((x / rect.width) * 8);
      const row = Math.floor((y / rect.height) * 8);
      return coordsToSquare(col, row, orientation);
    },
    [orientation]
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (pendingPromo) return;
      if (e.button !== 0 && e.pointerType === 'mouse') return;

      const sq = clientPointToSquare(e.clientX, e.clientY);
      if (!sq) return;

      const piece = boardMap.get(sq);

      // LIVE BOARD EDITOR INTERACTION:
      // - Pressing any piece allows free drag to any square (ignoring legal rules)
      // - Pure tap on a square either places the selected palette piece OR removes the tapped piece
      if (editMode) {
        setSelectedSquare(null);
        if (piece) {
          e.currentTarget.setPointerCapture(e.pointerId);
          const rect = boardRef.current?.getBoundingClientRect();
          const localX = rect ? e.clientX - rect.left : 0;
          const localY = rect ? e.clientY - rect.top : 0;
          setDragState({
            from: sq,
            piece,
            startX: localX,
            startY: localY,
            currentX: localX,
            currentY: localY,
            isDragging: false,
            hoverSquare: sq,
          });
        } else {
          onEditTapSquare?.(sq);
        }
        return;
      }

      const turn = chess.turn();

      // If a square is already selected and user taps a legal destination, move immediately!
      if (selectedSquare && legalTargets.has(sq)) {
        tryCommitMove(selectedSquare, sq);
        return;
      }

      // If user taps/presses a piece of the side to move, select it & initiate potential drag
      if (piece && piece.color === turn) {
        e.currentTarget.setPointerCapture(e.pointerId);
        const rect = boardRef.current?.getBoundingClientRect();
        const localX = rect ? e.clientX - rect.left : 0;
        const localY = rect ? e.clientY - rect.top : 0;
        setDragState({
          from: sq,
          piece,
          startX: localX,
          startY: localY,
          currentX: localX,
          currentY: localY,
          isDragging: false,
          hoverSquare: sq,
        });
        setSelectedSquare(sq);
      } else {
        setSelectedSquare(null);
      }
    },
    [
      pendingPromo,
      clientPointToSquare,
      boardMap,
      editMode,
      onEditTapSquare,
      chess,
      selectedSquare,
      legalTargets,
      tryCommitMove,
    ]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!dragState) return;
      const rect = boardRef.current?.getBoundingClientRect();
      if (!rect) return;
      const localX = e.clientX - rect.left;
      const localY = e.clientY - rect.top;
      const dx = localX - dragState.startX;
      const dy = localY - dragState.startY;
      const movedEnough = dragState.isDragging || Math.hypot(dx, dy) > 5;
      const hoverSquare = clientPointToSquare(e.clientX, e.clientY);

      setDragState((prev) =>
        prev
          ? {
              ...prev,
              currentX: localX,
              currentY: localY,
              isDragging: movedEnough,
              hoverSquare,
            }
          : null
      );
    },
    [dragState, clientPointToSquare]
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!dragState) return;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      const dropSquare = clientPointToSquare(e.clientX, e.clientY);

      if (editMode) {
        if (dragState.isDragging) {
          if (dropSquare && dropSquare !== dragState.from) {
            onEditMovePiece?.(dragState.from, dropSquare);
          }
        } else {
          // Pure tap in Edit Mode: remove piece (in move-remove tool) or replace/toggle with palette piece
          onEditTapSquare?.(dragState.from);
        }
        setDragState(null);
        return;
      }

      if (dragState.isDragging) {
        if (dropSquare && dropSquare !== dragState.from) {
          const moved = tryCommitMove(dragState.from, dropSquare);
          if (!moved) {
            setSelectedSquare(dragState.from);
          }
        }
      } else {
        // Pure tap: keep piece selected so user can tap target square
        setSelectedSquare(dragState.from);
      }
      setDragState(null);
    },
    [dragState, clientPointToSquare, editMode, onEditMovePiece, onEditTapSquare, tryCommitMove]
  );

  const handlePointerCancel = useCallback(() => {
    setDragState(null);
  }, []);

  // Build ordered list of 64 squares for display
  const squares = useMemo(() => {
    const list: { sq: Square; row: number; col: number; isLight: boolean }[] = [];
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const sq = coordsToSquare(col, row, orientation)!;
        const fileIdx = sq.charCodeAt(0) - 97;
        const rankNum = parseInt(sq[1], 10);
        const isLight = (fileIdx + rankNum) % 2 === 1;
        list.push({ sq, row, col, isLight });
      }
    }
    return list;
  }, [orientation]);

  // SVG Best Move Arrow geometry in 0..800 coordinate space (hidden in Edit Mode)
  const arrowGeometry = useMemo(() => {
    if (editMode || !bestMoveFrom || !bestMoveTo || bestMoveFrom === bestMoveTo) return null;
    const start = squareToCoords(bestMoveFrom, orientation);
    const end = squareToCoords(bestMoveTo, orientation);

    const x1 = start.col * 100 + 50;
    const y1 = start.row * 100 + 50;
    const x2 = end.col * 100 + 50;
    const y2 = end.row * 100 + 50;

    const dx = x2 - x1;
    const dy = y2 - y1;
    const dist = Math.hypot(dx, dy);
    if (dist < 1) return null;

    const ux = dx / dist;
    const uy = dy / dist;

    const headLen = 30;
    const headWidth = 22;
    const shaftWidth = 13;
    const trimStart = 18;
    const trimEnd = 10;

    const sx = x1 + ux * trimStart;
    const sy = y1 + uy * trimStart;
    const tipX = x2 - ux * trimEnd;
    const tipY = y2 - uy * trimEnd;
    const baseX = tipX - ux * headLen;
    const baseY = tipY - uy * headLen;

    const px = -uy;
    const py = ux;

    const points = [
      `${sx + px * (shaftWidth / 2)},${sy + py * (shaftWidth / 2)}`,
      `${baseX + px * (shaftWidth / 2)},${baseY + py * (shaftWidth / 2)}`,
      `${baseX + px * headWidth},${baseY + py * headWidth}`,
      `${tipX},${tipY}`,
      `${baseX - px * headWidth},${baseY - py * headWidth}`,
      `${baseX - px * (shaftWidth / 2)},${baseY - py * (shaftWidth / 2)}`,
      `${sx - px * (shaftWidth / 2)},${sy - py * (shaftWidth / 2)}`,
    ].join(' ');

    return { points, sx, sy, tipX, tipY };
  }, [editMode, bestMoveFrom, bestMoveTo, orientation]);

  const sqSize = boardSize / 8;

  return (
    <div
      ref={boardRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      style={{ width: boardSize, height: boardSize, touchAction: 'none' }}
      className={`relative rounded-xl overflow-hidden shadow-[0_14px_40px_rgba(0,0,0,0.65)] select-none bg-[#1E293B] ${
        editMode
          ? 'border-2 border-amber-400/85'
          : 'border border-slate-700/70'
      }`}
      role="grid"
      aria-label={editMode ? 'Live Board Editor' : 'Interactive Chessboard'}
      data-edit-tool={typeof editTool === 'string' ? editTool : `${editTool.color}${editTool.type}`}
    >
      {/* 8x8 Square Grid */}
      <div className="grid grid-cols-8 grid-rows-8 w-full h-full">
        {squares.map(({ sq, row, col, isLight }) => {
          const piece = boardMap.get(sq);
          const isHiddenByDrag = dragState?.isDragging && dragState.from === sq;
          const isSelected = !editMode && selectedSquare === sq;
          const isBestFrom = !editMode && bestMoveFrom === sq;
          const isBestTo = !editMode && bestMoveTo === sq;
          const isLastMove = !editMode && (lastMoveFrom === sq || lastMoveTo === sq);
          const isCheckedKing = checkedKingSquare === sq;
          const isDragHover = dragState?.isDragging && dragState.hoverSquare === sq;
          const targetInfo = legalTargets.get(sq);

          const baseBg = isLight ? 'bg-[#C4D0DF]' : 'bg-[#46576E]';

          return (
            <div
              key={sq}
              className={`relative w-full h-full flex items-center justify-center ${baseBg}`}
              data-square={sq}
            >
              {/* Last move subtle warm amber tint */}
              {isLastMove && !isBestFrom && !isBestTo && (
                <div className="absolute inset-0 bg-amber-400/25 pointer-events-none" />
              )}

              {/* Stockfish Best Move From / To neon-emerald highlight */}
              {(isBestFrom || isBestTo) && (
                <div
                  className={`absolute inset-0 pointer-events-none ${
                    isBestTo
                      ? 'bg-emerald-400/35 ring-2 ring-inset ring-emerald-400/90'
                      : 'bg-emerald-500/25 ring-1 ring-inset ring-emerald-400/70'
                  }`}
                />
              )}

              {/* Selected origin highlight */}
              {isSelected && (
                <div className="absolute inset-0 bg-sky-400/35 ring-2 ring-inset ring-sky-300 pointer-events-none" />
              )}

              {/* Drag hover highlight */}
              {isDragHover && (editMode || targetInfo) && (
                <div
                  className={`absolute inset-0 ring-2 ring-inset pointer-events-none ${
                    editMode
                      ? 'ring-amber-300 bg-amber-400/25'
                      : 'ring-emerald-300 bg-emerald-400/20'
                  }`}
                />
              )}

              {/* Checked King radial crimson highlight */}
              {isCheckedKing && (
                <div
                  className="absolute inset-0 pointer-events-none"
                  style={{
                    background:
                      'radial-gradient(circle, rgba(239,68,68,0.85) 0%, rgba(220,38,38,0.45) 55%, transparent 80%)',
                  }}
                />
              )}

              {/* Edge coordinate labels */}
              {col === 0 && (
                <span
                  className={`absolute top-0.5 left-1 font-mono text-[9px] sm:text-[10px] font-bold leading-none pointer-events-none ${
                    isLight ? 'text-[#46576E]' : 'text-[#C4D0DF]/85'
                  }`}
                >
                  {sq[1]}
                </span>
              )}
              {row === 7 && (
                <span
                  className={`absolute bottom-0.5 right-1 font-mono text-[9px] sm:text-[10px] font-bold leading-none pointer-events-none ${
                    isLight ? 'text-[#46576E]' : 'text-[#C4D0DF]/85'
                  }`}
                >
                  {sq[0]}
                </span>
              )}

              {/* Piece */}
              {piece && !isHiddenByDrag && (
                <div className="w-[86%] h-[86%] z-10 pointer-events-none">
                  <ChessPiece color={piece.color} type={piece.type} />
                </div>
              )}

              {/* Legal move dot / capture ring */}
              {targetInfo && !targetInfo.isCapture && (
                <div className="absolute w-[28%] h-[28%] rounded-full bg-[#0B0F19]/40 ring-1 ring-emerald-400/50 z-20 pointer-events-none" />
              )}
              {targetInfo && targetInfo.isCapture && (
                <div className="absolute inset-[6%] rounded-full border-[3.5px] border-[#0B0F19]/45 ring-1 ring-emerald-400/60 z-20 pointer-events-none" />
              )}
            </div>
          );
        })}
      </div>

      {/* Crisp Glowing Neon-Green SVG Best-Move Arrow Overlay */}
      {arrowGeometry && (
        <svg
          viewBox="0 0 800 800"
          className="absolute inset-0 w-full h-full pointer-events-none z-30"
          aria-hidden="true"
        >
          <defs>
            <filter id="sf-emerald-glow" x="-25%" y="-25%" width="150%" height="150%">
              <feGaussianBlur stdDeviation="5.5" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            <linearGradient id="sf-arrow-grad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#10B981" stopOpacity="0.88" />
              <stop offset="100%" stopColor="#34D399" stopOpacity="0.98" />
            </linearGradient>
          </defs>
          <polygon
            points={arrowGeometry.points}
            fill="url(#sf-arrow-grad)"
            stroke="#064E3B"
            strokeWidth="2.5"
            strokeLinejoin="round"
            filter="url(#sf-emerald-glow)"
          />
        </svg>
      )}

      {/* Floating Dragged Piece */}
      {dragState?.isDragging && (
        <div
          className="absolute z-40 pointer-events-none will-change-transform"
          style={{
            width: sqSize * 1.16,
            height: sqSize * 1.16,
            transform: `translate3d(${dragState.currentX - (sqSize * 1.16) / 2}px, ${
              dragState.currentY - (sqSize * 1.16) / 2
            }px, 0)`,
            filter: 'drop-shadow(0 10px 14px rgba(0, 0, 0, 0.65))',
          }}
        >
          <ChessPiece color={dragState.piece.color} type={dragState.piece.type} />
        </div>
      )}

      {/* Inline Manual Promotion Picker (when Auto-Promote Queen is OFF) */}
      {pendingPromo && !editMode && (
        <div
          className="absolute inset-0 z-50 bg-[#0B0F19]/75 backdrop-blur-[2px] flex items-center justify-center p-4"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="bg-[#111827] border border-slate-700 rounded-2xl p-3 shadow-2xl flex flex-col items-center gap-2.5">
            <span className="text-xs font-medium text-slate-300">Promote pawn to</span>
            <div className="flex items-center gap-2">
              {PROMO_PIECES.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => {
                    onMove(pendingPromo.from, pendingPromo.to, p);
                    setPendingPromo(null);
                  }}
                  className="w-12 h-12 rounded-xl bg-[#1E293B] hover:bg-emerald-500/20 border border-slate-700 hover:border-emerald-400 flex items-center justify-center p-1.5 transition-colors"
                  aria-label={`Promote to ${p}`}
                >
                  <ChessPiece color={pendingPromo.color} type={p} />
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setPendingPromo(null)}
              className="text-xs text-slate-400 hover:text-slate-200 px-3 py-1"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
