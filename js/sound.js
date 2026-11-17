// SumiChess — tiny WebAudio synth. No audio files: wooden "tock"s and soft bells.
// The AudioContext is created on the first user gesture (unlock); mute is persisted.

const KEY = 'sumichess.sound';
let ctx = null, master = null, noiseBuf = null;
let muted = false;
let primed = false;   // a silent buffer has been started inside a gesture (iOS needs this once)
let pending = null;   // a sound asked for while the context was still waking up
try { muted = localStorage.getItem(KEY) === '0'; } catch { /* private mode */ }

function unlock() {
  if (!ctx) {
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) return;
    try { ctx = new AC({ latencyHint: 'interactive' }); } catch { return; }
    master = ctx.createGain();
    master.gain.value = 0.85;
    const comp = ctx.createDynamicsCompressor();
    master.connect(comp);
    comp.connect(ctx.destination);
  }
  if (ctx.state !== 'running') ctx.resume().then(flush).catch(() => {});
  if (!primed) {
    try {
      const s = ctx.createBufferSource();
      s.buffer = ctx.createBuffer(1, 1, 22050);
      s.connect(ctx.destination);
      s.start(0);
      primed = true;
    } catch { /* ignore */ }
  }
}

function voice(name) {
  const v = VOICES[name];
  if (v) { try { v(ctx.currentTime + 0.01); } catch { /* ignore */ } }
}

// The very first tap creates the context, which is still "suspended" when its sound is asked
// for: keep that one sound and play it as soon as the context runs (if that happens quickly).
function flush() {
  const p = pending;
  pending = null;
  if (p && !muted && ctx && ctx.state === 'running' && performance.now() - p.at < 1200) voice(p.name);
}

function env(g, t, a, peak, d) {
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + a);
  g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
}

function tone(f, t, { type = 'sine', vol = 0.2, a = 0.004, d = 0.18, f2 = 0 } = {}) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f, t);
  if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + a + d);
  env(g, t, a, vol, d);
  o.connect(g); g.connect(master);
  o.start(t); o.stop(t + a + d + 0.05);
}

function noise(t, { f = 1200, q = 1.5, vol = 0.2, d = 0.05 } = {}) {
  if (!noiseBuf) {
    noiseBuf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.25), ctx.sampleRate);
    const ch = noiseBuf.getChannelData(0);
    for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
  }
  const s = ctx.createBufferSource(), bp = ctx.createBiquadFilter(), g = ctx.createGain();
  s.buffer = noiseBuf;
  bp.type = 'bandpass'; bp.frequency.value = f; bp.Q.value = q;
  env(g, t, 0.002, vol, d);
  s.connect(bp); bp.connect(g); g.connect(master);
  s.start(t); s.stop(t + d + 0.05);
}

// A piece set down on wood: a short pitched knock plus a filtered click.
function wood(t, f, vol = 0.5) {
  tone(f, t, { vol: vol * 0.5, d: 0.1, f2: f * 0.7 });
  tone(f * 2.7, t, { vol: vol * 0.1, d: 0.035 });
  noise(t, { f: f * 5, q: 2.5, vol: vol * 0.35, d: 0.03 });
}
// A small temple bell: fundamental + inharmonic partials.
function bell(t, f, vol = 0.15, d = 1) {
  tone(f, t, { vol, a: 0.008, d });
  tone(f * 2.76, t, { vol: vol * 0.22, a: 0.004, d: d * 0.45 });
  tone(f * 5.4, t, { vol: vol * 0.07, a: 0.002, d: d * 0.2 });
}

const VOICES = {
  move: (t) => wood(t, 520, 0.6),
  moveOpp: (t) => wood(t, 440, 0.6),                        // the other side's piece: a lower knock
  tap: (t) => { noise(t, { f: 2600, q: 3, vol: 0.06, d: 0.018 }); tone(1150, t, { vol: 0.035, d: 0.03 }); },   // button press
  start: (t) => { wood(t, 392, 0.4); wood(t + 0.12, 523, 0.4); bell(t + 0.26, 784, 0.07, 1.1); },              // game begins
  capture: (t) => { wood(t, 330, 0.75); wood(t + 0.045, 235, 0.55); },
  castle: (t) => { wood(t, 520, 0.5); wood(t + 0.13, 455, 0.5); },
  check: (t) => { wood(t, 520, 0.5); bell(t + 0.04, 988, 0.12, 0.7); bell(t + 0.18, 1319, 0.1, 0.9); },
  promote: (t) => { wood(t, 520, 0.5); [784, 988, 1175].forEach((f, i) => bell(t + 0.06 + i * 0.09, f, 0.09, 0.6)); },
  select: (t) => wood(t, 880, 0.16),
  illegal: (t) => tone(150, t, { type: 'triangle', vol: 0.16, d: 0.14 }),
  undo: (t) => { wood(t, 455, 0.35); wood(t + 0.08, 380, 0.35); },
  hint: (t) => { bell(t, 1047, 0.08, 0.5); bell(t + 0.09, 1568, 0.06, 0.6); },
  tick: (t) => { noise(t, { f: 3200, q: 5, vol: 0.2, d: 0.018 }); tone(1760, t, { vol: 0.04, d: 0.03 }); },
  chat: (t) => { bell(t, 1319, 0.06, 0.35); bell(t + 0.08, 1760, 0.05, 0.45); },   // a chat line from the opponent
  notify: (t) => { bell(t, 784, 0.12, 0.8); bell(t + 0.15, 1047, 0.12, 0.9); },
  win: (t) => [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => bell(t + i * 0.13, f, 0.13, i === 3 ? 1.8 : 0.8)),
  lose: (t) => [440, 349.23, 293.66].forEach((f, i) => bell(t + i * 0.22, f, 0.12, i === 2 ? 1.8 : 0.9)),
  draw: (t) => { bell(t, 523.25, 0.12, 0.9); bell(t + 0.22, 392, 0.12, 1.5); },
};

export const sound = {
  get muted() { return muted; },
  setMuted(v) {
    muted = !!v;
    try { localStorage.setItem(KEY, muted ? '0' : '1'); } catch { /* ignore */ }
  },
  /** Toggles mute; returns true when sound is now ON. */
  toggle() {
    this.setMuted(!muted);
    if (!muted) { unlock(); this.play('select'); }
    return !muted;
  },
  unlock,
  play(name) {
    if (muted || !ctx) return;
    if (ctx.state !== 'running') {
      if (name !== 'tap' || !pending) pending = { name, at: performance.now() };
      ctx.resume().then(flush).catch(() => {});
      return;
    }
    voice(name);
  },
};
