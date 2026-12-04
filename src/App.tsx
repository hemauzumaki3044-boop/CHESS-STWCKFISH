import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess, type Color, type Move, type PieceSymbol, type Square } from 'chess.js';
import {
  ArrowLeftRight,
  Brain,
  Camera,
  Crown,
  Flashlight,
  RefreshCw,
  RotateCcw,
  Square as StopIcon,
  Timer,
  Undo2,
  Volume2,
  VolumeX,
  Zap,
} from 'lucide-react';
import { CameraCalibrationModal } from './components/CameraCalibrationModal';
import { CameraMiniDock } from './components/CameraMiniDock';
import { ChessBoard } from './components/ChessBoard';
import { EvalBar } from './components/EvalBar';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PWAInstallButton } from './components/PWAInstallButton';
import {
  formatEvalScore,
  SPEED_MODES,
  StockfishService,
  type EngineAnalysis,
  type EngineSource,
  type SpeedMode,
} from './engine/stockfishService';
import {
  buildCalibration,
  computeFrameMotion,
  detectLegalMoveFromSamples,
  sampleBoardGrid,
  type BoardCalibration,
  type CropBox,
  type SquareSample,
} from './scanner/boardVision';
import { playMoveSound } from './utils/soundFx';

function getGameStatus(chess: Chess): string | null {
  if (chess.isCheckmate()) {
    const winner = chess.turn() === 'w' ? 'Black' : 'White';
    return `Checkmate · ${winner} wins`;
  }
  if (chess.isStalemate()) return 'Draw · Stalemate';
  if (chess.isThreefoldRepetition()) return 'Draw · Repetition';
  if (chess.isInsufficientMaterial()) return 'Draw · Insufficient material';
  if (chess.isDraw()) return 'Draw · 50-move rule';
  return null;
}

function uciToSan(fen: string, uci: string | null): string | null {
  if (!uci || uci.length < 4) return null;
  try {
    const clone = new Chess(fen);
    const move = clone.move({
      from: uci.slice(0, 2) as Square,
      to: uci.slice(2, 4) as Square,
      promotion: (uci[4] as PieceSymbol | undefined) ?? undefined,
    });
    return move ? move.san : null;
  } catch {
    return null;
  }
}

export default function App() {
  const chessRef = useRef<Chess>(new Chess());
  const engineRef = useRef<StockfishService | null>(null);
  const autoPlayTimerRef = useRef<number | null>(null);
  const suppressAutoPlayFenRef = useRef<string | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const [fen, setFen] = useState<string>(() => chessRef.current.fen());
  const [history, setHistory] = useState<Move[]>([]);
  const [playerSide, setPlayerSide] = useState<Color>('w');
  const [orientation, setOrientation] = useState<Color>('w');
  const [speedMode, setSpeedMode] = useState<SpeedMode>('bullet');
  const [autoPlay, setAutoPlay] = useState<boolean>(false);
  const [autoPromoteQueen, setAutoPromoteQueen] = useState<boolean>(true);
  const [muted, setMuted] = useState<boolean>(false);

  const [engineReady, setEngineReady] = useState<boolean>(false);
  const [engineLabel, setEngineLabel] = useState<string>('Stockfish 16');
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const [analysis, setAnalysis] = useState<EngineAnalysis | null>(null);
  const [evalSnapshot, setEvalSnapshot] = useState<{ cp: number | null; mate: number | null }>({
    cp: 20,
    mate: null,
  });

  const [boardSize, setBoardSize] = useState<number>(320);

  // Rear Camera Live Chessboard Scanner state & refs
  const [scanMode, setScanMode] = useState<'idle' | 'calibrating' | 'scanning'>('idle');
  const [mediaStream, setMediaStream] = useState<MediaStream | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [cropBox, setCropBox] = useState<CropBox>({ x: 0.14, y: 0.14, w: 0.72, h: 0.72 });
  const [lastSyncedSan, setLastSyncedSan] = useState<string | null>(null);
  const [torchSupported, setTorchSupported] = useState<boolean>(false);
  const [torchOn, setTorchOn] = useState<boolean>(false);
  const [resyncFlash, setResyncFlash] = useState<boolean>(false);

  const scannerVideoRef = useRef<HTMLVideoElement | null>(null);
  const scannerCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const resyncTimerRef = useRef<number | null>(null);
  const calibrationRef = useRef<BoardCalibration | null>(null);
  const prevFrameRef = useRef<Map<Square, SquareSample> | null>(null);
  const pendingMoveRef = useRef<{ uci: string; hits: number } | null>(null);
  const needsResyncRef = useRef<boolean>(false);

  // Measure the central board stage dynamically so board + eval bar never scroll or clip
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      // Reserve space for vertical EvalBar (28px + 10px gap) + tiny breathing room
      const availW = rect.width - 42;
      const availH = rect.height - 6;
      const next = Math.max(176, Math.floor(Math.min(availW, availH, 680)));
      setBoardSize(next);
    };

    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    window.addEventListener('resize', updateSize);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', updateSize);
    };
  }, []);

  // Initialize Stockfish Web Worker service with automatic fallback
  useEffect(() => {
    const service = new StockfishService({
      onReady: (_source: EngineSource, label: string) => {
        setEngineReady(true);
        setEngineLabel(label);
      },
      onAnalysis: (result: EngineAnalysis) => {
        // Ignore stale results if FEN already changed
        if (result.fen !== chessRef.current.fen()) return;
        setAnalysis(result);
        if (result.scoreCp !== null || result.scoreMate !== null) {
          setEvalSnapshot({ cp: result.scoreCp, mate: result.scoreMate });
        }
        if (result.isFinal) {
          setIsAnalyzing(false);
        }
      },
    });

    engineRef.current = service;

    return () => {
      if (autoPlayTimerRef.current) {
        window.clearTimeout(autoPlayTimerRef.current);
      }
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
      }
      service.destroy();
      engineRef.current = null;
    };
  }, []);

  const clearAutoPlayTimer = useCallback(() => {
    if (autoPlayTimerRef.current !== null) {
      window.clearTimeout(autoPlayTimerRef.current);
      autoPlayTimerRef.current = null;
    }
  }, []);

  const commitMove = useCallback(
    (from: Square, to: Square, promotion?: PieceSymbol, fromScanner = false): boolean => {
      clearAutoPlayTimer();
      suppressAutoPlayFenRef.current = null;

      try {
        const move = chessRef.current.move({
          from,
          to,
          promotion: promotion ?? (autoPromoteQueen ? 'q' : undefined),
        });
        if (!move) return false;

        const nextFen = chessRef.current.fen();
        setFen(nextFen);
        setHistory(chessRef.current.history({ verbose: true }));
        setAnalysis(null);

        // Keep live scanner baseline synced when the user manually overrides on the board
        if (!fromScanner) {
          needsResyncRef.current = true;
          pendingMoveRef.current = null;
        }

        if (chessRef.current.inCheck()) {
          playMoveSound('check', muted);
        } else if (move.captured) {
          playMoveSound('capture', muted);
        } else {
          playMoveSound('move', muted);
        }
        return true;
      } catch {
        return false;
      }
    },
    [autoPromoteQueen, muted, clearAutoPlayTimer]
  );

  // Stop rear camera stream and release all media tracks cleanly
  const stopCameraScan = useCallback(() => {
    const stream = mediaStreamRef.current;
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
    if (scannerVideoRef.current) {
      scannerVideoRef.current.srcObject = null;
    }
    if (resyncTimerRef.current) {
      window.clearTimeout(resyncTimerRef.current);
      resyncTimerRef.current = null;
    }
    calibrationRef.current = null;
    prevFrameRef.current = null;
    pendingMoveRef.current = null;
    needsResyncRef.current = false;
    setMediaStream(null);
    setScanError(null);
    setLastSyncedSan(null);
    setTorchSupported(false);
    setTorchOn(false);
    setResyncFlash(false);
    setScanMode('idle');
  }, []);

  // Request Rear Camera stream via getUserMedia
  const startCameraCapture = useCallback(async () => {
    setScanError(null);

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setScanError(
        'Camera access (getUserMedia) is not available in this browser context. Ensure HTTPS is enabled or continue with manual tap/drag play.'
      );
      setScanMode('calibrating');
      return;
    }

    try {
      // Stop any previous camera stream first
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });

      mediaStreamRef.current = stream;
      setMediaStream(stream);
      setTorchOn(false);
      setScanMode('calibrating');

      // Attach to hidden persistent video element for uninterrupted 4 FPS canvas sampling
      if (scannerVideoRef.current) {
        scannerVideoRef.current.srcObject = stream;
        scannerVideoRef.current.play().catch(() => {});
      }

      // Inspect hardware torch / flashlight capability
      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        try {
          const caps = videoTrack.getCapabilities?.() as
            | (MediaTrackCapabilities & { torch?: boolean })
            | undefined;
          setTorchSupported(Boolean(caps?.torch));
        } catch {
          setTorchSupported(false);
        }

        videoTrack.addEventListener('ended', () => {
          stopCameraScan();
        });
      } else {
        setTorchSupported(false);
      }
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setScanError(
          'Camera permission was denied. Allow camera access in your browser settings and tap "Retry Rear Camera".'
        );
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setScanError(
          'No rear camera was found on this device. You can continue using the instant tap/drag digital board.'
        );
      } else {
        setScanError(
          'Unable to start the rear camera. Please close any other app using the camera and try again.'
        );
      }
      setScanMode('calibrating');
    }
  }, [stopCameraScan]);

  // Toggle hardware Torch / Flash for low-light board scanning
  const handleToggleTorch = useCallback(async () => {
    const track = mediaStreamRef.current?.getVideoTracks()[0];
    if (!track || !torchSupported) return;
    const nextTorch = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: nextTorch } as MediaTrackConstraintSet],
      });
      setTorchOn(nextTorch);
      // Lighting changed — refresh board baseline automatically on next tick
      needsResyncRef.current = true;
    } catch {
      setTorchSupported(false);
      setTorchOn(false);
    }
  }, [torchSupported, torchOn]);

  // Lock 8x8 crop box, capture initial tile baseline, and start 250ms auto-sync
  const handleLockAndStart = useCallback(() => {
    const video = scannerVideoRef.current;
    const canvas = scannerCanvasRef.current;
    if (video && canvas && video.videoWidth > 0 && video.videoHeight > 0) {
      const initialSamples = sampleBoardGrid(video, canvas, cropBox, orientation);
      if (initialSamples) {
        calibrationRef.current = buildCalibration(chessRef.current, initialSamples, orientation);
        prevFrameRef.current = initialSamples;
      }
    }
    pendingMoveRef.current = null;
    needsResyncRef.current = false;
    setScanMode('scanning');
    playMoveSound('notify', muted);
  }, [cropBox, orientation, muted]);

  // Instant Re-Sync Board baseline when camera shakes or lighting shifts
  const handleResyncBoard = useCallback(() => {
    const video = scannerVideoRef.current;
    const canvas = scannerCanvasRef.current;
    if (video && canvas && video.videoWidth > 0 && video.videoHeight > 0) {
      const freshSamples = sampleBoardGrid(video, canvas, cropBox, orientation);
      if (freshSamples) {
        calibrationRef.current = buildCalibration(chessRef.current, freshSamples, orientation);
        prevFrameRef.current = freshSamples;
      }
    } else {
      needsResyncRef.current = true;
    }
    pendingMoveRef.current = null;
    setResyncFlash(true);
    if (resyncTimerRef.current) window.clearTimeout(resyncTimerRef.current);
    resyncTimerRef.current = window.setTimeout(() => setResyncFlash(false), 1200);
    playMoveSound('notify', muted);
  }, [cropBox, orientation, muted]);

  // Re-open 8x8 calibration modal over the active camera stream
  const handleOpenCalibration = useCallback(() => {
    if (!mediaStreamRef.current) {
      startCameraCapture();
      return;
    }
    pendingMoveRef.current = null;
    setScanMode('calibrating');
  }, [startCameraCapture]);

  const handleScanToggleClick = useCallback(() => {
    if (scanMode === 'idle') {
      startCameraCapture();
    } else {
      stopCameraScan();
    }
  }, [scanMode, startCameraCapture, stopCameraScan]);

  // Derived board & turn state
  const turn = chessRef.current.turn();
  const isMyTurn = turn === playerSide;
  const gameStatus = useMemo(() => {
    void fen;
    return getGameStatus(chessRef.current);
  }, [fen]);
  const isGameOver = gameStatus !== null;

  // Auto-Analysis Trigger:
  // Whenever it is the user's selected color's turn, immediately send FEN to Stockfish.
  // When it is the opponent's turn, stop search cleanly and wait for opponent move input.
  useEffect(() => {
    clearAutoPlayTimer();
    const service = engineRef.current;
    if (!service) return;

    if (isGameOver) {
      service.stop();
      setIsAnalyzing(false);
      setAnalysis(null);
      return;
    }

    if (isMyTurn) {
      setIsAnalyzing(true);
      service.analyze(fen, SPEED_MODES[speedMode].movetime);
    } else {
      service.stop();
      setIsAnalyzing(false);
      setAnalysis(null);
    }
  }, [fen, isMyTurn, isGameOver, speedMode, engineReady, clearAutoPlayTimer]);

  // Auto-Play My Move (200ms delay after Stockfish finalizes bestmove)
  useEffect(() => {
    clearAutoPlayTimer();
    if (
      !autoPlay ||
      !isMyTurn ||
      isGameOver ||
      !analysis ||
      !analysis.isFinal ||
      !analysis.from ||
      !analysis.to ||
      analysis.fen !== fen ||
      suppressAutoPlayFenRef.current === fen
    ) {
      return;
    }

    autoPlayTimerRef.current = window.setTimeout(() => {
      if (chessRef.current.fen() !== analysis.fen) return;
      if (chessRef.current.turn() !== playerSide) return;
      commitMove(
        analysis.from as Square,
        analysis.to as Square,
        (analysis.promotion as PieceSymbol | null) ?? undefined
      );
    }, 200);

    return clearAutoPlayTimer;
  }, [autoPlay, isMyTurn, isGameOver, analysis, fen, playerSide, commitMove, clearAutoPlayTimer]);

  // Real-time 250ms (4 FPS) hidden <canvas> board state detection loop
  useEffect(() => {
    if (scanMode !== 'scanning') return;

    const tick = () => {
      const video = scannerVideoRef.current;
      const canvas = scannerCanvasRef.current;
      if (!video || !canvas || video.readyState < 2 || video.videoWidth === 0) return;

      const samples = sampleBoardGrid(video, canvas, cropBox, orientation);
      if (!samples) return;

      // Re-calibrate immediately if first frame, orientation changed, or user manually overrode board
      if (
        !calibrationRef.current ||
        calibrationRef.current.orientation !== orientation ||
        needsResyncRef.current
      ) {
        calibrationRef.current = buildCalibration(chessRef.current, samples, orientation);
        prevFrameRef.current = samples;
        pendingMoveRef.current = null;
        needsResyncRef.current = false;
        return;
      }

      // Skip detection while a piece is mid-slide / being dragged on the captured screen
      const prev = prevFrameRef.current;
      prevFrameRef.current = samples;
      const frameMotion = prev ? computeFrameMotion(prev, samples) : 0;
      if (frameMotion > 18) {
        pendingMoveRef.current = null;
        return;
      }

      if (chessRef.current.isGameOver()) return;

      const detected = detectLegalMoveFromSamples(
        chessRef.current,
        samples,
        calibrationRef.current,
        autoPromoteQueen
      );

      if (!detected) {
        pendingMoveRef.current = null;
        return;
      }

      const uci = `${detected.move.from}${detected.move.to}${detected.move.promotion ?? ''}`;
      const pending = pendingMoveRef.current;

      // Require 2 consecutive stable 250ms samples (or ultra-high confidence on a completely still frame)
      const confirmed =
        (pending && pending.uci === uci && pending.hits >= 1) ||
        (detected.confidence >= 0.88 && frameMotion < 6);

      if (!confirmed) {
        pendingMoveRef.current = {
          uci,
          hits: pending && pending.uci === uci ? pending.hits + 1 : 1,
        };
        return;
      }

      pendingMoveRef.current = null;

      // Commit the detected legal move to local chess.js
      const applied = commitMove(
        detected.move.from as Square,
        detected.move.to as Square,
        (detected.move.promotion as PieceSymbol | undefined) ?? undefined,
        true
      );

      if (applied) {
        setLastSyncedSan(detected.move.san);
        // Update reference board snapshot immediately so we don't re-trigger on the same move
        calibrationRef.current = buildCalibration(chessRef.current, samples, orientation);

        // Instant Stockfish 16 trigger as soon as it becomes the user's selected turn
        if (chessRef.current.turn() === playerSide && !chessRef.current.isGameOver()) {
          setIsAnalyzing(true);
          engineRef.current?.analyze(chessRef.current.fen(), SPEED_MODES[speedMode].movetime);
        }
      }
    };

    const intervalId = window.setInterval(tick, 250);
    return () => window.clearInterval(intervalId);
  }, [scanMode, cropBox, orientation, autoPromoteQueen, playerSide, speedMode, commitMove]);

  // Actions
  const handleSelectSide = useCallback(
    (side: Color) => {
      clearAutoPlayTimer();
      suppressAutoPlayFenRef.current = null;
      needsResyncRef.current = true;
      setPlayerSide(side);
      setOrientation(side);
    },
    [clearAutoPlayTimer]
  );

  const handleUndo = useCallback(() => {
    clearAutoPlayTimer();
    const undone = chessRef.current.undo();
    if (!undone) return;
    const prevFen = chessRef.current.fen();
    // Prevent auto-play from immediately re-playing the move the user just undid
    suppressAutoPlayFenRef.current = prevFen;
    needsResyncRef.current = true;
    setFen(prevFen);
    setHistory(chessRef.current.history({ verbose: true }));
    setAnalysis(null);
    playMoveSound('notify', muted);
  }, [clearAutoPlayTimer, muted]);

  const handleReset = useCallback(() => {
    clearAutoPlayTimer();
    suppressAutoPlayFenRef.current = null;
    needsResyncRef.current = true;
    chessRef.current.reset();
    engineRef.current?.newGame();
    setFen(chessRef.current.fen());
    setHistory([]);
    setAnalysis(null);
    setLastSyncedSan(null);
    setEvalSnapshot({ cp: 20, mate: null });
    playMoveSound('notify', muted);
  }, [clearAutoPlayTimer, muted]);

  const handleFlip = useCallback(() => {
    needsResyncRef.current = true;
    setOrientation((prev) => (prev === 'w' ? 'b' : 'w'));
  }, []);

  const handleApplyBestMove = useCallback(() => {
    if (!analysis?.from || !analysis?.to || !isMyTurn || isGameOver) return;
    commitMove(
      analysis.from as Square,
      analysis.to as Square,
      (analysis.promotion as PieceSymbol | null) ?? undefined
    );
  }, [analysis, isMyTurn, isGameOver, commitMove]);

  const lastMove = history.length > 0 ? history[history.length - 1] : null;
  const activeBestFrom = isMyTurn && !isGameOver ? analysis?.from ?? null : null;
  const activeBestTo = isMyTurn && !isGameOver ? analysis?.to ?? null : null;

  const bestMoveFormatted =
    activeBestFrom && activeBestTo
      ? `${activeBestFrom.toUpperCase()} ➔ ${activeBestTo.toUpperCase()}`
      : null;

  const bestMoveSan = useMemo(
    () => (activeBestFrom && activeBestTo ? uciToSan(fen, analysis?.bestMove ?? null) : null),
    [fen, analysis?.bestMove, activeBestFrom, activeBestTo]
  );

  const evalFormatted = formatEvalScore(evalSnapshot.cp, evalSnapshot.mate);
  const depthText = analysis?.depth ? `D${analysis.depth}` : isAnalyzing ? '...' : '—';

  // Pair moves for desktop compact move list
  const movePairs = useMemo(() => {
    const pairs: { num: number; white: string; black?: string }[] = [];
    for (let i = 0; i < history.length; i += 2) {
      pairs.push({
        num: Math.floor(i / 2) + 1,
        white: history[i].san,
        black: history[i + 1]?.san,
      });
    }
    return pairs;
  }, [history]);

  return (
    <div className="h-[100dvh] w-full overflow-hidden bg-[#0B0F19] text-slate-100 flex flex-col">
      {/* Compact Top Bar: Wordmark — 3 Speed Modes — Install App */}
      <header className="split-compact-header shrink-0 h-12 px-2.5 sm:px-5 border-b border-slate-800/80 bg-[#0E1422] flex items-center justify-between gap-2 sm:gap-4">
        {/* Brand */}
        <div className="flex items-center gap-2 min-w-0 shrink-0">
          <svg
            viewBox="0 0 32 32"
            className="w-6 h-6 shrink-0"
            aria-hidden="true"
          >
            <rect width="32" height="32" rx="8" fill="#10B981" fillOpacity="0.16" stroke="#10B981" strokeOpacity="0.45" />
            <path
              d="M17.2 7.5c4.7.5 7.4 3.8 7.1 13.5H10.5c0-4.4 4.5-3.2 3.6-10-.5-.1-1.3.8-2.1 1.3-.9.5-1.4.2-1.8-.6-.4-.9 1.7-3.4 3.3-4.2.5-.3.8-.9 1-1.6.7.2 1.4.9 1.6 1.6h1.1z"
              fill="#34D399"
            />
            <rect x="9.5" y="22.5" width="15" height="2.4" rx="1.2" fill="#10B981" />
          </svg>
          <span className="hidden sm:inline font-semibold tracking-tight text-sm sm:text-base text-slate-100 whitespace-nowrap">
            SF16 <span className="text-emerald-400">Bullet</span>
          </span>
        </div>

        {/* 3 Instant Speed Modes */}
        <div
          className="flex items-center bg-[#0B0F19] border border-slate-800 rounded-lg p-0.5 gap-0.5 shrink-0"
          role="group"
          aria-label="Engine analysis speed mode"
        >
          {(['bullet', 'blitz', 'deep'] as SpeedMode[]).map((mode) => {
            const active = speedMode === mode;
            const cfg = SPEED_MODES[mode];
            const Icon = mode === 'bullet' ? Zap : mode === 'blitz' ? Timer : Brain;
            return (
              <button
                key={mode}
                type="button"
                onClick={() => setSpeedMode(mode)}
                aria-pressed={active}
                className={`flex items-center gap-1 px-2 sm:px-2.5 py-1.5 rounded-md text-[11px] sm:text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-emerald-400 ${
                  active
                    ? 'bg-emerald-500 text-[#0B0F19] font-semibold'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                <Icon className="w-3 h-3 sm:w-3.5 sm:h-3.5 shrink-0" aria-hidden="true" />
                <span>{cfg.label}</span>
                <span
                  className={`hidden sm:inline font-mono tabular-nums text-[10px] ${
                    active ? 'text-[#0B0F19]/80' : 'text-slate-500'
                  }`}
                >
                  {cfg.shortLabel}
                </span>
              </button>
            );
          })}
        </div>

        {/* Right Controls: Prominent Camera Scan Toggle + Install App + Mute */}
        <div className="flex items-center gap-1.5 shrink-0">
          {scanMode === 'scanning' ? (
            <div className="flex items-center gap-1 bg-emerald-500/15 border border-emerald-500/50 rounded-lg px-1.5 py-0.5 shrink-0">
              <span className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-300 px-1 whitespace-nowrap">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">Camera Live</span>
                <span className="sm:hidden">Live</span>
              </span>
              <button
                type="button"
                onClick={handleResyncBoard}
                className="flex items-center gap-1 px-1.5 py-1 min-h-[28px] rounded-md bg-[#0B0F19]/80 hover:bg-[#151C2C] text-[11px] font-medium text-slate-200 transition-colors whitespace-nowrap shrink-0"
                title="Re-Sync Board Baseline"
                aria-label="Re-Sync camera board baseline"
              >
                <RefreshCw className="w-3 h-3 text-emerald-400" aria-hidden="true" />
                <span className="hidden md:inline">Re-Sync</span>
              </button>
              <button
                type="button"
                onClick={stopCameraScan}
                className="flex items-center gap-1 px-1.5 py-1 min-h-[28px] rounded-md bg-rose-500/20 hover:bg-rose-500/35 text-[11px] font-semibold text-rose-300 transition-colors whitespace-nowrap shrink-0"
                title="Stop Camera Scan"
                aria-label="Stop camera scan"
              >
                <StopIcon className="w-2.5 h-2.5 fill-current" aria-hidden="true" />
                <span>Stop</span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleScanToggleClick}
              className="flex items-center gap-1.5 rounded-lg bg-[#151C2C] hover:bg-[#1E293B] active:scale-[0.98] border border-emerald-500/45 px-2.5 py-1.5 min-h-[34px] text-[11px] sm:text-xs font-semibold text-emerald-300 transition-all whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-emerald-400"
              title="Auto-Scan chessboard using rear camera"
            >
              <Camera className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
              <span>Camera Scan</span>
            </button>
          )}
          <PWAInstallButton />
          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            className="min-w-[34px] min-h-[34px] rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-100 hover:bg-slate-800/70 transition-colors shrink-0"
            aria-label={muted ? 'Unmute move sounds' : 'Mute move sounds'}
            title={muted ? 'Unmute sounds' : 'Mute sounds'}
          >
            {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
          </button>
        </div>
      </header>

      {/* Main Content Area: Zero-Scroll Mobile Stack / Desktop 2-Column Cockpit */}
      <main className="flex-1 min-h-0 w-full max-w-6xl mx-auto flex flex-col lg:grid lg:grid-cols-[minmax(0,1fr)_356px] lg:gap-6 px-2.5 sm:px-5 lg:py-4 overflow-hidden">
        {/* LEFT / PRIMARY COLUMN: Mobile HUD + Chessboard Stage + Mobile Bottom Bar */}
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {/* Mobile & Split-Screen Compact Best Move + Side Selection HUD (hidden on desktop where right panel shows it) */}
          <div className="split-compact-hud lg:hidden shrink-0 py-1.5 flex items-center justify-between gap-2 border-b border-slate-800/60">
            {/* Best Move Readout (tappable to play move immediately) */}
            <button
              type="button"
              onClick={handleApplyBestMove}
              disabled={!bestMoveFormatted}
              className="flex flex-col items-start text-left min-w-0 disabled:cursor-default group"
              title={bestMoveFormatted ? 'Tap to play best move' : undefined}
            >
              <div className="flex items-baseline gap-2">
                {gameStatus ? (
                  <span className="text-sm font-semibold text-amber-400 truncate">{gameStatus}</span>
                ) : bestMoveFormatted ? (
                  <>
                    <span className="font-mono tabular-nums text-lg sm:text-xl font-bold tracking-tight text-emerald-400 group-active:text-emerald-300 leading-none">
                      {bestMoveFormatted}
                    </span>
                    {bestMoveSan && (
                      <span className="font-mono text-xs font-semibold text-slate-300 leading-none">
                        {bestMoveSan}
                      </span>
                    )}
                  </>
                ) : isMyTurn ? (
                  <span className="font-mono text-sm sm:text-base font-semibold text-emerald-300/80 leading-none">
                    {engineReady ? 'Calculating…' : 'Loading Engine…'}
                  </span>
                ) : (
                  <span className="text-xs sm:text-sm font-medium text-slate-300 leading-none">
                    Opponent&apos;s move
                  </span>
                )}
              </div>

              {/* Quiet unboxed metadata strip (no pills) */}
              <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-400 font-mono tabular-nums leading-none">
                <span>Eval {evalFormatted}</span>
                <span aria-hidden="true">·</span>
                <span>Depth {depthText}</span>
                <span aria-hidden="true">·</span>
                <span className="font-sans text-slate-500 truncate">
                  {scanMode === 'scanning'
                    ? lastSyncedSan
                      ? `Synced ${lastSyncedSan}`
                      : 'Auto-sync active'
                    : isMyTurn
                    ? 'Tap move or play'
                    : 'Input opponent move'}
                </span>
              </div>
            </button>

            {/* Side Selector (Play as White / Play as Black) */}
            <div
              className="flex items-center bg-[#111827] border border-slate-800 rounded-lg p-0.5 shrink-0"
              role="group"
              aria-label="Choose your side"
            >
              <button
                type="button"
                onClick={() => handleSelectSide('w')}
                aria-pressed={playerSide === 'w'}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 min-h-[34px] rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  playerSide === 'w'
                    ? 'bg-slate-100 text-[#0B0F19]'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <span className="w-2.5 h-2.5 rounded-xs bg-white border border-slate-400 shrink-0" aria-hidden="true" />
                <span>White</span>
              </button>
              <button
                type="button"
                onClick={() => handleSelectSide('b')}
                aria-pressed={playerSide === 'b'}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 min-h-[34px] rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  playerSide === 'b'
                    ? 'bg-emerald-500 text-[#0B0F19]'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <span className="w-2.5 h-2.5 rounded-xs bg-[#0B0F19] border border-slate-400 shrink-0" aria-hidden="true" />
                <span>Black</span>
              </button>
            </div>
          </div>

          {/* Compact 160px Docked Rear-Camera Mini-Preview (visible on top when locked & scanning) */}
          {scanMode === 'scanning' && (
            <CameraMiniDock
              stream={mediaStream}
              crop={cropBox}
              lastSyncedSan={lastSyncedSan}
              resyncFlash={resyncFlash}
              torchSupported={torchSupported}
              torchOn={torchOn}
              onResyncBoard={handleResyncBoard}
              onAdjustGrid={handleOpenCalibration}
              onToggleTorch={handleToggleTorch}
              onStopCamera={stopCameraScan}
            />
          )}

          {/* Center Dynamic Chessboard Stage (Auto-fits remaining height & width) */}
          <div
            ref={stageRef}
            className="flex-1 min-h-0 w-full flex items-center justify-center py-1.5"
          >
            <div className="flex items-center justify-center gap-2 sm:gap-2.5">
              <EvalBar
                scoreCp={evalSnapshot.cp}
                scoreMate={evalSnapshot.mate}
                orientation={orientation}
                height={boardSize}
              />
              <ChessBoard
                chess={chessRef.current}
                fen={fen}
                orientation={orientation}
                boardSize={boardSize}
                bestMoveFrom={activeBestFrom}
                bestMoveTo={activeBestTo}
                lastMoveFrom={lastMove?.from ?? null}
                lastMoveTo={lastMove?.to ?? null}
                autoPromoteQueen={autoPromoteQueen}
                onMove={commitMove}
              />
            </div>
          </div>

          {/* Mobile & Split-Screen Compact Bottom Action Bar (Thumb Zone) */}
          <div className="split-compact-footer lg:hidden shrink-0 h-13 pb-safe border-t border-slate-800/80 flex items-center justify-between gap-1.5 pt-1">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleUndo}
                disabled={history.length === 0}
                className="flex items-center justify-center gap-1 px-2.5 min-h-[40px] rounded-lg bg-[#111827] hover:bg-[#1A2234] active:scale-[0.97] border border-slate-800 text-xs font-medium text-slate-200 disabled:opacity-40 transition-all whitespace-nowrap shrink-0"
                aria-label="Undo move"
              >
                <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden xs:inline sm:inline">Undo</span>
              </button>
              <button
                type="button"
                onClick={handleReset}
                className="flex items-center justify-center gap-1 px-2.5 min-h-[40px] rounded-lg bg-[#111827] hover:bg-[#1A2234] active:scale-[0.97] border border-slate-800 text-xs font-medium text-slate-200 transition-all whitespace-nowrap shrink-0"
                aria-label="Reset game"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden xs:inline sm:inline">Reset</span>
              </button>
              <button
                type="button"
                onClick={handleFlip}
                className="flex items-center justify-center gap-1 px-2.5 min-h-[40px] rounded-lg bg-[#111827] hover:bg-[#1A2234] active:scale-[0.97] border border-slate-800 text-xs font-medium text-slate-200 transition-all whitespace-nowrap shrink-0"
                aria-label="Flip board"
              >
                <ArrowLeftRight className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Flip</span>
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              {/* Quick Auto-Promote Queen Toggle */}
              <button
                type="button"
                onClick={() => setAutoPromoteQueen((v) => !v)}
                aria-pressed={autoPromoteQueen}
                title="Auto-promote pawns to Queen"
                className={`flex items-center gap-1 px-2 min-h-[40px] rounded-lg border text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  autoPromoteQueen
                    ? 'bg-[#151C2C] border-emerald-500/45 text-emerald-400'
                    : 'bg-[#111827] border-slate-800 text-slate-400'
                }`}
              >
                <Crown className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Auto-Q</span>
              </button>

              {/* Auto-Play My Move Toggle Switch */}
              <button
                type="button"
                role="switch"
                aria-checked={autoPlay}
                onClick={() => setAutoPlay((v) => !v)}
                className={`flex items-center gap-2 px-2.5 min-h-[40px] rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  autoPlay
                    ? 'bg-emerald-500/15 border-emerald-500/60 text-emerald-300'
                    : 'bg-[#111827] border-slate-800 text-slate-300'
                }`}
              >
                <span>Auto-Play</span>
                <span
                  className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
                    autoPlay ? 'bg-emerald-500' : 'bg-slate-700'
                  }`}
                >
                  <span
                    className={`inline-block h-3 w-3 rounded-full bg-white transition-transform ${
                      autoPlay ? 'translate-x-3.5' : 'translate-x-0.5'
                    }`}
                  />
                </span>
              </button>
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN (Desktop >= 1024px): Clean Single-Elevation Tactical Cockpit */}
        <aside className="hidden lg:flex flex-col min-h-0 bg-[#111827] border border-slate-800/90 rounded-2xl overflow-hidden">
          {/* Best Move Hero Readout */}
          <div className="p-5 border-b border-slate-800/80">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>{isMyTurn ? 'Best move recommendation' : 'Waiting for opponent'}</span>
              <span className="font-mono tabular-nums text-slate-400">{engineLabel}</span>
            </div>

            <div className="mt-2.5 flex items-baseline justify-between gap-3">
              {gameStatus ? (
                <div className="text-lg font-semibold text-amber-400">{gameStatus}</div>
              ) : bestMoveFormatted ? (
                <button
                  type="button"
                  onClick={handleApplyBestMove}
                  className="text-left group focus-visible:outline-2 focus-visible:outline-emerald-400 rounded-md"
                  title="Click to play best move on board"
                >
                  <span className="font-mono tabular-nums text-3xl font-bold tracking-tight text-emerald-400 group-hover:text-emerald-300 transition-colors">
                    {bestMoveFormatted}
                  </span>
                  {bestMoveSan && (
                    <span className="ml-2.5 font-mono text-base font-semibold text-slate-300">
                      {bestMoveSan}
                    </span>
                  )}
                </button>
              ) : isMyTurn ? (
                <span className="font-mono text-xl font-semibold text-emerald-300/80">
                  {engineReady ? 'Calculating…' : 'Initializing…'}
                </span>
              ) : (
                <span className="text-lg font-medium text-slate-300">
                  Enter opponent&apos;s move
                </span>
              )}
            </div>

            <div className="mt-3 flex items-center gap-2 text-xs font-mono tabular-nums text-slate-400">
              <span>Eval {evalFormatted}</span>
              <span aria-hidden="true">·</span>
              <span>Depth {depthText}</span>
              <span aria-hidden="true">·</span>
              <span>{SPEED_MODES[speedMode].movetime}ms budget</span>
            </div>

            {scanMode === 'scanning' && (
              <div className="mt-3 pt-3 border-t border-slate-800/70 flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 text-emerald-300 font-medium min-w-0">
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" aria-hidden="true" />
                  <span className="truncate">
                    {resyncFlash
                      ? 'Board Re-Synced'
                      : `Camera Live${lastSyncedSan ? ` · Last: ${lastSyncedSan}` : ''}`}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {torchSupported && (
                    <button
                      type="button"
                      onClick={handleToggleTorch}
                      aria-pressed={torchOn}
                      className={`p-1.5 rounded-md border transition-colors ${
                        torchOn
                          ? 'bg-amber-400/20 border-amber-400/60 text-amber-300'
                          : 'bg-[#0B0F19] border-slate-700/80 text-slate-300 hover:text-slate-100'
                      }`}
                      title="Toggle camera torch"
                      aria-label="Toggle camera torch"
                    >
                      <Flashlight className="w-3 h-3" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleResyncBoard}
                    className="px-2 py-1 rounded-md bg-[#0B0F19] hover:bg-slate-800 border border-slate-700/80 text-[11px] font-medium text-slate-200 transition-colors whitespace-nowrap"
                  >
                    Re-Sync Board
                  </button>
                  <button
                    type="button"
                    onClick={handleOpenCalibration}
                    className="px-2 py-1 rounded-md bg-[#0B0F19] hover:bg-slate-800 border border-slate-700/80 text-[11px] font-medium text-emerald-300 transition-colors whitespace-nowrap"
                  >
                    Grid
                  </button>
                  <button
                    type="button"
                    onClick={stopCameraScan}
                    className="px-2 py-1 rounded-md bg-rose-500/15 hover:bg-rose-500/30 border border-rose-500/40 text-[11px] font-semibold text-rose-300 transition-colors whitespace-nowrap"
                  >
                    Stop
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Side Selection: Play as White / Play as Black */}
          <div className="p-5 border-b border-slate-800/80">
            <div className="text-xs font-medium text-slate-400 mb-2.5">Play as</div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => handleSelectSide('w')}
                aria-pressed={playerSide === 'w'}
                className={`flex items-center justify-center gap-2 py-2.5 px-3 min-h-[44px] rounded-xl text-sm font-semibold border transition-all whitespace-nowrap ${
                  playerSide === 'w'
                    ? 'bg-slate-100 text-[#0B0F19] border-slate-100'
                    : 'bg-[#0B0F19] text-slate-300 border-slate-800 hover:border-slate-700'
                }`}
              >
                <span className="w-3 h-3 rounded-xs bg-white border border-slate-400 shrink-0" aria-hidden="true" />
                <span>Play as White</span>
              </button>
              <button
                type="button"
                onClick={() => handleSelectSide('b')}
                aria-pressed={playerSide === 'b'}
                className={`flex items-center justify-center gap-2 py-2.5 px-3 min-h-[44px] rounded-xl text-sm font-semibold border transition-all whitespace-nowrap ${
                  playerSide === 'b'
                    ? 'bg-emerald-500 text-[#0B0F19] border-emerald-500'
                    : 'bg-[#0B0F19] text-slate-300 border-slate-800 hover:border-slate-700'
                }`}
              >
                <span className="w-3 h-3 rounded-xs bg-[#0B0F19] border border-slate-400 shrink-0" aria-hidden="true" />
                <span>Play as Black</span>
              </button>
            </div>
          </div>

          {/* Quick Actions & Automation Toggles */}
          <div className="p-5 border-b border-slate-800/80 space-y-3.5">
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={handleUndo}
                disabled={history.length === 0}
                className="flex items-center justify-center gap-1.5 py-2.5 px-2 min-h-[42px] rounded-xl bg-[#0B0F19] hover:bg-slate-800/80 border border-slate-800 text-xs font-semibold text-slate-200 disabled:opacity-40 transition-colors whitespace-nowrap"
              >
                <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Undo</span>
              </button>
              <button
                type="button"
                onClick={handleReset}
                className="flex items-center justify-center gap-1.5 py-2.5 px-2 min-h-[42px] rounded-xl bg-[#0B0F19] hover:bg-slate-800/80 border border-slate-800 text-xs font-semibold text-slate-200 transition-colors whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Reset</span>
              </button>
              <button
                type="button"
                onClick={handleFlip}
                className="flex items-center justify-center gap-1.5 py-2.5 px-2 min-h-[42px] rounded-xl bg-[#0B0F19] hover:bg-slate-800/80 border border-slate-800 text-xs font-semibold text-slate-200 transition-colors whitespace-nowrap"
              >
                <ArrowLeftRight className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Flip Board</span>
              </button>
            </div>

            {/* Auto-Play My Move Switch */}
            <div className="flex items-center justify-between py-1">
              <div className="min-w-0 pr-3">
                <div className="text-sm font-medium text-slate-100">Auto-Play My Move</div>
                <div className="text-xs text-slate-400">Execute best move after 200ms</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={autoPlay}
                aria-label="Auto-Play My Move"
                onClick={() => setAutoPlay((v) => !v)}
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-emerald-400 ${
                  autoPlay ? 'bg-emerald-500' : 'bg-slate-700'
                }`}
              >
                <span
                  className={`inline-block h-4.5 w-4.5 rounded-full bg-white transition-transform ${
                    autoPlay ? 'translate-x-5.5' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            {/* Auto-Promote Queen Switch */}
            <div className="flex items-center justify-between py-1">
              <div className="min-w-0 pr-3">
                <div className="text-sm font-medium text-slate-100">Auto-Promote to Queen</div>
                <div className="text-xs text-slate-400">Instant promotion without prompt</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={autoPromoteQueen}
                aria-label="Auto-Promote to Queen"
                onClick={() => setAutoPromoteQueen((v) => !v)}
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-emerald-400 ${
                  autoPromoteQueen ? 'bg-emerald-500' : 'bg-slate-700'
                }`}
              >
                <span
                  className={`inline-block h-4.5 w-4.5 rounded-full bg-white transition-transform ${
                    autoPromoteQueen ? 'translate-x-5.5' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>
          </div>

          {/* Compact Internal Move History List */}
          <div className="flex-1 min-h-0 flex flex-col p-5 overflow-hidden">
            <div className="flex items-center justify-between text-xs text-slate-400 mb-2">
              <span className="font-medium">Move History</span>
              <span className="font-mono tabular-nums">{history.length} plies</span>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto move-list-scroll pr-1">
              {movePairs.length === 0 ? (
                <p className="text-xs text-slate-500 py-2">
                  Tap or drag any piece on the board to begin.
                </p>
              ) : (
                <div className="space-y-1 font-mono tabular-nums text-xs">
                  {movePairs.map((pair) => (
                    <div
                      key={pair.num}
                      className="grid grid-cols-[2.25rem_1fr_1fr] items-center py-1 px-2 rounded-md odd:bg-[#0B0F19]/50"
                    >
                      <span className="text-slate-500">{pair.num}.</span>
                      <span className="text-slate-100 font-medium">{pair.white}</span>
                      <span className="text-slate-300">{pair.black ?? ''}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </aside>
      </main>

      {/* Persistent off-screen video + canvas for low-CPU 4 FPS (250ms) live board analysis */}
      <video
        ref={scannerVideoRef}
        muted
        playsInline
        autoPlay
        className="fixed -left-[9999px] top-0 w-px h-px opacity-0 pointer-events-none"
        aria-hidden="true"
      />
      <canvas ref={scannerCanvasRef} className="hidden" aria-hidden="true" />

      {/* Rear Camera 8x8 Board Alignment Modal */}
      {scanMode === 'calibrating' && (
        <CameraCalibrationModal
          stream={mediaStream}
          crop={cropBox}
          orientation={orientation}
          torchSupported={torchSupported}
          torchOn={torchOn}
          errorMessage={scanError}
          onChangeCrop={setCropBox}
          onToggleTorch={handleToggleTorch}
          onLockAndStart={handleLockAndStart}
          onCancel={stopCameraScan}
          onRetryCapture={startCameraCapture}
        />
      )}

      <OfflineIndicator />
    </div>
  );
}
