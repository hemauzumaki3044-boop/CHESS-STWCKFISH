/* Local offline fallback UCI chess engine (Iterative Deepening Alpha-Beta + Quiescence + PST) */
/* Ensures zero-error instant analysis even offline before CDN assets are cached */
(function () {
  var PIECE_VAL = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 20000 };
  var PST = {
    p: [
       0,  0,  0,  0,  0,  0,  0,  0,
      50, 50, 50, 50, 50, 50, 50, 50,
      10, 10, 20, 30, 30, 20, 10, 10,
       5,  5, 10, 27, 27, 10,  5,  5,
       0,  0,  0, 24, 24,  0,  0,  0,
       5, -5,-10,  0,  0,-10, -5,  5,
       5, 10, 10,-22,-22, 10, 10,  5,
       0,  0,  0,  0,  0,  0,  0,  0
    ],
    n: [
     -50,-40,-30,-30,-30,-30,-40,-50,
     -40,-20,  0,  0,  0,  0,-20,-40,
     -30,  0, 10, 15, 15, 10,  0,-30,
     -30,  5, 15, 20, 20, 15,  5,-30,
     -30,  0, 15, 20, 20, 15,  0,-30,
     -30,  5, 10, 15, 15, 10,  5,-30,
     -40,-20,  0,  5,  5,  0,-20,-40,
     -50,-40,-30,-30,-30,-30,-40,-50
    ],
    b: [
     -20,-10,-10,-10,-10,-10,-10,-20,
     -10,  0,  0,  0,  0,  0,  0,-10,
     -10,  0,  8, 10, 10,  8,  0,-10,
     -10,  5,  5, 10, 10,  5,  5,-10,
     -10,  0, 10, 10, 10, 10,  0,-10,
     -10, 10, 10, 10, 10, 10, 10,-10,
     -10,  5,  0,  0,  0,  0,  5,-10,
     -20,-10,-10,-10,-10,-10,-10,-20
    ],
    r: [
       0,  0,  0,  0,  0,  0,  0,  0,
       5, 10, 10, 10, 10, 10, 10,  5,
      -5,  0,  0,  0,  0,  0,  0, -5,
      -5,  0,  0,  0,  0,  0,  0, -5,
      -5,  0,  0,  0,  0,  0,  0, -5,
      -5,  0,  0,  0,  0,  0,  0, -5,
      -5,  0,  0,  0,  0,  0,  0, -5,
       0,  0,  0,  5,  5,  0,  0,  0
    ],
    q: [
     -20,-10,-10, -5, -5,-10,-10,-20,
     -10,  0,  0,  0,  0,  0,  0,-10,
     -10,  0,  5,  5,  5,  5,  0,-10,
      -5,  0,  5,  5,  5,  5,  0, -5,
       0,  0,  5,  5,  5,  5,  0, -5,
     -10,  5,  5,  5,  5,  5,  0,-10,
     -10,  0,  5,  0,  0,  0,  0,-10,
     -20,-10,-10, -5, -5,-10,-10,-20
    ],
    k: [
     -30,-40,-40,-50,-50,-40,-40,-30,
     -30,-40,-40,-50,-50,-40,-40,-30,
     -30,-40,-40,-50,-50,-40,-40,-30,
     -30,-40,-40,-50,-50,-40,-40,-30,
     -20,-30,-30,-40,-40,-30,-30,-20,
     -10,-20,-20,-20,-20,-20,-20,-10,
      20, 20,  0,  0,  0,  0, 20, 20,
      20, 30, 10,  0,  0, 10, 30, 20
    ]
  };

  var FILES = 'abcdefgh';
  function sqToAlgebraic(idx) {
    var r = 8 - (idx >> 3);
    var c = idx & 7;
    return FILES[c] + r;
  }
  function algebraicToSq(s) {
    if (!s || s === '-') return -1;
    var c = FILES.indexOf(s[0]);
    var r = 8 - parseInt(s[1], 10);
    return (r << 3) | c;
  }

  function parseFen(fen) {
    var parts = fen.trim().split(/\s+/);
    var board = new Array(64).fill(null);
    var rows = parts[0].split('/');
    for (var r = 0; r < 8; r++) {
      var c = 0;
      var row = rows[r];
      for (var i = 0; i < row.length; i++) {
        var ch = row[i];
        if (ch >= '1' && ch <= '8') {
          c += parseInt(ch, 10);
        } else {
          var isW = ch === ch.toUpperCase();
          board[(r << 3) | c] = (isW ? 'w' : 'b') + ch.toLowerCase();
          c++;
        }
      }
    }
    var turn = parts[1] === 'b' ? 'b' : 'w';
    var castling = parts[2] || '-';
    var ep = algebraicToSq(parts[3]);
    return { board: board, turn: turn, castling: castling, ep: ep };
  }

  function isSquareAttacked(board, sq, byColor) {
    var r = sq >> 3, c = sq & 7;
    // Pawn attacks
    var pr = byColor === 'w' ? r + 1 : r - 1;
    if (pr >= 0 && pr < 8) {
      if (c > 0 && board[(pr << 3) | (c - 1)] === byColor + 'p') return true;
      if (c < 7 && board[(pr << 3) | (c + 1)] === byColor + 'p') return true;
    }
    // Knight
    var kn = [[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]];
    for (var i = 0; i < 8; i++) {
      var nr = r + kn[i][0], nc = c + kn[i][1];
      if (nr >= 0 && nr < 8 && nc >= 0 && nc < 8 && board[(nr << 3) | nc] === byColor + 'n') return true;
    }
    // King
    for (var dr = -1; dr <= 1; dr++) {
      for (var dc = -1; dc <= 1; dc++) {
        if (dr === 0 && dc === 0) continue;
        var kr = r + dr, kc = c + dc;
        if (kr >= 0 && kr < 8 && kc >= 0 && kc < 8 && board[(kr << 3) | kc] === byColor + 'k') return true;
      }
    }
    // Diagonals (b/q)
    var diag = [[-1,-1],[-1,1],[1,-1],[1,1]];
    for (var d = 0; d < 4; d++) {
      var tr = r + diag[d][0], tc = c + diag[d][1];
      while (tr >= 0 && tr < 8 && tc >= 0 && tc < 8) {
        var p = board[(tr << 3) | tc];
        if (p) {
          if (p === byColor + 'b' || p === byColor + 'q') return true;
          break;
        }
        tr += diag[d][0]; tc += diag[d][1];
      }
    }
    // Orthogonals (r/q)
    var orth = [[-1,0],[1,0],[0,-1],[0,1]];
    for (var o = 0; o < 4; o++) {
      var or = r + orth[o][0], oc = c + orth[o][1];
      while (or >= 0 && or < 8 && oc >= 0 && oc < 8) {
        var op = board[(or << 3) | oc];
        if (op) {
          if (op === byColor + 'r' || op === byColor + 'q') return true;
          break;
        }
        or += orth[o][0]; oc += orth[o][1];
      }
    }
    return false;
  }

  function findKing(board, color) {
    var target = color + 'k';
    for (var i = 0; i < 64; i++) if (board[i] === target) return i;
    return -1;
  }

  function applyMove(state, move) {
    var b = state.board.slice();
    var piece = b[move.from];
    var color = piece[0];
    var type = piece[1];
    b[move.from] = null;
    b[move.to] = move.promo ? color + move.promo : piece;
    if (move.epCapture !== undefined && move.epCapture >= 0) {
      b[move.epCapture] = null;
    }
    if (move.castle === 'K') { b[63] = null; b[61] = 'wr'; }
    else if (move.castle === 'Q') { b[56] = null; b[59] = 'wr'; }
    else if (move.castle === 'k') { b[7] = null; b[5] = 'br'; }
    else if (move.castle === 'q') { b[0] = null; b[3] = 'br'; }

    var castling = state.castling;
    if (castling !== '-') {
      if (move.from === 60 || move.to === 60) castling = castling.replace(/[KQ]/g, '');
      if (move.from === 4 || move.to === 4) castling = castling.replace(/[kq]/g, '');
      if (move.from === 63 || move.to === 63) castling = castling.replace('K', '');
      if (move.from === 56 || move.to === 56) castling = castling.replace('Q', '');
      if (move.from === 7 || move.to === 7) castling = castling.replace('k', '');
      if (move.from === 0 || move.to === 0) castling = castling.replace('q', '');
      if (!castling) castling = '-';
    }

    var ep = -1;
    if (type === 'p' && Math.abs((move.to >> 3) - (move.from >> 3)) === 2) {
      ep = (move.from + move.to) >> 1;
    }

    return {
      board: b,
      turn: color === 'w' ? 'b' : 'w',
      castling: castling,
      ep: ep
    };
  }

  function generateMoves(state, capturesOnly) {
    var b = state.board;
    var color = state.turn;
    var opp = color === 'w' ? 'b' : 'w';
    var pseudo = [];

    for (var sq = 0; sq < 64; sq++) {
      var p = b[sq];
      if (!p || p[0] !== color) continue;
      var type = p[1];
      var r = sq >> 3, c = sq & 7;

      if (type === 'p') {
        var dir = color === 'w' ? -1 : 1;
        var startRow = color === 'w' ? 6 : 1;
        var promoRow = color === 'w' ? 0 : 7;
        var nr = r + dir;
        if (nr >= 0 && nr < 8) {
          var fwd = (nr << 3) | c;
          if (!capturesOnly && !b[fwd]) {
            if (nr === promoRow) {
              pseudo.push({ from: sq, to: fwd, promo: 'q', score: 800 });
            } else {
              pseudo.push({ from: sq, to: fwd, score: 0 });
              if (r === startRow) {
                var fwd2 = ((r + dir * 2) << 3) | c;
                if (!b[fwd2]) pseudo.push({ from: sq, to: fwd2, score: 5 });
              }
            }
          }
          for (var dc = -1; dc <= 1; dc += 2) {
            var nc = c + dc;
            if (nc < 0 || nc > 7) continue;
            var capSq = (nr << 3) | nc;
            var target = b[capSq];
            if (target && target[0] === opp) {
              var val = PIECE_VAL[target[1]] * 10 - 100;
              if (nr === promoRow) pseudo.push({ from: sq, to: capSq, promo: 'q', capture: true, score: val + 800 });
              else pseudo.push({ from: sq, to: capSq, capture: true, score: val });
            } else if (capSq === state.ep) {
              pseudo.push({ from: sq, to: capSq, epCapture: (r << 3) | nc, capture: true, score: 900 });
            }
          }
        }
      } else if (type === 'n') {
        var kn = [[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]];
        for (var i = 0; i < 8; i++) {
          var kr = r + kn[i][0], kc = c + kn[i][1];
          if (kr < 0 || kr > 7 || kc < 0 || kc > 7) continue;
          var tsq = (kr << 3) | kc;
          var tp = b[tsq];
          if (!tp) { if (!capturesOnly) pseudo.push({ from: sq, to: tsq, score: 0 }); }
          else if (tp[0] === opp) pseudo.push({ from: sq, to: tsq, capture: true, score: PIECE_VAL[tp[1]] * 10 - 320 });
        }
      } else if (type === 'k') {
        for (var dr = -1; dr <= 1; dr++) {
          for (var dc2 = -1; dc2 <= 1; dc2++) {
            if (dr === 0 && dc2 === 0) continue;
            var kkr = r + dr, kkc = c + dc2;
            if (kkr < 0 || kkr > 7 || kkc < 0 || kkc > 7) continue;
            var ksq = (kkr << 3) | kkc;
            var kp = b[ksq];
            if (!kp) { if (!capturesOnly) pseudo.push({ from: sq, to: ksq, score: 0 }); }
            else if (kp[0] === opp) pseudo.push({ from: sq, to: ksq, capture: true, score: PIECE_VAL[kp[1]] * 10 });
          }
        }
        if (!capturesOnly && !isSquareAttacked(b, sq, opp)) {
          if (color === 'w' && sq === 60) {
            if (state.castling.indexOf('K') !== -1 && !b[61] && !b[62] && b[63] === 'wr' && !isSquareAttacked(b, 61, opp) && !isSquareAttacked(b, 62, opp)) {
              pseudo.push({ from: 60, to: 62, castle: 'K', score: 60 });
            }
            if (state.castling.indexOf('Q') !== -1 && !b[59] && !b[58] && !b[57] && b[56] === 'wr' && !isSquareAttacked(b, 59, opp) && !isSquareAttacked(b, 58, opp)) {
              pseudo.push({ from: 60, to: 58, castle: 'Q', score: 50 });
            }
          } else if (color === 'b' && sq === 4) {
            if (state.castling.indexOf('k') !== -1 && !b[5] && !b[6] && b[7] === 'br' && !isSquareAttacked(b, 5, opp) && !isSquareAttacked(b, 6, opp)) {
              pseudo.push({ from: 4, to: 6, castle: 'k', score: 60 });
            }
            if (state.castling.indexOf('q') !== -1 && !b[3] && !b[2] && !b[1] && b[0] === 'br' && !isSquareAttacked(b, 3, opp) && !isSquareAttacked(b, 2, opp)) {
              pseudo.push({ from: 4, to: 2, castle: 'q', score: 50 });
            }
          }
        }
      } else {
        var dirs = type === 'b' ? [[-1,-1],[-1,1],[1,-1],[1,1]]
                 : type === 'r' ? [[-1,0],[1,0],[0,-1],[0,1]]
                 : [[-1,-1],[-1,1],[1,-1],[1,1],[-1,0],[1,0],[0,-1],[0,1]];
        for (var d = 0; d < dirs.length; d++) {
          var sr = r + dirs[d][0], sc = c + dirs[d][1];
          while (sr >= 0 && sr < 8 && sc >= 0 && sc < 8) {
            var ssq = (sr << 3) | sc;
            var sp = b[ssq];
            if (!sp) {
              if (!capturesOnly) pseudo.push({ from: sq, to: ssq, score: 0 });
            } else {
              if (sp[0] === opp) pseudo.push({ from: sq, to: ssq, capture: true, score: PIECE_VAL[sp[1]] * 10 - PIECE_VAL[type] });
              break;
            }
            sr += dirs[d][0]; sc += dirs[d][1];
          }
        }
      }
    }

    var legal = [];
    for (var m = 0; m < pseudo.length; m++) {
      var next = applyMove(state, pseudo[m]);
      var kingSq = findKing(next.board, color);
      if (kingSq >= 0 && !isSquareAttacked(next.board, kingSq, opp)) {
        legal.push(pseudo[m]);
      }
    }
    legal.sort(function (a, b) { return b.score - a.score; });
    return legal;
  }

  function evaluate(state) {
    var b = state.board;
    var score = 0;
    for (var i = 0; i < 64; i++) {
      var p = b[i];
      if (!p) continue;
      var color = p[0], type = p[1];
      var pstIdx = color === 'w' ? i : ((7 - (i >> 3)) << 3) | (i & 7);
      var val = PIECE_VAL[type] + PST[type][pstIdx];
      score += color === 'w' ? val : -val;
    }
    return state.turn === 'w' ? score : -score;
  }

  var deadline = 0;
  var stopFlag = false;
  var nodes = 0;

  function quiesce(state, alpha, beta, qdepth) {
    nodes++;
    if ((nodes & 2047) === 0 && Date.now() >= deadline) stopFlag = true;
    var standPat = evaluate(state);
    if (standPat >= beta) return beta;
    if (standPat > alpha) alpha = standPat;
    if (qdepth <= 0 || stopFlag) return alpha;

    var caps = generateMoves(state, true);
    for (var i = 0; i < caps.length; i++) {
      var score = -quiesce(applyMove(state, caps[i]), -beta, -alpha, qdepth - 1);
      if (stopFlag) return alpha;
      if (score >= beta) return beta;
      if (score > alpha) alpha = score;
    }
    return alpha;
  }

  function negamax(state, depth, alpha, beta, ply) {
    nodes++;
    if ((nodes & 1023) === 0 && Date.now() >= deadline) stopFlag = true;
    if (stopFlag) return 0;

    if (depth <= 0) return quiesce(state, alpha, beta, 3);

    var moves = generateMoves(state, false);
    if (moves.length === 0) {
      var ksq = findKing(state.board, state.turn);
      var opp = state.turn === 'w' ? 'b' : 'w';
      if (ksq >= 0 && isSquareAttacked(state.board, ksq, opp)) {
        return -30000 + ply;
      }
      return 0;
    }

    var best = -999999;
    for (var i = 0; i < moves.length; i++) {
      var score = -negamax(applyMove(state, moves[i]), depth - 1, -beta, -alpha, ply + 1);
      if (stopFlag) return 0;
      if (score > best) best = score;
      if (score > alpha) alpha = score;
      if (alpha >= beta) break;
    }
    return best;
  }

  function moveToUci(m) {
    return sqToAlgebraic(m.from) + sqToAlgebraic(m.to) + (m.promo || '');
  }

  var currentState = parseFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');

  function search(movetime) {
    var start = Date.now();
    deadline = start + Math.max(60, movetime || 150);
    stopFlag = false;
    nodes = 0;

    var moves = generateMoves(currentState, false);
    if (moves.length === 0) {
      self.postMessage('bestmove (none)');
      return;
    }

    var bestMove = moves[0];
    var bestScore = 0;
    var maxDepth = movetime >= 1200 ? 6 : movetime >= 400 ? 5 : 4;

    for (var depth = 1; depth <= maxDepth; depth++) {
      var alpha = -999999;
      var beta = 999999;
      var iterBest = moves[0];
      var iterBestScore = -999999;

      // Put previous best move first
      for (var k = 0; k < moves.length; k++) {
        if (moves[k].from === bestMove.from && moves[k].to === bestMove.to) {
          var tmp = moves[0]; moves[0] = moves[k]; moves[k] = tmp;
          break;
        }
      }

      for (var i = 0; i < moves.length; i++) {
        var score = -negamax(applyMove(currentState, moves[i]), depth - 1, -beta, -alpha, 1);
        if (stopFlag && depth > 1) break;
        if (score > iterBestScore) {
          iterBestScore = score;
          iterBest = moves[i];
        }
        if (score > alpha) alpha = score;
      }

      if (stopFlag && depth > 1) break;
      bestMove = iterBest;
      bestScore = iterBestScore;

      var scoreStr;
      if (Math.abs(bestScore) > 29000) {
        var plies = 30000 - Math.abs(bestScore);
        var mateMoves = Math.max(1, Math.ceil(plies / 2));
        scoreStr = 'mate ' + (bestScore > 0 ? mateMoves : -mateMoves);
      } else {
        scoreStr = 'cp ' + Math.round(bestScore);
      }

      self.postMessage(
        'info depth ' + depth + ' score ' + scoreStr + ' nodes ' + nodes + ' time ' + (Date.now() - start) + ' pv ' + moveToUci(bestMove)
      );

      if (Math.abs(bestScore) > 29000) break;
      if (Date.now() >= deadline - 15) break;
    }

    self.postMessage('bestmove ' + moveToUci(bestMove));
  }

  self.onmessage = function (e) {
    var cmd = typeof e.data === 'string' ? e.data.trim() : '';
    if (!cmd) return;
    if (cmd === 'uci') {
      self.postMessage('id name Local Fast Chess Engine');
      self.postMessage('option name Threads type spin default 2 min 1 max 4');
      self.postMessage('option name Hash type spin default 32 min 1 max 128');
      self.postMessage('uciok');
    } else if (cmd === 'isready') {
      self.postMessage('readyok');
    } else if (cmd === 'stop') {
      stopFlag = true;
    } else if (cmd.indexOf('position fen ') === 0) {
      var fenPart = cmd.slice('position fen '.length).split(' moves ')[0];
      currentState = parseFen(fenPart);
    } else if (cmd.indexOf('position startpos') === 0) {
      currentState = parseFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
    } else if (cmd.indexOf('go') === 0) {
      var mt = 150;
      var match = cmd.match(/movetime\s+(\d+)/);
      if (match) mt = parseInt(match[1], 10);
      search(mt);
    }
  };
})();
