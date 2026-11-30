import { useEffect, useMemo, useRef, useState } from 'react';
import './doodle.css';
import { ref, set, push, remove, onValue, onDisconnect } from 'firebase/database';
import { rtdb } from '../firebase.js';

// The drawing streams through the Realtime Database (like the chat), so the guesser sees every line appear as it
// is drawn. Turns, guesses and points stay in the Firestore room. Only the drawer can draw; the guesser watches.


const ROUNDS = 4;
const SECONDS = 80;
const SIZE = 1000;

const WORDS = [
  'cat', 'dog', 'fish', 'bird', 'bunny', 'frog', 'snail', 'turtle', 'owl', 'bee', 'butterfly', 'octopus', 'penguin',
  'giraffe', 'elephant', 'snake', 'whale', 'unicorn', 'dragon', 'ghost', 'robot', 'alien', 'mermaid', 'pirate',
  'apple', 'banana', 'cherry', 'strawberry', 'pizza', 'donut', 'cupcake', 'ice cream', 'cookie', 'burger', 'taco',
  'carrot', 'egg', 'cheese', 'popcorn', 'sushi', 'candy', 'lollipop', 'cake', 'watermelon', 'pancake', 'coffee',
  'sun', 'moon', 'star', 'cloud', 'rainbow', 'snowman', 'tree', 'flower', 'cactus', 'mushroom', 'volcano', 'island',
  'mountain', 'wave', 'house', 'castle', 'bridge', 'tent', 'lighthouse', 'rocket', 'car', 'bicycle', 'boat', 'train',
  'airplane', 'balloon', 'kite', 'umbrella', 'glasses', 'hat', 'crown', 'shoe', 'sock', 'key', 'clock', 'book',
  'pencil', 'scissors', 'guitar', 'drum', 'camera', 'phone', 'lamp', 'bed', 'chair', 'heart', 'gift', 'candle',
  'teddy bear', 'ladder', 'anchor', 'diamond', 'magnet', 'toothbrush', 'backpack', 'skateboard', 'snowflake',
];

const COLORS = ['#3b1128', '#ff4f8e', '#ff5e5e', '#ffa94d', '#ffd43b', '#51cf66', '#4dabf7', '#9775fa', '#a0522d'];
const SIZES = [5, 12, 26];

const hide = (w) => btoa(w).split('').reverse().join('');
const unhide = (s) => { try { return atob(s.split('').reverse().join('')); } catch { return ''; } };
const clean = (s) => s.toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();

function close(a, b) {
  if (Math.abs(a.length - b.length) > 1 || a.length < 4) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

const pick3 = () => [...WORDS].sort(() => Math.random() - 0.5).slice(0, 3);
const decode = (p) => p.split(',').map(Number);

function paint(ctx, strokes) {
  ctx.clearRect(0, 0, SIZE, SIZE);
  for (const s of strokes) {
    ctx.globalCompositeOperation = s.e ? 'destination-out' : 'source-over'; // the eraser rubs out, showing the paper
    const pts = Array.isArray(s.pts) ? s.pts : decode(s.p);
    if (pts.length < 2) continue;
    ctx.strokeStyle = s.c; ctx.lineWidth = s.w; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(pts[0], pts[1]);
    if (pts.length === 2) ctx.lineTo(pts[0] + 0.1, pts[1]); // a single tap is a dot
    for (let i = 2; i < pts.length - 2; i += 2) { // smooth curve through the midpoints
      ctx.quadraticCurveTo(pts[i], pts[i + 1], (pts[i] + pts[i + 2]) / 2, (pts[i + 1] + pts[i + 3]) / 2);
    }
    if (pts.length > 2) ctx.lineTo(pts[pts.length - 2], pts[pts.length - 1]);
    ctx.stroke();
  }
  ctx.globalCompositeOperation = 'source-over';
}

function Canvas({ strokes, remote, canDraw, tool, onStroke, onLive }) {
  const cv = useRef(null);
  const live = useRef(null);
  const frame = useRef(0);
  const lastSent = useRef(0);
  const shown = useRef(strokes);
  shown.current = remote ? [...strokes, remote] : strokes;

  const redraw = () => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const c = cv.current;
      if (!c) return;
      const ctx = c.getContext('2d');
      ctx.setTransform(c.width / SIZE, 0, 0, c.height / SIZE, 0, 0);
      paint(ctx, live.current ? [...shown.current, live.current] : shown.current);
    });
  };

  useEffect(() => {
    const c = cv.current;
    const fit = () => { const px = Math.round(c.clientWidth * (window.devicePixelRatio || 1)); c.width = c.height = px; redraw(); };
    const ro = new ResizeObserver(fit);
    ro.observe(c); fit();
    return () => { ro.disconnect(); cancelAnimationFrame(frame.current); };
  }, []);
  useEffect(redraw, [strokes, remote]);

  const at = (e) => {
    const r = cv.current.getBoundingClientRect();
    return [Math.round(((e.clientX - r.left) / r.width) * SIZE), Math.round(((e.clientY - r.top) / r.height) * SIZE)];
  };
  const pack = (s) => ({ c: s.c, w: s.w, g: s.g, e: s.e, p: s.pts.join(',') });

  function down(e) {
    if (!canDraw) return;
    e.preventDefault();
    cv.current.setPointerCapture(e.pointerId);
    live.current = { c: tool.color, w: tool.size, e: tool.eraser ? 1 : 0, g: Date.now(), pts: at(e) };
    redraw();
  }
  function move(e) {
    const s = live.current;
    if (!s) return;
    const [x, y] = at(e);
    const n = s.pts.length;
    if ((x - s.pts[n - 2]) ** 2 + (y - s.pts[n - 1]) ** 2 < 16) return;
    s.pts.push(x, y);
    redraw();
    if (s.pts.length >= 400) {
      onStroke(pack(s));
      live.current = { ...s, pts: [x, y] };
      return;
    }
    if (Date.now() - lastSent.current > 40) { lastSent.current = Date.now(); onLive(pack(s)); }
  }
  function up() {
    const s = live.current;
    if (!s) return;
    live.current = null;
    onStroke(pack(s));
  }

  return (
    <canvas ref={cv} className={`dg-canvas ${canDraw ? 'can-draw' : ''}`}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={up} />
  );
}

function useSketch(code, round, on) {
  const [data, setData] = useState({ strokes: [], live: null });
  useEffect(() => {
    if (!on) { setData({ strokes: [], live: null }); return; }
    let stop = () => { }, dead = false, tries = 0;
    const listen = () => {
      stop = onValue(ref(rtdb, `doodles/${code}/r${round}`), (snap) => {
        const v = snap.val() || {};
        const lines = v.strokes || {};
        // push keys sort in the order the lines were drawn
        setData({ strokes: Object.keys(lines).sort().map((k) => ({ ...lines[k], key: k })), live: v.live || null });
      }, () => { if (!dead && tries++ < 5) setTimeout(listen, 1000); }); // the chat claims my seat a moment after joining
    };
    listen();
    return () => { dead = true; stop(); };
  }, [code, round, on]);
  return data;
}

function Play({ room, me, full, submit, names }) {
  const st = room.state;
  const { round, phase, guesses, pts } = st;
  const other = (s) => (s === 'X' ? 'O' : 'X');
  const drawer = round % 2 === 1 ? room.starter : other(room.starter);
  const guesser = other(drawer);
  const iDraw = me === drawer;
  const word = phase === 'pick' ? '' : unhide(st.word);
  const last = round >= ROUNDS;

  const [tool, setTool] = useState({ color: COLORS[0], size: SIZES[1], eraser: false });
  const [text, setText] = useState('');
  const [hint, setHint] = useState('');
  const [shake, setShake] = useState(0);
  const [now, setNow] = useState(Date.now());
  const options = useMemo(pick3, [round]); // eslint-disable-line react-hooks/exhaustive-deps
  const base = `doodles/${room.code}/r${round}`;
  const sketch = useSketch(room.code, round, full && phase !== 'pick');
  const { strokes } = sketch;
  useEffect(() => { // if the drawer's page closes mid-line, the half line disappears instead of hanging there
    if (iDraw && phase === 'draw') onDisconnect(ref(rtdb, `${base}/live`)).remove();
  }, [iDraw, phase, base]);

  const left = phase === 'draw' ? Math.max(0, Math.ceil((st.endsAt - now) / 1000)) : 0;

  useEffect(() => { // the clock
    if (phase !== 'draw' || room.over) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [phase, room.over]);

  useEffect(() => { // time's up: either player can call it (both write the same thing)
    if (phase === 'draw' && left === 0 && full && !room.over) submit({ 'state.phase': 'reveal' });
  }, [phase, left]); // eslint-disable-line react-hooks/exhaustive-deps

  // after the reveal, the next round starts on its own; the player who draws next sends it
  const advancer = guesser;
  function next() {
    if (last) {
      const winner = pts.X === pts.O ? 'draw' : pts.X > pts.O ? 'X' : 'O';
      return submit({ 'state.phase': 'done' }, winner);
    }
    submit({
      'state.round': round + 1, 'state.phase': 'pick', 'state.word': '', 'state.guesses': [],
      'state.endsAt': 0, 'state.gain': 0, 'state.solved': false, turn: other(drawer),
    });
  }
  useEffect(() => {
    if (phase !== 'reveal' || me !== advancer || room.over) return;
    const t = setTimeout(next, last ? 3500 : 5000);
    return () => clearTimeout(t);
  }, [phase, round]); // eslint-disable-line react-hooks/exhaustive-deps

  function choose(w) {
    remove(ref(rtdb, `doodles/${room.code}`)).catch(() => { }); // wipe earlier rounds' drawings
    submit({ 'state.word': hide(w), 'state.phase': 'draw', 'state.endsAt': Date.now() + SECONDS * 1000, turn: drawer });
  }

  const onLive = (s) => set(ref(rtdb, `${base}/live`), s).catch(() => { });
  const onStroke = (s) => {
    push(ref(rtdb, `${base}/strokes`), s);
    remove(ref(rtdb, `${base}/live`));
  };
  const undo = () => { // takes back the whole last line, even if it was saved in pieces
    const g = strokes[strokes.length - 1]?.g;
    strokes.filter((x) => x.g === g).forEach((x) => remove(ref(rtdb, `${base}/strokes/${x.key}`)));
  };
  const wipe = () => remove(ref(rtdb, `${base}/strokes`));

  function guess(e) {
    e.preventDefault();
    const g = clean(text);
    setText('');
    if (!g || phase !== 'draw' || left === 0) return;
    const ok = g === clean(word);
    const list = [...guesses, { t: g, ok }].slice(-30);
    if (!ok) {
      setHint(close(g, clean(word)) ? `“${g}” is so close! 🔥` : '');
      setShake((n) => n + 1);
      return submit({ 'state.guesses': list });
    }
    setHint('');
    const gain = 20 + left; // faster = more points
    const half = Math.round(gain / 2);
    submit({
      'state.guesses': list, 'state.phase': 'reveal', 'state.solved': true, 'state.gain': gain,
      'state.pts': { ...pts, [guesser]: pts[guesser] + gain, [drawer]: pts[drawer] + half },
    });
  }

  // the guesser's clue: blanks, with a letter shown at half time and another near the end
  const clue = word.split('').map((ch, i) => {
    if (ch === ' ') return ' ';
    const mid = Math.floor(word.length / 2) === i && word.length > 3;
    if (phase !== 'draw' || iDraw) return ch;
    if ((i === 0 && left <= SECONDS / 2) || (mid && left <= SECONDS / 4)) return ch;
    return '_';
  });

  const tooltip = { ...tool, size: tool.eraser ? tool.size * 2 : tool.size };
  const tip = !iDraw && sketch.live ? decode(sketch.live.p).slice(-2) : null; // where the drawer's pencil is right now
  const ring = phase === 'draw' ? left / SECONDS : 1;
  const stars = (w) => (w.replace(/ /g, '').length <= 4 ? 1 : w.length <= 7 ? 2 : 3);

  return (
    <div className="dg-wrap">
      <div className="dg-head">
        <div className="dg-rounds">
          <small>Round {round} of {ROUNDS}</small>
          <span>{Array.from({ length: ROUNDS }, (_, i) => <i key={i} className={i + 1 < round ? 'done' : i + 1 === round ? 'now' : ''} />)}</span>
        </div>
        <div className={`dg-clock ${phase === 'draw' && left <= 10 ? 'hurry' : ''}`} aria-label={`${left} seconds left`}>
          <svg viewBox="0 0 44 44">
            <circle cx="22" cy="22" r="18" className="track" />
            <circle cx="22" cy="22" r="18" className="fill" style={{ strokeDashoffset: 113.1 * (1 - ring) }} />
          </svg>
          <b>{phase === 'draw' ? left : '⏱'}</b>
        </div>
      </div>

      <div className="dg-players">
        {[drawer, guesser].map((s) => (
          <div key={s} className={`dg-player ${s === drawer ? 'drawing' : 'guessing'} ${s === me ? 'me' : ''}`}>
            <span className="dg-avatar">{s === drawer ? '✏️' : '🔍'}</span>
            <span className="dg-name">
              <b>{names[s] || '…'}{s === me && ' (you)'}</b>
              <small>{s === drawer ? 'drawing' : 'guessing'}</small>
            </span>
            <em key={pts[s]}>{pts[s]}</em>
          </div>
        ))}
      </div>

      {phase !== 'pick' && (
        <div className="dg-word" aria-label={iDraw ? `Your word is ${word}` : 'The secret word'}>
          <small>{iDraw && phase === 'draw' ? 'draw this ✏️' : phase === 'draw' ? `${word.replace(/ /g, '').length} letters 🔍` : 'the word was'}</small>
          <div>
            {clue.map((ch, i) => (
              <span key={i + ch} className={ch === ' ' ? 'gap' : ch === '_' ? 'blank' : ''} style={{ '--i': i }}>{ch === '_' ? '' : ch}</span>
            ))}
          </div>
        </div>
      )}

      <div className="dg-book">
        <div className="dg-paper">
          <Canvas strokes={strokes} remote={iDraw ? null : sketch.live} canDraw={iDraw && phase === 'draw' && !room.over && full}
            tool={tooltip} onStroke={onStroke} onLive={onLive} />
          {tip && <span className="dg-pen" style={{ left: `${tip[0] / 10}%`, top: `${tip[1] / 10}%` }}>✏️</span>}
          {phase === 'draw' && !strokes.length && !sketch.live && (
            <p className="dg-empty">{iDraw ? 'Start drawing here! 🖍️' : `${names[drawer]} is about to draw…`}</p>
          )}

          {phase === 'pick' && (
            <div className="dg-over">
              {iDraw ? (
                <>
                  <p className="dg-big">Pick a word to draw 🎨</p>
                  <div className="dg-picks">
                    {options.map((w, i) => (
                      <button key={w} className="dg-card" style={{ '--r': `${(i - 1) * 4}deg` }} onClick={() => choose(w)}>
                        <b>{w}</b>
                        <small>{'★'.repeat(stars(w))}{'☆'.repeat(3 - stars(w))}</small>
                      </button>
                    ))}
                  </div>
                  <small>Your friend gets {SECONDS} seconds to guess it</small>
                </>
              ) : (
                <>
                  <p className="dg-pencil">✏️</p>
                  <p className="dg-big">{names[drawer]} is choosing a word…</p>
                  <small>Get ready to guess!</small>
                </>
              )}
            </div>
          )}

          {(phase === 'reveal' || phase === 'done') && (
            <div className={`dg-over reveal ${st.solved ? 'won' : ''}`}>
              {st.solved && (
                <span className="dg-confetti" aria-hidden="true">
                  {Array.from({ length: 18 }, (_, i) => <i key={i} style={{ '--x': `${(i * 37) % 100}%`, '--d': `${(i % 6) * 0.15}s`, '--c': COLORS[(i % 8) + 1] }} />)}
                </span>
              )}
              <p className="dg-big">{st.solved ? (me === guesser ? 'You got it! 🎉' : `${names[guesser]} got it! 🎉`) : "⏰ Time's up!"}</p>
              <p>The word was <b className="dg-answer">{word}</b></p>
              {st.solved && <small>+{st.gain} for {names[guesser]} · +{Math.round(st.gain / 2)} for {names[drawer]}</small>}
              {room.over ? (
                <p className="dg-final">
                  {room.winner === 'draw' ? "It's a tie! 🤝" : `${names[room.winner]} wins! 🏆`}
                  <small>{names.X} {pts.X} · {names.O} {pts.O}</small>
                </p>
              ) : me === advancer ? (
                <button className="btn primary small" onClick={next}>{last ? 'See who won 🏆' : 'Next round ▶'}</button>
              ) : (
                <small className="dg-soon">{last ? 'Counting the points…' : 'Next round starting…'}</small>
              )}
            </div>
          )}
        </div>
      </div>

      {iDraw && phase === 'draw' && !room.over && (
        <div className="dg-palette">
          <div className="dg-colors">
            {COLORS.map((c) => (
              <button key={c} style={{ '--c': c }} aria-label={`colour ${c}`}
                className={!tool.eraser && tool.color === c ? 'on' : ''} onClick={() => setTool({ ...tool, color: c, eraser: false })} />
            ))}
          </div>
          <div className="dg-row">
            {SIZES.map((s) => (
              <button key={s} className={`dg-size ${tool.size === s ? 'on' : ''}`} onClick={() => setTool({ ...tool, size: s })} aria-label={`brush size ${s}`}>
                <i style={{ width: 4 + s / 2, height: 4 + s / 2, background: tool.eraser ? '#ccc' : tool.color }} />
              </button>
            ))}
            <span className="dg-sep" />
            <button className={`dg-tool ${tool.eraser ? 'on' : ''}`} onClick={() => setTool({ ...tool, eraser: !tool.eraser })}><span>🧽</span><small>Eraser</small></button>
            <button className="dg-tool" onClick={undo} disabled={!strokes.length}><span>↩️</span><small>Undo</small></button>
            <button className="dg-tool" onClick={wipe} disabled={!strokes.length}><span>🗑️</span><small>Clear</small></button>
          </div>
        </div>
      )}

      {!iDraw && phase === 'draw' && !room.over && (
        <form key={shake} className={`dg-guess ${shake ? 'nope' : ''}`} onSubmit={guess}>
          <span aria-hidden="true">🔍</span>
          <input value={text} maxLength={30} placeholder="What is it? Type a guess…" autoComplete="off"
            onChange={(e) => setText(e.target.value)} disabled={left === 0} />
          <button className="btn primary" disabled={!text.trim() || left === 0}>Guess ✨</button>
        </form>
      )}
      {hint && phase === 'draw' && !iDraw && <p className="dg-hint">{hint}</p>}

      {guesses.length > 0 && (
        <ul className="dg-feed" ref={(el) => el?.scrollTo({ left: el.scrollWidth })}>
          {guesses.map((g, i) => <li key={i} className={g.ok ? 'ok' : ''}>{g.ok ? '✅' : '❌'} {g.t}</li>)}
        </ul>
      )}
    </div>
  );
}

export default {
  order: 6, id: 'doodle', name: 'Doodle Guess', emoji: '🎨', tagline: 'One draws a secret word, the other guesses it', how: 'Take turns',
  kind: 'turn',
  init: () => ({
    state: { round: 1, phase: 'pick', word: '', guesses: [], pts: { X: 0, O: 0 }, endsAt: 0, gain: 0, solved: false },
  }),
  Play,
};
