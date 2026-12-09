export type SpeedMode = 'bullet' | 'blitz' | 'deep';

export const SPEED_MODES: Record<SpeedMode, { label: string; movetime: number; shortLabel: string }> = {
  bullet: { label: 'Bullet', movetime: 150, shortLabel: '150ms' },
  blitz: { label: 'Blitz', movetime: 500, shortLabel: '500ms' },
  deep: { label: 'Deep', movetime: 1500, shortLabel: '1.5s' },
};

export const ELO_MIN = 1350;
export const ELO_MAX = 3500;
export const ELO_DEFAULT = 2600;
export const ELO_PRESETS = [
  { elo: 1500, label: '1500' },
  { elo: 2000, label: '2000' },
  { elo: 2500, label: '2500' },
  { elo: 3500, label: 'Max' },
] as const;

export interface EngineAnalysis {
  fen: string;
  bestMove: string | null; // UCI format e.g. "e2e4" or "e7e8q"
  from: string | null;
  to: string | null;
  promotion: string | null;
  depth: number;
  /** Score normalized from White's perspective (+ favors White, - favors Black) */
  scoreCp: number | null;
  /** Mate in N moves normalized from White's perspective (+ White mates, - Black mates) */
  scoreMate: number | null;
  pv: string[];
  isFinal: boolean;
}

export type EngineSource = 'stockfish-16' | 'stockfish-10' | 'local-fallback';

interface EngineTier {
  id: EngineSource;
  label: string;
  workerUrl: string;
  timeoutMs: number;
}

interface PvCandidate {
  move: string;
  depth: number;
  scoreCp: number | null;
  scoreMate: number | null;
  pv: string[];
}

const SF16_JS = 'https://cdn.jsdelivr.net/npm/stockfish@16.0.0/src/stockfish-nnue-16-single.js';
const SF16_WASM = 'https://cdn.jsdelivr.net/npm/stockfish@16.0.0/src/stockfish-nnue-16-single.wasm';
const SF10_JS = 'https://cdnjs.cloudflare.com/ajax/libs/stockfish.js/10.0.2/stockfish.js';

const ENGINE_TIERS: EngineTier[] = [
  {
    id: 'stockfish-16',
    label: 'Stockfish 16 WASM',
    workerUrl: `/stockfish-worker.js?script=${encodeURIComponent(SF16_JS)}#${encodeURIComponent(SF16_WASM)},worker`,
    timeoutMs: 6000,
  },
  {
    id: 'stockfish-10',
    label: 'Stockfish JS',
    workerUrl: `/stockfish-worker.js?script=${encodeURIComponent(SF10_JS)}`,
    timeoutMs: 5000,
  },
  {
    id: 'local-fallback',
    label: 'Offline Engine',
    workerUrl: '/fallback-engine-worker.js',
    timeoutMs: 3000,
  },
];

export interface StockfishCallbacks {
  onReady?: (source: EngineSource, label: string) => void;
  onAnalysis?: (analysis: EngineAnalysis) => void;
}

export class StockfishService {
  private worker: Worker | null = null;
  private isReady = false;
  private activeSource: EngineSource = 'stockfish-16';
  private activeLabel = 'Stockfish 16 WASM';
  private callbacks: StockfishCallbacks;
  private destroyed = false;

  private targetElo = ELO_DEFAULT;
  private pendingEloUpdate = false;
  private pendingSearch: { fen: string; movetime: number } | null = null;
  private currentFen = '';
  private currentTurn: 'w' | 'b' = 'w';
  private isSearching = false;
  private awaitingReadyBarrier = false;

  // Latest partial info & MultiPV candidates for the current search
  private latestDepth = 0;
  private latestCp: number | null = null;
  private latestMate: number | null = null;
  private latestPv: string[] = [];
  private pvCandidates: Map<number, PvCandidate> = new Map();

  constructor(callbacks: StockfishCallbacks, initialElo = ELO_DEFAULT) {
    this.callbacks = callbacks;
    this.targetElo = Math.max(ELO_MIN, Math.min(ELO_MAX, Math.round(initialElo)));
    this.bootTier(0);
  }

  private sendStrengthOptions(worker: Worker) {
    if (this.targetElo >= ELO_MAX) {
      worker.postMessage('setoption name UCI_LimitStrength value false');
      worker.postMessage('setoption name MultiPV value 1');
    } else {
      worker.postMessage('setoption name UCI_LimitStrength value true');
      worker.postMessage(`setoption name UCI_Elo value ${this.targetElo}`);
      worker.postMessage('setoption name MultiPV value 3');
    }
    this.pendingEloUpdate = false;
  }

  private bootTier(tierIndex: number) {
    if (this.destroyed || tierIndex >= ENGINE_TIERS.length) return;

    const tier = ENGINE_TIERS[tierIndex];
    this.terminateWorkerOnly();

    let settled = false;
    let uciAcknowledged = false;
    let supportedThreads = false;
    let supportedHash = false;

    const failAndFallback = () => {
      if (settled || this.destroyed) return;
      settled = true;
      clearTimeout(timer);
      this.terminateWorkerOnly();
      this.bootTier(tierIndex + 1);
    };

    const timer = window.setTimeout(() => {
      if (!settled) {
        failAndFallback();
      }
    }, tier.timeoutMs);

    try {
      const worker = new Worker(tier.workerUrl);
      this.worker = worker;

      worker.onerror = () => {
        if (!settled) {
          failAndFallback();
        } else if (tierIndex + 1 < ENGINE_TIERS.length) {
          this.isReady = false;
          this.isSearching = false;
          this.awaitingReadyBarrier = false;
          this.bootTier(tierIndex + 1);
        }
      };

      worker.onmessage = (event: MessageEvent) => {
        if (this.destroyed) return;
        const raw = typeof event.data === 'string' ? event.data : String(event.data ?? '');
        const lines = raw.split(/\r?\n/);

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;

          if (trimmed.startsWith('__WORKER_LOAD_ERROR__')) {
            failAndFallback();
            return;
          }

          if (!settled) {
            if (trimmed.startsWith('option name Threads')) supportedThreads = true;
            if (trimmed.startsWith('option name Hash')) supportedHash = true;

            if (trimmed === 'uciok') {
              uciAcknowledged = true;
              // Configure UCI options for maximum mobile speed (Threads: 2, Hash: 32)
              if (supportedThreads) {
                worker.postMessage('setoption name Threads value 2');
              }
              if (supportedHash || tier.id !== 'local-fallback') {
                worker.postMessage('setoption name Hash value 32');
              }
              // Apply Elo & MultiPV strength configuration
              this.sendStrengthOptions(worker);
              worker.postMessage('isready');
            } else if (trimmed === 'readyok' && uciAcknowledged) {
              settled = true;
              clearTimeout(timer);
              this.isReady = true;
              this.activeSource = tier.id;
              this.activeLabel = tier.label;
              this.callbacks.onReady?.(tier.id, tier.label);

              if (this.pendingSearch) {
                const { fen, movetime } = this.pendingSearch;
                this.pendingSearch = null;
                this.startSearchImmediate(fen, movetime);
              }
            }
          } else {
            this.handleEngineLine(trimmed);
          }
        }
      };

      worker.postMessage('uci');
    } catch {
      failAndFallback();
    }
  }

  private pickHumanizedCandidate(fallbackBestMove: string): {
    move: string;
    scoreCp: number | null;
    scoreMate: number | null;
    depth: number;
    pv: string[];
  } {
    const pv1 = this.pvCandidates.get(1);
    const pv2 = this.pvCandidates.get(2);

    // At Max (3500) Elo or if MultiPV 2 is unavailable, always return pure top engine move
    if (this.targetElo >= ELO_MAX || !pv1 || !pv2 || pv1.move === pv2.move) {
      return {
        move: fallbackBestMove,
        scoreCp: pv1?.scoreCp ?? this.latestCp,
        scoreMate: pv1?.scoreMate ?? this.latestMate,
        depth: pv1?.depth ?? this.latestDepth,
        pv: pv1?.pv ?? this.latestPv,
      };
    }

    // Never miss a forced checkmate for the side to move
    const sideSign = this.currentTurn === 'w' ? 1 : -1;
    if (pv1.scoreMate !== null && pv1.scoreMate * sideSign > 0) {
      return {
        move: pv1.move,
        scoreCp: pv1.scoreCp,
        scoreMate: pv1.scoreMate,
        depth: pv1.depth,
        pv: pv1.pv,
      };
    }

    // Avoid picking PV2 if PV2 walks into forced mate
    if (pv2.scoreMate !== null && pv2.scoreMate * sideSign < 0) {
      return {
        move: pv1.move,
        scoreCp: pv1.scoreCp,
        scoreMate: pv1.scoreMate,
        depth: pv1.depth,
        pv: pv1.pv,
      };
    }

    // Compute Elo-calibrated centipawn gap tolerance & probability for selecting Top-2 naturally
    const cp1 = (pv1.scoreCp ?? 0) * sideSign;
    const cp2 = (pv2.scoreCp ?? 0) * sideSign;
    const cpDrop = Math.max(0, cp1 - cp2);

    let maxToleranceCp = 25;
    let pv2Chance = 0.08;
    if (this.targetElo <= 1600) {
      maxToleranceCp = 135;
      pv2Chance = 0.42;
    } else if (this.targetElo <= 2100) {
      maxToleranceCp = 80;
      pv2Chance = 0.28;
    } else if (this.targetElo <= 2700) {
      maxToleranceCp = 45;
      pv2Chance = 0.16;
    }

    if (cpDrop <= maxToleranceCp && Math.random() < pv2Chance) {
      return {
        move: pv2.move,
        scoreCp: pv2.scoreCp,
        scoreMate: pv2.scoreMate,
        depth: pv2.depth,
        pv: pv2.pv,
      };
    }

    return {
      move: pv1.move || fallbackBestMove,
      scoreCp: pv1.scoreCp,
      scoreMate: pv1.scoreMate,
      depth: pv1.depth,
      pv: pv1.pv,
    };
  }

  private handleEngineLine(line: string) {
    if (this.awaitingReadyBarrier) {
      if (line === 'readyok') {
        this.awaitingReadyBarrier = false;
        this.isSearching = false;
        if (this.pendingEloUpdate && this.worker) {
          this.sendStrengthOptions(this.worker);
        }
        if (this.pendingSearch) {
          const { fen, movetime } = this.pendingSearch;
          this.pendingSearch = null;
          this.startSearchImmediate(fen, movetime);
        }
      }
      return;
    }

    if (!this.isSearching) return;

    if (line.startsWith('info ')) {
      const depthMatch = line.match(/\bdepth\s+(\d+)/);
      const multipvMatch = line.match(/\bmultipv\s+(\d+)/);
      const cpMatch = line.match(/\bscore\s+cp\s+(-?\d+)/);
      const mateMatch = line.match(/\bscore\s+mate\s+(-?\d+)/);
      const pvMatch = line.match(
        /\bpv\s+([a-h][1-8][a-h][1-8][qrbn]?(?:\s+[a-h][1-8][a-h][1-8][qrbn]?)*)/
      );

      if (!depthMatch && !cpMatch && !mateMatch && !pvMatch) return;

      const sign = this.currentTurn === 'w' ? 1 : -1;
      const mpvIdx = multipvMatch ? parseInt(multipvMatch[1], 10) : 1;
      const depth = depthMatch ? parseInt(depthMatch[1], 10) : this.latestDepth;

      let scoreCp: number | null = null;
      let scoreMate: number | null = null;
      if (mateMatch) {
        scoreMate = parseInt(mateMatch[1], 10) * sign;
      } else if (cpMatch) {
        scoreCp = parseInt(cpMatch[1], 10) * sign;
      }

      const pvMoves = pvMatch ? pvMatch[1].trim().split(/\s+/) : [];
      const firstMove = pvMoves[0] ?? null;

      if (firstMove && firstMove.length >= 4) {
        this.pvCandidates.set(mpvIdx, {
          move: firstMove,
          depth,
          scoreCp: scoreCp ?? (mpvIdx === 1 ? this.latestCp : null),
          scoreMate: scoreMate ?? (mpvIdx === 1 ? this.latestMate : null),
          pv: pvMoves,
        });
      }

      // Only stream MultiPV 1 live so arrow & evaluation stay smooth without flickering
      if (mpvIdx === 1) {
        if (depthMatch) this.latestDepth = depth;
        if (mateMatch) {
          this.latestMate = scoreMate;
          this.latestCp = null;
        } else if (cpMatch) {
          this.latestCp = scoreCp;
          this.latestMate = null;
        }
        if (pvMoves.length > 0) {
          this.latestPv = pvMoves;
        }

        const candidate = this.latestPv[0] ?? null;
        if (candidate && candidate.length >= 4) {
          this.emitAnalysis(candidate, false, this.latestDepth, this.latestCp, this.latestMate, this.latestPv);
        }
      }
    } else if (line.startsWith('bestmove ')) {
      const parts = line.split(/\s+/);
      const bm = parts[1];
      this.isSearching = false;

      if (bm && bm !== '(none)' && bm !== '0000' && bm.length >= 4) {
        const chosen = this.pickHumanizedCandidate(bm);
        this.emitAnalysis(
          chosen.move,
          true,
          chosen.depth,
          chosen.scoreCp,
          chosen.scoreMate,
          chosen.pv
        );
      } else {
        this.callbacks.onAnalysis?.({
          fen: this.currentFen,
          bestMove: null,
          from: null,
          to: null,
          promotion: null,
          depth: this.latestDepth,
          scoreCp: this.latestCp,
          scoreMate: this.latestMate,
          pv: this.latestPv,
          isFinal: true,
        });
      }
    }
  }

  private emitAnalysis(
    uciMove: string,
    isFinal: boolean,
    depth: number,
    scoreCp: number | null,
    scoreMate: number | null,
    pv: string[]
  ) {
    this.callbacks.onAnalysis?.({
      fen: this.currentFen,
      bestMove: uciMove,
      from: uciMove.slice(0, 2),
      to: uciMove.slice(2, 4),
      promotion: uciMove.length > 4 ? uciMove[4] : null,
      depth: Math.max(1, depth),
      scoreCp,
      scoreMate,
      pv: pv.length > 0 ? pv : [uciMove],
      isFinal,
    });
  }

  private startSearchImmediate(fen: string, movetime: number) {
    if (!this.worker || !this.isReady) return;
    if (this.pendingEloUpdate) {
      this.sendStrengthOptions(this.worker);
    }
    this.currentFen = fen;
    this.currentTurn = fen.split(' ')[1] === 'b' ? 'b' : 'w';
    this.latestDepth = 0;
    this.latestPv = [];
    this.pvCandidates.clear();
    this.isSearching = true;
    this.worker.postMessage(`position fen ${fen}`);
    this.worker.postMessage(`go movetime ${movetime}`);
  }

  public setElo(elo: number) {
    const clamped = Math.max(ELO_MIN, Math.min(ELO_MAX, Math.round(elo)));
    if (clamped === this.targetElo && !this.pendingEloUpdate) return;
    this.targetElo = clamped;
    this.pendingEloUpdate = true;

    if (!this.worker || !this.isReady) return;

    if (this.isSearching && !this.awaitingReadyBarrier) {
      this.awaitingReadyBarrier = true;
      this.worker.postMessage('stop');
      this.worker.postMessage('isready');
    } else if (!this.awaitingReadyBarrier) {
      this.sendStrengthOptions(this.worker);
    }
  }

  public analyze(fen: string, movetime: number) {
    if (this.destroyed) return;

    if (!this.isReady || !this.worker) {
      this.pendingSearch = { fen, movetime };
      return;
    }

    if (this.awaitingReadyBarrier) {
      this.pendingSearch = { fen, movetime };
      return;
    }

    if (this.isSearching) {
      this.pendingSearch = { fen, movetime };
      this.awaitingReadyBarrier = true;
      this.worker.postMessage('stop');
      this.worker.postMessage('isready');
      return;
    }

    this.startSearchImmediate(fen, movetime);
  }

  public stop() {
    this.pendingSearch = null;
    if (this.worker && this.isSearching && !this.awaitingReadyBarrier) {
      this.awaitingReadyBarrier = true;
      this.worker.postMessage('stop');
      this.worker.postMessage('isready');
    }
    this.isSearching = false;
  }

  public newGame() {
    this.stop();
    this.latestDepth = 0;
    this.latestCp = 0;
    this.latestMate = null;
    this.latestPv = [];
    this.pvCandidates.clear();
    if (this.worker && this.isReady) {
      this.worker.postMessage('ucinewgame');
    }
  }

  public getSource(): { source: EngineSource; label: string } {
    return { source: this.activeSource, label: this.activeLabel };
  }

  private terminateWorkerOnly() {
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // ignore termination errors
      }
      this.worker = null;
    }
  }

  public destroy() {
    this.destroyed = true;
    this.stop();
    this.terminateWorkerOnly();
  }
}

/**
 * Convert centipawns / mate into White's win-bar percentage [4..96] using Lichess-style sigmoid
 */
export function evalToWhitePercent(scoreCp: number | null, scoreMate: number | null): number {
  if (scoreMate !== null) {
    return scoreMate > 0 ? 98 : 2;
  }
  if (scoreCp === null) return 50;
  const clamped = Math.max(-1500, Math.min(1500, scoreCp));
  const winChance = 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * clamped)) - 1);
  return Math.max(4, Math.min(96, winChance));
}

/**
 * Format centipawn / mate into sleek display string: "+1.5", "-0.8", "M3", "-M2", "0.0"
 */
export function formatEvalScore(scoreCp: number | null, scoreMate: number | null): string {
  if (scoreMate !== null) {
    const abs = Math.abs(scoreMate);
    return scoreMate > 0 ? `M${abs}` : `-M${abs}`;
  }
  if (scoreCp === null) return '0.0';
  const pawns = scoreCp / 100;
  if (Math.abs(pawns) < 0.05) return '0.0';
  return `${pawns > 0 ? '+' : ''}${pawns.toFixed(1)}`;
}
