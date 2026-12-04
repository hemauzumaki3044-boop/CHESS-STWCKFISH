import type { Chess, Color, Move, Square } from 'chess.js';

/** Normalized crop box [0..1] in video pixel space */
export interface CropBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SquareSample {
  square: Square;
  isLightTile: boolean;
  r: number;
  g: number;
  b: number;
  luma: number;
  stdDev: number;
  centerDelta: number;
}

export interface TileBaseline {
  r: number;
  g: number;
  b: number;
  luma: number;
  stdDev: number;
}

export interface BoardCalibration {
  orientation: Color;
  emptyLight: TileBaseline;
  emptyDark: TileBaseline;
  whitePieceLuma: number;
  blackPieceLuma: number;
  /** Reference 64-square samples of the last confirmed board state */
  refSamples: Map<Square, SquareSample>;
}

export interface DetectedMoveResult {
  move: Move;
  confidence: number;
}

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;
const RANKS = ['8', '7', '6', '5', '4', '3', '2', '1'] as const;

const GRID_CANVAS_SIZE = 160; // 20x20 px per square
const SQ_PX = GRID_CANVAS_SIZE / 8; // 20px

function coordsToSquare(col: number, row: number, orientation: Color): Square {
  const fileIdx = orientation === 'w' ? col : 7 - col;
  const rankIdx = orientation === 'w' ? row : 7 - row;
  return `${FILES[fileIdx]}${RANKS[rankIdx]}` as Square;
}

function isLightSquare(sq: Square): boolean {
  const fileIdx = sq.charCodeAt(0) - 97;
  const rankNum = parseInt(sq[1], 10);
  return (fileIdx + rankNum) % 2 === 1;
}

function rgbDist(a: { r: number; g: number; b: number }, b: { r: number; g: number; b: number }): number {
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/**
 * Sample the locked 8x8 crop region from the live video element onto a 160x160 hidden canvas
 * and extract mean RGB, luminance, pixel variance (stdDev), and center-vs-border contrast per square.
 */
export function sampleBoardGrid(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  crop: CropBox,
  orientation: Color
): Map<Square, SquareSample> | null {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return null;

  if (canvas.width !== GRID_CANVAS_SIZE || canvas.height !== GRID_CANVAS_SIZE) {
    canvas.width = GRID_CANVAS_SIZE;
    canvas.height = GRID_CANVAS_SIZE;
  }

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  const sx = Math.max(0, Math.floor(crop.x * vw));
  const sy = Math.max(0, Math.floor(crop.y * vh));
  const sw = Math.max(16, Math.floor(crop.w * vw));
  const sh = Math.max(16, Math.floor(crop.h * vh));

  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, GRID_CANVAS_SIZE, GRID_CANVAS_SIZE);
  const imgData = ctx.getImageData(0, 0, GRID_CANVAS_SIZE, GRID_CANVAS_SIZE).data;

  const samples = new Map<Square, SquareSample>();

  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const sq = coordsToSquare(col, row, orientation);
      const x0 = col * SQ_PX;
      const y0 = row * SQ_PX;

      // Sample inner core [3..17) to avoid border lines & rank/file corner glyphs
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let lSum = 0;
      let lSqSum = 0;
      let count = 0;

      // Also track center core [6..14) vs outer ring [2..5 / 15..18] for piece contrast
      let centerLuma = 0;
      let centerCount = 0;
      let ringLuma = 0;
      let ringCount = 0;

      for (let dy = 2; dy < SQ_PX - 2; dy++) {
        const py = y0 + dy;
        for (let dx = 2; dx < SQ_PX - 2; dx++) {
          const px = x0 + dx;
          const idx = (py * GRID_CANVAS_SIZE + px) * 4;
          const r = imgData[idx];
          const g = imgData[idx + 1];
          const b = imgData[idx + 2];
          const l = 0.299 * r + 0.587 * g + 0.114 * b;

          if (dx >= 3 && dx < SQ_PX - 3 && dy >= 3 && dy < SQ_PX - 3) {
            rSum += r;
            gSum += g;
            bSum += b;
            lSum += l;
            lSqSum += l * l;
            count++;
          }

          if (dx >= 6 && dx < SQ_PX - 6 && dy >= 6 && dy < SQ_PX - 6) {
            centerLuma += l;
            centerCount++;
          } else {
            ringLuma += l;
            ringCount++;
          }
        }
      }

      const meanR = rSum / count;
      const meanG = gSum / count;
      const meanB = bSum / count;
      const meanL = lSum / count;
      const variance = Math.max(0, lSqSum / count - meanL * meanL);
      const stdDev = Math.sqrt(variance);
      const centerDelta = Math.abs(centerLuma / centerCount - ringLuma / ringCount);

      samples.set(sq, {
        square: sq,
        isLightTile: isLightSquare(sq),
        r: meanR,
        g: meanG,
        b: meanB,
        luma: meanL,
        stdDev,
        centerDelta,
      });
    }
  }

  return samples;
}

function averageTiles(list: SquareSample[], fallback: TileBaseline): TileBaseline {
  if (list.length === 0) return fallback;
  let r = 0;
  let g = 0;
  let b = 0;
  let luma = 0;
  let stdDev = 0;
  for (const s of list) {
    r += s.r;
    g += s.g;
    b += s.b;
    luma += s.luma;
    stdDev += s.stdDev;
  }
  const n = list.length;
  return { r: r / n, g: g / n, b: b / n, luma: luma / n, stdDev: stdDev / n };
}

/**
 * Calibrate tile color baselines and piece luminance centroids from the current known chess.js board.
 */
export function buildCalibration(
  chess: Chess,
  samples: Map<Square, SquareSample>,
  orientation: Color
): BoardCalibration {
  const emptyLights: SquareSample[] = [];
  const emptyDarks: SquareSample[] = [];
  const whitePieces: SquareSample[] = [];
  const blackPieces: SquareSample[] = [];

  const board = chess.board();
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const cell = board[r][c];
      const sq = `${FILES[c]}${8 - r}` as Square;
      const sample = samples.get(sq);
      if (!sample) continue;

      if (!cell) {
        if (sample.isLightTile) emptyLights.push(sample);
        else emptyDarks.push(sample);
      } else if (cell.color === 'w') {
        whitePieces.push(sample);
      } else {
        blackPieces.push(sample);
      }
    }
  }

  const emptyLight = averageTiles(emptyLights, { r: 215, g: 218, b: 205, luma: 214, stdDev: 5 });
  const emptyDark = averageTiles(emptyDarks, { r: 105, g: 130, b: 95, luma: 118, stdDev: 5 });

  const avgLuma = (arr: SquareSample[], fb: number) =>
    arr.length ? arr.reduce((acc, s) => acc + s.luma, 0) / arr.length : fb;

  const whitePieceLuma = avgLuma(whitePieces, Math.max(emptyLight.luma, 195));
  const blackPieceLuma = avgLuma(blackPieces, Math.min(emptyDark.luma, 75));

  return {
    orientation,
    emptyLight,
    emptyDark,
    whitePieceLuma,
    blackPieceLuma,
    refSamples: new Map(samples),
  };
}

/**
 * Classify a single square as 'empty', 'w', or 'b' relative to calibrated light/dark tile baselines.
 */
function classifySquare(sample: SquareSample, cal: BoardCalibration): 'empty' | 'w' | 'b' {
  const base = sample.isLightTile ? cal.emptyLight : cal.emptyDark;
  const colorShift = rgbDist(sample, base);
  const stdExcess = Math.max(0, sample.stdDev - base.stdDev);

  // Empty tiles have minimal color shift from empty baseline, low texture variance, and low center delta
  const occupancySignal = stdExcess * 1.4 + sample.centerDelta * 1.1 + colorShift * 0.45;
  if (occupancySignal < 18) {
    return 'empty';
  }

  // Occupied: decide white vs black piece using distance to calibrated white/black piece luminance
  const distW = Math.abs(sample.luma - cal.whitePieceLuma);
  const distB = Math.abs(sample.luma - cal.blackPieceLuma);
  return distW <= distB ? 'w' : 'b';
}

/**
 * Measure frame-to-frame visual delta between two 64-square snapshots (detects animation / dragging motion).
 */
export function computeFrameMotion(
  a: Map<Square, SquareSample>,
  b: Map<Square, SquareSample>
): number {
  let maxDelta = 0;
  for (const [sq, sa] of a.entries()) {
    const sb = b.get(sq);
    if (!sb) continue;
    const d = rgbDist(sa, sb) + Math.abs(sa.stdDev - sb.stdDev) * 1.2;
    if (d > maxDelta) maxDelta = d;
  }
  return maxDelta;
}

function getAffectedSquares(move: Move): {
  emptied: Square[];
  filled: { sq: Square; color: Color }[];
} {
  const emptied: Square[] = [move.from as Square];
  const filled: { sq: Square; color: Color }[] = [{ sq: move.to as Square, color: move.color }];

  // Castling moves 4 squares
  if (move.flags.includes('k')) {
    if (move.color === 'w') {
      emptied.push('h1');
      filled.push({ sq: 'f1', color: 'w' });
    } else {
      emptied.push('h8');
      filled.push({ sq: 'f8', color: 'b' });
    }
  } else if (move.flags.includes('q')) {
    if (move.color === 'w') {
      emptied.push('a1');
      filled.push({ sq: 'd1', color: 'w' });
    } else {
      emptied.push('a8');
      filled.push({ sq: 'd8', color: 'b' });
    }
  }

  // En passant clears the captured pawn square behind move.to
  if (move.flags.includes('e')) {
    const file = move.to[0];
    const capRank = move.color === 'w' ? '5' : '4';
    emptied.push(`${file}${capRank}` as Square);
  }

  return { emptied, filled };
}

/**
 * Compare current live 8x8 frame against the confirmed calibration reference and score all
 * legal chess.js moves to find the exact move played on the scanned board.
 */
export function detectLegalMoveFromSamples(
  chess: Chess,
  current: Map<Square, SquareSample>,
  cal: BoardCalibration,
  autoPromoteQueen: boolean
): DetectedMoveResult | null {
  const legalMoves = chess.moves({ verbose: true });
  if (legalMoves.length === 0) return null;

  // Compute global mean brightness drift (compensates for phone camera auto-exposure shifts)
  let driftR = 0;
  let driftG = 0;
  let driftB = 0;
  let pairCount = 0;
  for (const [sq, cur] of current.entries()) {
    const ref = cal.refSamples.get(sq);
    if (!ref) continue;
    driftR += cur.r - ref.r;
    driftG += cur.g - ref.g;
    driftB += cur.b - ref.b;
    pairCount++;
  }
  if (pairCount > 0) {
    driftR /= pairCount;
    driftG /= pairCount;
    driftB /= pairCount;
  }

  // Compute per-square change energy relative to reference board (exposure-compensated)
  const deltas = new Map<Square, number>();
  const allDeltaValues: number[] = [];

  for (const [sq, cur] of current.entries()) {
    const ref = cal.refSamples.get(sq);
    if (!ref) continue;
    const adjustedCur = {
      r: cur.r - driftR * 0.75,
      g: cur.g - driftG * 0.75,
      b: cur.b - driftB * 0.75,
    };
    const d =
      rgbDist(adjustedCur, ref) +
      Math.abs(cur.stdDev - ref.stdDev) * 1.5 +
      Math.abs(cur.centerDelta - ref.centerDelta) * 1.1;
    deltas.set(sq, d);
    allDeltaValues.push(d);
  }

  allDeltaValues.sort((a, b) => b - a);
  const top1 = allDeltaValues[0] ?? 0;
  const top2 = allDeltaValues[1] ?? 0;
  // Median noise floor (ignore camera sensor grain & compression jitter)
  const noiseFloor = allDeltaValues[Math.floor(allDeltaValues.length * 0.5)] ?? 0;

  // If fewer than 2 squares have changed meaningfully above noise, no move has occurred
  const minChangeThreshold = Math.max(22, noiseFloor * 2.5 + 12);
  if (top1 < minChangeThreshold || top2 < minChangeThreshold * 0.78) {
    return null;
  }

  // Guard against hand/arm occluding the board or sudden camera shake
  let drasticallyChangedCount = 0;
  for (const val of allDeltaValues) {
    if (val > Math.max(30, noiseFloor * 3 + 15)) drasticallyChangedCount++;
  }
  if (drasticallyChangedCount > 12) {
    return null;
  }

  // Deduplicate promotion variants if autoPromoteQueen is enabled (prefer Queen)
  const candidateMoves = legalMoves.filter((m) => {
    if (m.promotion && autoPromoteQueen) {
      return m.promotion === 'q';
    }
    return true;
  });

  // Pre-classify current squares
  const classified = new Map<Square, 'empty' | 'w' | 'b'>();
  for (const [sq, sample] of current.entries()) {
    classified.set(sq, classifySquare(sample, cal));
  }

  let bestMove: Move | null = null;
  let bestScore = -Infinity;
  let secondBestScore = -Infinity;

  for (const move of candidateMoves) {
    const { emptied, filled } = getAffectedSquares(move);
    const affectedSet = new Set<Square>([...emptied, ...filled.map((f) => f.sq)]);

    // 1. Change energy on affected squares (must all show real visual change)
    let minAffectedDelta = Infinity;
    let affectedDeltaSum = 0;
    for (const sq of affectedSet) {
      const d = deltas.get(sq) ?? 0;
      if (d < minAffectedDelta) minAffectedDelta = d;
      affectedDeltaSum += d;
    }

    // Both origin and destination must show significant visual change
    if (minAffectedDelta < minChangeThreshold * 0.65) {
      continue;
    }

    const avgAffectedDelta = affectedDeltaSum / affectedSet.size;

    // 2. Penalize unexplained high changes on non-affected squares
    let unexplainedEnergy = 0;
    for (const [sq, d] of deltas.entries()) {
      if (!affectedSet.has(sq) && d > minChangeThreshold) {
        unexplainedEnergy += d - minChangeThreshold;
      }
    }

    // 3. Post-move occupancy & piece color verification
    let stateBonus = 0;
    for (const sq of emptied) {
      const cls = classified.get(sq);
      if (cls === 'empty') {
        stateBonus += 28;
      } else {
        // Also reward if square variance dropped significantly toward empty baseline
        const cur = current.get(sq)!;
        const ref = cal.refSamples.get(sq)!;
        if (cur.stdDev + 4 < ref.stdDev) stateBonus += 14;
        else stateBonus -= 12;
      }
    }

    for (const { sq, color } of filled) {
      const cls = classified.get(sq);
      if (cls === color) {
        stateBonus += 26;
      } else if (cls !== 'empty') {
        // Occupied (piece color close due to lighting / board theme)
        stateBonus += 10;
      } else {
        stateBonus -= 18;
      }
    }

    const score = avgAffectedDelta * 1.15 + stateBonus - unexplainedEnergy * 0.6;

    if (score > bestScore) {
      secondBestScore = bestScore;
      bestScore = score;
      bestMove = move;
    } else if (score > secondBestScore) {
      secondBestScore = score;
    }
  }

  if (!bestMove || bestScore < 42) {
    return null;
  }

  // Require clear separation over second-best candidate (or strong absolute match)
  const margin = bestScore - (secondBestScore === -Infinity ? 0 : secondBestScore);
  const confidence = Math.min(1, Math.max(0, (bestScore - 35) / 80));

  if (margin < 6 && bestScore < 75) {
    return null;
  }

  return { move: bestMove, confidence };
}
