export type SpeedMode = 'bullet' | 'blitz' | 'deep';

export const SPEED_MODES: Record<SpeedMode, { label: string; movetime: number; shortLabel: string }> = {
  bullet: { label: 'Bullet', movetime: 150, shortLabel: '150ms' },
  blitz: { label: 'Blitz', movetime: 500, shortLabel: '500ms' },
  deep: { label: 'Deep', movetime: 1500, shortLabel: '1.5s' },
};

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

  private pendingSearch: { fen: string; movetime: number } | null = null;
  private currentFen = '';
  private currentTurn: 'w' | 'b' = 'w';
  private isSearching = false;
  private awaitingReadyBarrier = false;

  // Latest partial info for the current search
  private latestDepth = 0;
  private latestCp: number | null = null;
  private latestMate: number | null = null;
  private latestPv: string[] = [];

  constructor(callbacks: StockfishCallbacks) {
    this.callbacks = callbacks;
    this.bootTier(0);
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

  private handleEngineLine(line: string) {
    if (this.awaitingReadyBarrier) {
      if (line === 'readyok') {
        this.awaitingReadyBarrier = false;
        this.isSearching = false;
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
      const cpMatch = line.match(/\bscore\s+cp\s+(-?\d+)/);
      const mateMatch = line.match(/\bscore\s+mate\s+(-?\d+)/);
      const pvMatch = line.match(/\bpv\s+([a-h][1-8][a-h][1-8][qrbn]?(?:\s+[a-h][1-8][a-h][1-8][qrbn]?)*)/);

      if (!depthMatch && !cpMatch && !mateMatch && !pvMatch) return;

      const sign = this.currentTurn === 'w' ? 1 : -1;

      if (depthMatch) {
        this.latestDepth = parseInt(depthMatch[1], 10);
      }
      if (mateMatch) {
        this.latestMate = parseInt(mateMatch[1], 10) * sign;
        this.latestCp = null;
      } else if (cpMatch) {
        this.latestCp = parseInt(cpMatch[1], 10) * sign;
        this.latestMate = null;
      }
      if (pvMatch) {
        this.latestPv = pvMatch[1].trim().split(/\s+/);
      }

      const candidate = this.latestPv[0] ?? null;
      if (candidate && candidate.length >= 4) {
        this.emitAnalysis(candidate, false);
      }
    } else if (line.startsWith('bestmove ')) {
      const parts = line.split(/\s+/);
      const bm = parts[1];
      this.isSearching = false;

      if (bm && bm !== '(none)' && bm !== '0000' && bm.length >= 4) {
        this.emitAnalysis(bm, true);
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

  private emitAnalysis(uciMove: string, isFinal: boolean) {
    this.callbacks.onAnalysis?.({
      fen: this.currentFen,
      bestMove: uciMove,
      from: uciMove.slice(0, 2),
      to: uciMove.slice(2, 4),
      promotion: uciMove.length > 4 ? uciMove[4] : null,
      depth: Math.max(1, this.latestDepth),
      scoreCp: this.latestCp,
      scoreMate: this.latestMate,
      pv: this.latestPv.length > 0 ? this.latestPv : [uciMove],
      isFinal,
    });
  }

  private startSearchImmediate(fen: string, movetime: number) {
    if (!this.worker || !this.isReady) return;
    this.currentFen = fen;
    this.currentTurn = fen.split(' ')[1] === 'b' ? 'b' : 'w';
    this.latestDepth = 0;
    this.latestPv = [];
    this.isSearching = true;
    this.worker.postMessage(`position fen ${fen}`);
    this.worker.postMessage(`go movetime ${movetime}`);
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
