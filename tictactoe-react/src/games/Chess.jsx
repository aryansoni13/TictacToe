import { useState } from 'react';
import './chess.css';

// Full chess rules: check, checkmate, stalemate, castling, en passant, promotion, the 50-move rule and
// "not enough pieces to mate". The board is a flat list of 64 squares (Firestore can't store nested arrays):
// square 0 is a8 (top left, Black's corner), square 63 is h1. Pieces are 'wK', 'bP', ... and '' is empty.
// Whoever starts the round plays White, so rematches (which alternate the starter) also swap colours.

const BACK = ['R', 'N', 'B', 'Q', 'K', 'B', 'N', 'R'];
const START = [
  ...BACK.map((t) => 'b' + t), ...Array(8).fill('bP'), ...Array(32).fill(''), ...Array(8).fill('wP'), ...BACK.map((t) => 'w' + t),
];
const FULL_SET = { P: 8, N: 2, B: 2, R: 2, Q: 1 };
const VALUE = { P: 1, N: 3, B: 3, R: 5, Q: 9 };
const FILES = 'abcdefgh';

const STEPS = {
  N: [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]],
  B: [[-1, -1], [-1, 1], [1, -1], [1, 1]],
  R: [[-1, 0], [1, 0], [0, -1], [0, 1]],
};
STEPS.Q = STEPS.K = [...STEPS.B, ...STEPS.R];

const on = (r, c) => r >= 0 && r < 8 && c >= 0 && c < 8;
const foe = (c) => (c === 'w' ? 'b' : 'w');
const name = (i) => FILES[i & 7] + (8 - (i >> 3));

// is square `sq` attacked by any piece of colour `by`?
function attacked(b, sq, by) {
  const r = sq >> 3, c = sq & 7;
  const pr = by === 'w' ? r + 1 : r - 1; // the row an attacking pawn would stand on
  for (const dc of [-1, 1]) if (on(pr, c + dc) && b[pr * 8 + c + dc] === by + 'P') return true;
  for (const t of ['N', 'K']) {
    for (const [dr, dc] of STEPS[t]) if (on(r + dr, c + dc) && b[(r + dr) * 8 + c + dc] === by + t) return true;
  }
  for (const t of ['B', 'R']) {
    for (const [dr, dc] of STEPS[t]) {
      for (let k = 1; on(r + dr * k, c + dc * k); k++) {
        const p = b[(r + dr * k) * 8 + c + dc * k];
        if (!p) continue;
        if (p === by + t || p === by + 'Q') return true;
        break;
      }
    }
  }
  return false;
}

const inCheck = (b, side) => attacked(b, b.indexOf(side + 'K'), foe(side));

// moves the piece on `i` could make, ignoring whether they leave its own king in check
function pseudo(st, i) {
  const { board: b, ep, castle } = st;
  const me = b[i][0], t = b[i][1], r = i >> 3, c = i & 7;
  const out = [];
  if (t === 'P') {
    const dir = me === 'w' ? -1 : 1;
    if (on(r + dir, c) && !b[i + dir * 8]) {
      out.push(i + dir * 8);
      if (r === (me === 'w' ? 6 : 1) && !b[i + dir * 16]) out.push(i + dir * 16);
    }
    for (const dc of [-1, 1]) {
      if (!on(r + dir, c + dc)) continue;
      const to = i + dir * 8 + dc;
      if ((b[to] && b[to][0] !== me) || to === ep) out.push(to);
    }
  } else if (t === 'N' || t === 'K') {
    for (const [dr, dc] of STEPS[t]) {
      const to = (r + dr) * 8 + c + dc;
      if (on(r + dr, c + dc) && b[to][0] !== me) out.push(to);
    }
  } else {
    for (const [dr, dc] of STEPS[t]) {
      for (let k = 1; on(r + dr * k, c + dc * k); k++) {
        const to = (r + dr * k) * 8 + c + dc * k;
        if (b[to][0] === me) break;
        out.push(to);
        if (b[to]) break;
      }
    }
  }
  if (t === 'K' && i === (me === 'w' ? 60 : 4) && !attacked(b, i, foe(me))) {
    const [k, q] = me === 'w' ? ['K', 'Q'] : ['k', 'q'];
    if (castle.includes(k) && !b[i + 1] && !b[i + 2] && b[i + 3] === me + 'R'
      && !attacked(b, i + 1, foe(me)) && !attacked(b, i + 2, foe(me))) out.push(i + 2);
    if (castle.includes(q) && !b[i - 1] && !b[i - 2] && !b[i - 3] && b[i - 4] === me + 'R'
      && !attacked(b, i - 1, foe(me)) && !attacked(b, i - 2, foe(me))) out.push(i - 2);
  }
  return out;
}

const LOSES_CASTLE = { 60: 'KQ', 4: 'kq', 63: 'K', 56: 'Q', 7: 'k', 0: 'q' };

// play a move and return the new state (plus what was captured, for the move list)
function apply(st, from, to, promo = 'Q') {
  const b = [...st.board];
  const p = b[from], me = p[0], t = p[1];
  let taken = b[to];
  if (t === 'P' && to === st.ep) { // en passant: the captured pawn is beside us, not on the target square
    const sq = me === 'w' ? to + 8 : to - 8;
    taken = b[sq]; b[sq] = '';
  }
  b[to] = p; b[from] = '';
  if (t === 'K' && Math.abs(to - from) === 2) { // castling also moves the rook
    if (to > from) { b[from + 1] = b[from + 3]; b[from + 3] = ''; } else { b[from - 1] = b[from - 4]; b[from - 4] = ''; }
  }
  if (t === 'P' && (to < 8 || to >= 56)) b[to] = me + promo;
  let castle = st.castle;
  for (const sq of [from, to]) for (const ch of LOSES_CASTLE[sq] || '') castle = castle.replace(ch, '');
  return {
    board: b, castle, taken,
    ep: t === 'P' && Math.abs(to - from) === 16 ? (from + to) / 2 : -1,
    half: t === 'P' || taken ? 0 : st.half + 1,
    last: [from, to],
  };
}

const legal = (st, i) => pseudo(st, i).filter((to) => !inCheck(apply(st, i, to).board, st.board[i][0]));
const hasMove = (st, side) => st.board.some((p, i) => p[0] === side && legal(st, i).length > 0);

// neither side can ever checkmate: kings alone, one knight or bishop, or only bishops all on the same square colour
function insufficient(b) {
  const rest = [];
  b.forEach((p, i) => { if (p && p[1] !== 'K') rest.push([p[1], ((i >> 3) + (i & 7)) % 2]); });
  if (rest.length === 0 || (rest.length === 1 && 'NB'.includes(rest[0][0]))) return true;
  return rest.every(([t, shade]) => t === 'B' && shade === rest[0][1]);
}

// a position, for spotting threefold repetition: pieces, who moves, castling rights, and en passant only if
// the capture is actually legal (FIDE rule 9.2: a pinned pawn's en passant doesn't make the position different)
function posKey(st, side) {
  const { board: b, ep } = st;
  const epOk = ep >= 0 && [-1, 1].some((dc) => {
    const from = ep + (side === 'w' ? 8 : -8) + dc;
    return ((from & 7) - (ep & 7)) ** 2 === 1 && b[from] === side + 'P' && legal(st, from).includes(ep);
  });
  return b.map((p) => (!p ? '.' : p[0] === 'w' ? p[1] : p[1].toLowerCase())).join('') + side + st.castle + (epOk ? ep : '');
}

const START_STATE = { board: START, castle: 'KQkq', ep: -1, half: 0, last: null, log: [] };
START_STATE.reps = [posKey(START_STATE, 'w')];

// short notation for the move list, like Nf3, exd5, O-O, e8=Q#
function notation(before, from, to, after, promo, mark) {
  const p = before.board[from];
  if (p[1] === 'K' && Math.abs(to - from) === 2) return (to > from ? 'O-O' : 'O-O-O') + mark;
  const cap = after.taken ? 'x' : '';
  if (p[1] === 'P') return (cap ? FILES[from & 7] : '') + cap + name(to) + (to < 8 || to >= 56 ? '=' + promo : '') + mark;
  const twins = before.board.map((q, i) => i).filter((i) => i !== from && before.board[i] === p && legal(before, i).includes(to));
  let which = '';
  if (twins.length) {
    if (!twins.some((i) => (i & 7) === (from & 7))) which = FILES[from & 7];
    else if (!twins.some((i) => i >> 3 === from >> 3)) which = String(8 - (from >> 3));
    else which = name(from);
  }
  return p[1] + which + cap + name(to) + mark;
}

/* ---------- the cute pieces: chibi bodies, sparkly eyes, rosy cheeks, gold crowns ----------
   White team is "strawberry milk", Black team is "grape jelly". Colours live in styles.css (.pc-w / .pc-b). */

function Eye({ x, y, r = 1.8 }) {
  return (
    <>
      <circle className="pc-eye" cx={x} cy={y} r={r} />
      <circle className="pc-shine" cx={x + r * 0.35} cy={y - r * 0.4} r={r * 0.38} />
    </>
  );
}

function Face({ x, y, s = 1, lashes = false }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <ellipse className="pc-blush" cx="-6" cy="2.8" rx="2.4" ry="1.4" />
      <ellipse className="pc-blush" cx="6" cy="2.8" rx="2.4" ry="1.4" />
      <Eye x={-3.4} y={0} />
      <Eye x={3.4} y={0} />
      {lashes && <path className="pc-thin" d="M-5.2 -1.4 L-6.4 -2.6 M5.2 -1.4 L6.4 -2.6" />}
      <path className="pc-thin" d="M-1.5 2.4 Q0 3.9 1.5 2.4" />
    </g>
  );
}

const HEART = 'M0 2.6 C-3.2 0.2 -3.4 -2.6 -1.6 -3 C-0.7 -3.2 -0.2 -2.6 0 -2 C0.2 -2.6 0.7 -3.2 1.6 -3 C3.4 -2.6 3.2 0.2 0 2.6 Z';

const SHAPES = {
  P: <>
    <path className="pc-body" d="M15.5 42 Q16.5 31 25 30 Q33.5 31 34.5 42 Z" />
    <circle className="pc-body" cx="25" cy="22.5" r="9.5" />
    <path className="pc-stem" d="M25 13 Q25 10 27 8.5" />
    <path className="pc-leaf" d="M27 8.5 Q31 5.5 33.5 8 Q30.5 11 27 8.5 Z" />
    <path className="pc-shade" d="M18.5 19 Q20 15.5 23.5 14.5" />
    <Face x={25} y={24} s={0.85} />
  </>,
  R: <>
    <path className="pc-body" d="M12 21.5 V11.5 Q12 10 13.5 10 H16.5 Q18 10 18 11.5 V14 H22 V11.5 Q22 10 23.5 10 H26.5 Q28 10 28 11.5 V14 H32 V11.5 Q32 10 33.5 10 H36.5 Q38 10 38 11.5 V21.5 Z" />
    <rect className="pc-body" x="13.5" y="20" width="23" height="23" rx="5" />
    <path className="pc-thin" d="M15 20 H35" />
    <path className="pc-shade" d="M17 24 V31" />
    <Face x={25} y={29} />
    <path className="pc-heart" transform="translate(25 38) scale(.9)" d={HEART} />
  </>,
  N: <>
    <path className="pc-body" d="M14 42 C14 35 17 31.5 20 29.5 C15 30.5 9.5 28.5 9.5 23 C9.5 17 15.5 13 20.5 11 L21.5 5.5 L25.5 9.5 C33 10.5 38.5 18 37.5 28 L36.5 42 Z" />
    <path className="pc-mane" d="M25.5 9.5 C30 8.5 33.5 12 33 15.5 C36.5 16.5 37.8 20.5 36 23.5 C38.5 26 38.3 30.5 36.3 33" />
    <path className="pc-thin" d="M22 9.5 L22.6 12" />
    <ellipse className="pc-blush" cx="16.5" cy="24" rx="2.6" ry="1.5" />
    <Eye x={21.5} y={18.5} r={2.2} />
    <circle className="pc-eye" cx="12.6" cy="23" r=".9" />
    <path className="pc-thin" d="M11.5 26.5 Q13.5 27.8 15.5 26.8" />
  </>,
  B: <>
    <path className="pc-body" d="M15.5 42 L17.5 34.5 H32.5 L34.5 42 Z" />
    <path className="pc-body" d="M25 10.5 C34 14 37.5 25 33 34.5 H17 C12.5 25 16 14 25 10.5 Z" />
    <circle className="pc-pom" cx="25" cy="8.2" r="3.2" />
    <path className="pc-thin" d="M28.5 13.5 Q26.5 16 25.5 19" />
    <path className="pc-shade" d="M18.5 21 Q19 17 21.5 14.5" />
    <Face x={25} y={26} />
  </>,
  Q: <>
    <path className="pc-body" d="M14 42 C13 30 17 22.5 25 22.5 C33 22.5 37 30 36 42 Z" />
    <path className="pc-gold" d="M15 24 L13 12.5 L19.5 18 L25 9.5 L30.5 18 L37 12.5 L35 24 Q25 20.5 15 24 Z" />
    <circle className="pc-pearl" cx="13" cy="11.5" r="2.2" />
    <circle className="pc-pearl" cx="25" cy="8.2" r="2.4" />
    <circle className="pc-pearl" cx="37" cy="11.5" r="2.2" />
    <path className="pc-heart" transform="translate(25 18.6) scale(.85)" d={HEART} />
    <path className="pc-shade" d="M17.5 30 Q18.5 26.5 21 25" />
    <Face x={25} y={32} lashes />
  </>,
  K: <>
    <path className="pc-body" d="M12.5 42 C11.5 29.5 16 21.5 25 21.5 C34 21.5 38.5 29.5 37.5 42 Z" />
    <path className="pc-gold" d="M14.5 23 V11.5 L19.8 15.5 L25 10 L30.2 15.5 L35.5 11.5 V23 Q25 20 14.5 23 Z" />
    <path className="pc-heart" transform="translate(25 5.2) scale(1.25)" d={HEART} />
    <circle className="pc-gem" cx="25" cy="18.4" r="1.6" />
    <path className="pc-shade" d="M16.5 30 Q17.5 26.5 20 24.5" />
    <Face x={25} y={31.5} />
  </>,
};

function Piece({ p, className = '' }) {
  return (
    <svg viewBox="0 0 50 50" className={`pc pc-${p[0]} pc-${p[1]} ${className}`} aria-hidden="true">
      <ellipse className="pc-floor" cx="25" cy="46.5" rx="13" ry="2" />
      {SHAPES[p[1]]}
      <rect className="pc-base" x="10.5" y="41" width="29" height="5" rx="2.5" />
    </svg>
  );
}

// gradients the pieces are painted with (rendered once, referenced by id from styles.css)
function Paints() {
  return (
    <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true">
      <defs>
        <linearGradient id="pc-w-fill" x1="0" y1="0" x2="0.4" y2="1">
          <stop offset="0" stopColor="#ffffff" /><stop offset="1" stopColor="#ffe1ec" />
        </linearGradient>
        <linearGradient id="pc-b-fill" x1="0" y1="0" x2="0.4" y2="1">
          <stop offset="0" stopColor="#b48cf0" /><stop offset="1" stopColor="#7546b8" />
        </linearGradient>
        <linearGradient id="pc-gold-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffe68a" /><stop offset="1" stopColor="#ffbe3d" />
        </linearGradient>
      </defs>
    </svg>
  );
}

// a player's card: avatar, name, "thinking…" while it's their move, and the pieces they've captured
function Side({ side, label, board, turn, over, you }) {
  const theirs = foe(side);
  // captured pieces, grouped by type so a long game still fits on one line: [piece, how many]
  const lost = Object.entries(FULL_SET)
    .map(([t, n]) => [theirs + t, n - board.filter((p) => p === theirs + t).length])
    .filter(([, n]) => n > 0);
  const score = (c) => board.reduce((s, p) => s + (p[0] === c ? VALUE[p[1]] || 0 : 0), 0);
  const lead = score(side) - score(theirs);
  const live = turn && !over;
  return (
    <div className={`ch-side ${live ? 'live' : ''} ${you ? 'you' : ''}`}>
      <span className={`ch-avatar ch-avatar-${side}`}><Piece p={side + 'K'} /></span>
      <span className="ch-who">
        <b>{label}</b>
        <small>{live ? <>{you ? 'your move' : 'thinking'}<i className="ch-dots"><i /><i /><i /></i></> : side === 'w' ? 'strawberry team' : 'grape team'}</small>
      </span>
      <span className="ch-taken">
        {lost.map(([p, n]) => <span key={p} className="ch-cap"><Piece p={p} />{n > 1 && <sub>{n}</sub>}</span>)}
        {lead > 0 && <em>+{lead}</em>}
      </span>
    </div>
  );
}

// the ribbon over the board when the game ends
function Ending({ room, log, mine, white, onClose }) {
  const winSide = room.winner === 'draw' ? null : room.winner === white ? 'w' : 'b';
  const end = room.state.end || (log[log.length - 1]?.endsWith('#') ? 'mate' : null);
  const DRAWS = {
    stalemate: 'Stalemate: no legal moves left', material: 'Not enough pieces left to checkmate',
    fifty: '50 moves with no capture or pawn move', repetition: 'Same position three times',
  };
  const title = !winSide ? 'Draw! 🤝' : end === 'mate' ? 'Checkmate! 👑' : 'Resigned 🏳️';
  const sub = !winSide ? (DRAWS[end] || 'Agreed by both players: hug it out')
    : winSide === mine ? 'You won, superstar! 🎉' : 'So close! Rematch? 💪';
  return (
    <button className="ch-end" onClick={onClose} aria-label="Close">
      <span className="ch-spark s-a">✦</span><span className="ch-spark s-b">♥</span><span className="ch-spark s-c">✦</span>
      <span className="ch-ribbon">
        {winSide && <Piece p={winSide + 'K'} className="ch-trophy" />}
        <b>{title}</b>
        <small>{sub}</small>
      </span>
    </button>
  );
}

function Play({ room, me, full, myTurn, submit, names }) {
  const st = room.state;
  const { board, last, log } = st;
  const [sel, setSel] = useState(null);
  const [promo, setPromo] = useState(null); // [from, to] while choosing what a pawn becomes
  const [hideEnd, setHideEnd] = useState(false);

  const white = room.starter; // the seat that started this round plays White
  const seatOf = (c) => (c === 'w' ? white : white === 'X' ? 'O' : 'X');
  const mine = me === white ? 'w' : 'b';
  const toMove = room.turn === white ? 'w' : 'b';
  const checked = ['w', 'b'].find((c) => inCheck(board, c)); // after checkmate the turn doesn't pass, so look at both kings
  const check = checked === toMove;
  const targets = sel !== null && myTurn ? legal(st, sel) : [];

  function play(from, to, piece = 'Q') {
    const next = apply(st, from, to, piece);
    const opp = foe(toMove);
    const oppCheck = inCheck(next.board, opp);
    const stuck = !hasMove({ ...st, ...next }, opp);
    const mark = stuck && oppCheck ? '#' : oppCheck ? '+' : '';
    const { taken, ...keep } = next;
    // positions since the last pawn move or capture (nothing before one can ever repeat)
    const key = posKey({ ...st, ...next }, opp);
    const reps = next.half === 0 ? [key] : [...(st.reps || []), key];
    const state = { ...st, ...keep, reps, log: [...log, notation(st, from, to, next, piece, mark)], end: null };
    const offer = room.drawOffer && room.drawOffer !== me ? { drawOffer: null } : {}; // moving turns down their draw offer
    setSel(null); setPromo(null);
    if (stuck) return submit({ state: { ...state, end: oppCheck ? 'mate' : 'stalemate' }, drawOffer: null }, oppCheck ? room.turn : 'draw');
    const end = insufficient(next.board) ? 'material' : next.half >= 100 ? 'fifty'
      : reps.filter((k) => k === key).length >= 3 ? 'repetition' : null;
    if (end) return submit({ state: { ...state, end }, drawOffer: null }, 'draw');
    submit({ state, turn: seatOf(opp), ...offer });
  }

  function tap(i) {
    if (!myTurn || promo) return;
    if (sel !== null && targets.includes(i)) {
      const p = board[sel];
      if (p[1] === 'P' && (i < 8 || i >= 56)) return setPromo([sel, i]);
      return play(sel, i);
    }
    setSel(board[i][0] === mine && i !== sel ? i : null);
  }

  const them = me === 'X' ? 'O' : 'X';
  function resign() {
    if (window.confirm('Resign this game? Your friend gets the win.')) submit({ drawOffer: null }, them);
  }
  const offerDraw = () => submit({ drawOffer: me });
  const cancelDraw = () => submit({ drawOffer: null });
  const acceptDraw = () => submit({ drawOffer: null }, 'draw');
  const offer = !room.over && full ? room.drawOffer : null; // who has a draw offer out, if anyone

  // I always see my own pieces at the bottom
  const order = mine === 'w' ? [...board.keys()] : [...board.keys()].reverse();
  const kingSq = checked ? board.indexOf(checked + 'K') : -1;
  const label = (c) => names[seatOf(c)] || 'waiting…';

  return (
    <div className="ch-wrap">
      <Paints />
      <Side side={foe(mine)} label={label(foe(mine))} board={board} turn={toMove !== mine} over={room.over} />

      <div className="ch-frame">
        <div className={`ch-board ${!full ? 'idle' : ''} ${myTurn ? 'my-turn' : ''}`}>
          {order.map((i, n) => {
            const p = board[i];
            const r = i >> 3, c = i & 7;
            const landed = last && last[1] === i;
            const cls = [
              'sq', (r + c) % 2 ? 'dk' : 'lt',
              last && last.includes(i) && 'last',
              i === sel && 'sel',
              i === kingSq && 'check',
              targets.includes(i) && (p || (board[sel]?.[1] === 'P' && i === st.ep) ? 'hit' : 'dot'),
              myTurn && p && p[0] === mine && 'mine',
            ].filter(Boolean).join(' ');
            return (
              <button key={i} className={cls} onClick={() => tap(i)} disabled={!myTurn}
                aria-label={`${name(i)}${p ? ` ${p[0] === 'w' ? 'white' : 'black'} ${p[1]}` : ''}`}>
                {n % 8 === 0 && <small className="rk">{8 - r}</small>}
                {n >= 56 && <small className="fl">{FILES[c]}</small>}
                {p && <Piece key={landed ? `m${log.length}` : 'p'} p={p} className={landed ? 'moved' : ''} />}
              </button>
            );
          })}

          {promo && (
            <div className="ch-promo">
              <p>Your pawn grows up! ✨</p>
              <small>pick what it becomes</small>
              <div>
                {['Q', 'R', 'B', 'N'].map((t) => (
                  <button key={t} onClick={() => play(promo[0], promo[1], t)} aria-label={`promote to ${t}`}>
                    <Piece p={mine + t} />
                  </button>
                ))}
              </div>
              <button className="link" onClick={() => { setPromo(null); setSel(null); }}>Cancel</button>
            </div>
          )}

          {room.over && !hideEnd && <Ending room={room} log={log} mine={mine} white={white} onClose={() => setHideEnd(true)} />}
        </div>
      </div>

      <Side side={mine} label={label(mine)} board={board} turn={toMove === mine} over={room.over} you />

      {check && !room.over && <p className="ch-alert">{toMove === mine ? 'Eek! Your king is in check 😱' : 'Check! Their king is nervous 👑'}</p>}

      {log.length > 0 && (
        <ol className="ch-log" ref={(el) => el?.scrollTo({ left: el.scrollWidth })}>
          {log.map((m, k) => (k % 2 === 0
            ? <li key={k}><i>{k / 2 + 1}</i>{m}{log[k + 1] && <span>{log[k + 1]}</span>}</li>
            : null))}
        </ol>
      )}

      {offer === them && (
        <div className="ch-offer" role="alert">
          <p>🤝 <b>{names[them]}</b> offers a draw</p>
          <div>
            <button className="btn primary small" onClick={acceptDraw}>Accept draw</button>
            <button className="btn small" onClick={cancelDraw}>Keep playing</button>
          </div>
        </div>
      )}
      {offer === me && (
        <p className="ch-offer mine">⏳ Draw offered, waiting for {names[them]}… <button className="link" onClick={cancelDraw}>Take back</button></p>
      )}

      {full && !room.over && (
        <div className="ch-tools">
          {!offer && <button className="link" onClick={offerDraw}>🤝 Offer draw</button>}
          <button className="link" onClick={resign}>🏳️ Resign</button>
        </div>
      )}
    </div>
  );
}

export default {
  order: 5, id: 'chess', name: 'Chess', emoji: '♟️', tagline: 'Checkmate the king with cute little pieces', how: 'Take turns',
  kind: 'turn',
  init: () => ({ state: START_STATE, drawOffer: null }),
  Play,
};
