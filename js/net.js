/*
 * SumiChess — js/net.js  (online play between exactly two devices, no backend of our own)
 *
 * A NetSession talks to the other player over SEVERAL independent free transports at once:
 *   - 'webrtc'        true peer-to-peer data channel (PeerJS, signalling via the free PeerJS cloud
 *                     server 0.peerjs.com, public STUN, no TURN). Browser only; the library
 *                     (vendor/net/peerjs.min.js, ~87 kB) is lazy-loaded by host()/join().
 *   - 'mqtt:<host>'   one relay per free public MQTT broker (MQTT 3.1.1 over wss://, tiny built-in
 *                     client, QoS 0; 5 independent operators). Works behind any NAT: the safety net.
 * Every frame is sent over every transport that is currently up; the receiver de-duplicates.
 * Importing this module has no side effects (no sockets, timers, listeners or downloads).
 * Exports beyond the spec: normalizeRoomCode(s), isValidRoomCode(s), NetSession#status (snapshot).
 *
 * WHAT THE APP CAN RELY ON
 * - host(code) resolves once we are reachable on >= 1 transport; join(code) the same (the host may
 *   arrive later — show "esperando" until 'peer' fires). Both reject with err.code:
 *   'no-transport' (nothing came up within connectTimeoutMs, or every transport failed twice; the
 *   session is then closed — create a new one to retry), 'bad-code', 'busy' (already started),
 *   'closed' (close() was called first).
 * - 'message': every object passed to send() on one side is emitted exactly once, in send() order,
 *   on the other side — as long as both NetSession instances stay alive. Messages sent before the
 *   peer appears, or while all transports are down, are queued and flushed later. send() snapshots
 *   the object (JSON) immediately. Non-JSON-serialisable or > ~60 kB messages throw (code 'bad-message').
 * - 'peer' (present, info): `true` is emitted when the peer is first confirmed (both sides addressed
 *   each other), when it comes back after an absence, and when a NEW peer instance replaces the old
 *   one (possibly twice `true` in a row). `info.restarted === true` means the remote is a different
 *   NetSession instance than the one we talked to before (they reloaded the page / re-hosted /
 *   re-joined the same code, or a new friend took a free seat): it has lost all session state,
 *   ordering restarts from scratch, and every message passed to send() BEFORE this event that the
 *   previous instance had not acknowledged is DISCARDED (never delivered to the new instance).
 *   So the app should (re)send its full game state on every 'peer' true (idempotent, cheap); what
 *   it sends from inside/after the handler is delivered. 'peer' true is always emitted before any
 *   'message' of that peer instance; info.restarted is false for the first peer and for returns.
 *   `false` is emitted after peerTimeoutMs (~13 s) of silence, or within ~1 s when the peer calls
 *   close() / the page unloads (best-effort 'bye'). A peer that merely went silent and returns
 *   with the same instance gets 'peer' true with restarted=false and nothing is lost.
 * - Exactly two participants: the first guest that the host confirms keeps the seat. Another
 *   device using the same code (as guest, or as a second host) is ignored by both and gets an
 *   'error' with err.code === 'room-full' (it never gets 'peer' true); the app should close() it.
 *   When the seated peer is silent/gone (reload without bye: after a ~5 s liveness check), a new
 *   instance takes the seat (-> 'peer' true, restarted). A seated instance that was replaced and
 *   comes back later is told 'room-full'.
 * - 'status' ({online, transports:[{name,state}], direct}) on every transport change. online = at
 *   least one relay connected or the WebRTC signalling server reachable; direct = WebRTC data
 *   channel open.
 * - 'error' (err) carries err.code: 'room-full' (see above). Transport problems never error; they
 *   only show in 'status' and are retried forever with backoff.
 * - Mobile: on visibilitychange->visible, 'online' and 'pageshow' every transport is re-checked and
 *   reconnected at once. close() tears everything down (sockets, timers, listeners), sends a
 *   best-effort 'bye', and no event is emitted afterwards; send() after close() is ignored.
 * - Privacy: only the app's messages plus protocol fields (random per-instance id, sequence
 *   numbers) are sent. The room code is only used, hashed, in topic names / peer ids.
 *
 * Extra constructor options (all optional; defaults are production values):
 *   transports: ['webrtc','mqtt']   subset to enable          brokers: [...wss urls, 'wss://user@…' = MQTT username]
 *   iceServers: [...]               WebRTC ICE servers        peerjs: {host,port,path,key,secure}
 *   peerjsUrl: url of peerjs.min.js heartbeatMs 4000  peerTimeoutMs 13000  retransmitMs 2000
 *   contestMs 5000  connectTimeoutMs 15000  rtcConnectTimeoutMs 20000  debug false
 */

const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // no 0/O/1/I/L

// Free, keyless public MQTT brokers with secure WebSocket listeners, five independent operators
// (verified live by tests/net.test.mjs). Coreflux and TBMQ listen on 443, which survives networks
// that block unusual ports; TBMQ's public demo wants the published username "demo" (no password).
// Not used: mqtt.eclipseprojects.io (unreachable when tested, 2026-11); broker-cn.emqx.io and
// mqtt-dashboard.com (same servers as EMQX / HiveMQ, so no extra redundancy).
const DEFAULT_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
  'wss://iot.coreflux.cloud:443/mqtt',
  'wss://demo@demo.tbmq.io:443/mqtt',
];

// Public STUN servers (all verified to return server-reflexive candidates, 2026-11). There is no
// free keyless TURN any more (PeerJS' turn.peerjs.com hosts are gone from DNS, Open Relay is
// retired), so peers behind symmetric NAT (common on mobile data) simply stay on the MQTT relays.
const DEFAULT_ICE = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun2.l.google.com:19302'] },
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:global.stun.twilio.com:3478' },
  { urls: 'stun:stun.nextcloud.com:443' },
];

const DEFAULTS = {
  appId: 'sumichess-v1',
  transports: ['webrtc', 'mqtt'],
  brokers: DEFAULT_BROKERS,
  iceServers: DEFAULT_ICE,
  peerjs: null,
  peerjsUrl: null,
  heartbeatMs: 4000,
  peerTimeoutMs: 13000,
  retransmitMs: 2000,
  contestMs: 5000,
  connectTimeoutMs: 15000,
  rtcConnectTimeoutMs: 20000,
  mqttConnectTimeoutMs: 10000,
  mqttPingMs: 10000,
  debug: false,
};

const CHUNK = 16000;        // max payload bytes bundled into one data frame
const MAX_MSG = 60000;      // max JSON size of a single app message
const BYE_QUIET_MS = 3000;  // ignore late frames of a peer that just said bye
const WAKE_GRACE_MS = 8000; // after resuming, give the peer this long to be heard again

const now = () => Date.now();

function randInt(n) {
  const c = globalThis.crypto;
  if (c && c.getRandomValues) {
    const a = new Uint32Array(1), lim = Math.floor(0x100000000 / n) * n;
    do c.getRandomValues(a); while (a[0] >= lim);
    return a[0] % n;
  }
  return Math.floor(Math.random() * n);
}
function randStr(len, abc = 'abcdefghijklmnopqrstuvwxyz0123456789') {
  let s = '';
  for (let i = 0; i < len; i++) s += abc[randInt(abc.length)];
  return s;
}

/** 5 characters from an unambiguous alphabet (no 0/O/1/I/L). */
export function generateRoomCode() { return randStr(5, ALPHABET); }

/** Upper-cases and strips anything that is not A-Z/0-9 (spaces, dashes...). */
export function normalizeRoomCode(code) {
  return String(code == null ? '' : code).toUpperCase().replace(/[^0-9A-Z]/g, '');
}

/** True for a well-formed 5-character room code. */
export function isValidRoomCode(code) {
  return /^[2-9A-HJKMNP-Z]{5}$/.test(normalizeRoomCode(code));
}

function netError(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}

// Small deterministic 64-bit string hash (cyrb53 variant) -> 16 hex chars. Not crypto; it only keeps
// room codes out of plain sight in topic names / peer ids.
function roomHash(str) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

function backoff(attempt, base = 1000, max = 20000) {
  const d = Math.min(max, base * Math.pow(2, Math.min(attempt, 10)));
  return Math.round(d * (0.75 + Math.random() * 0.5));
}

function hostOf(url) {
  try { return new URL(url).hostname; } catch { return String(url); }
}

/* ------------------------------------------------------------------------------------------ */
/* Minimal MQTT 3.1.1 client over WebSocket: CONNECT, SUBSCRIBE (QoS 0), PUBLISH (QoS 0),      */
/* PINGREQ keepalive, liveness detection, auto-reconnect with backoff.                          */
/* ------------------------------------------------------------------------------------------ */

const te = new TextEncoder();
const td = new TextDecoder();
const EMPTY = new Uint8Array(0);
const PINGREQ = Uint8Array.of(0xc0, 0);
const DISCONNECT = Uint8Array.of(0xe0, 0);

function mqStr(s) {
  const b = te.encode(s), o = new Uint8Array(b.length + 2);
  o[0] = b.length >> 8; o[1] = b.length & 255; o.set(b, 2);
  return o;
}
function mqPacket(first, parts) {
  let len = 0;
  for (const p of parts) len += p.length;
  const hdr = [first];
  let x = len;
  do { let b = x % 128; x = Math.floor(x / 128); if (x) b |= 128; hdr.push(b); } while (x);
  const out = new Uint8Array(hdr.length + len);
  out.set(hdr, 0);
  let o = hdr.length;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

class MqttTransport {
  constructor(sink, url, inTopic, outTopic, opts) {
    this.name = 'mqtt:' + hostOf(url);
    this.url = url;
    // optional public MQTT username given as wss://user@host/... (no passwords/secrets)
    this._user = '';
    try {
      const u = new URL(url);
      if (u.username) { this._user = decodeURIComponent(u.username); u.username = ''; u.password = ''; this.url = u.href; }
    } catch { /* keep as is */ }
    this.state = 'down';
    this.fails = 0;        // consecutive failed attempts since last success
    this.dead = false;
    this.lastRx = 0;
    this.connectedIn = 0;  // ms from socket creation to SUBACK, last successful attempt
    this._sink = sink;
    this._in = inTopic;
    this._out = outTopic;
    this._opts = opts;
    this._ws = null;
    this._buf = EMPTY;
    this._timer = 0;       // reconnect / connect-timeout
    this._pingTimer = 0;
    this._probe = 0;
    this._retry = 0;
    this._t0 = 0;
    this._stopped = true;
  }
  get reachable() { return this.state === 'up'; }
  _set(st) { if (this.state !== st) { this.state = st; this._sink.onState(this); } }
  start() { this._stopped = false; this._connect(); }

  _connect() {
    clearTimeout(this._timer); this._timer = 0;
    if (this._stopped) return;
    this._drop();
    this._set('connecting');
    let ws;
    try { ws = new WebSocket(this.url, ['mqtt']); } catch (e) { this._fail(); return; }
    ws.binaryType = 'arraybuffer';
    this._ws = ws;
    this._buf = EMPTY;
    this._t0 = now();
    this._timer = setTimeout(() => { if (this._ws === ws && this.state !== 'up') this._fail(); }, this._opts.mqttConnectTimeoutMs);
    ws.onopen = () => {
      if (this._ws !== ws) return;
      const ka = Math.ceil(this._opts.mqttPingMs * 3 / 1000);
      // clean session, keepalive, random client id (no user identifiers)
      const parts = [mqStr('MQTT'), Uint8Array.of(4, this._user ? 0x82 : 0x02, ka >> 8, ka & 255), mqStr('sc' + randStr(18))];
      if (this._user) parts.push(mqStr(this._user));
      this._raw(mqPacket(0x10, parts));
    };
    ws.onmessage = (ev) => {
      if (this._ws !== ws || typeof ev.data === 'string') return;
      this.lastRx = now();
      this._onBytes(new Uint8Array(ev.data));
    };
    ws.onerror = () => { if (this._ws === ws) this._fail(); };
    ws.onclose = () => { if (this._ws === ws) this._fail(); };
  }

  _onBytes(chunk) {
    let buf = chunk;
    if (this._buf.length) { buf = new Uint8Array(this._buf.length + chunk.length); buf.set(this._buf); buf.set(chunk, this._buf.length); }
    let off = 0;
    for (;;) {
      if (buf.length - off < 2) break;
      let len = 0, mul = 1, i = off + 1, ok = false;
      for (let k = 0; k < 4 && i < buf.length; k++) {
        const b = buf[i++];
        len += (b & 127) * mul; mul *= 128;
        if (!(b & 128)) { ok = true; break; }
      }
      if (!ok) { if (i - off > 4) { this._fail(); return; } break; }
      if (buf.length < i + len) break;
      const first = buf[off], body = buf.subarray(i, i + len);
      off = i + len;
      const ws = this._ws;
      this._onPacket(first >> 4, first & 15, body);
      if (this._ws !== ws || !ws) return; // torn down while handling
    }
    this._buf = off < buf.length ? buf.slice(off) : EMPTY;
  }

  _onPacket(type, flags, body) {
    switch (type) {
      case 2: // CONNACK
        if (body.length < 2 || body[1] !== 0) { this._fail(); return; }
        this._raw(mqPacket(0x82, [Uint8Array.of(0, 1), mqStr(this._in), Uint8Array.of(0)]));
        break;
      case 9: // SUBACK
        if (body.length >= 3 && body[2] === 0x80) { this._fail(); return; }
        if (this.state === 'up') return;
        clearTimeout(this._timer); this._timer = 0;
        this._retry = 0; this.fails = 0;
        this.connectedIn = now() - this._t0;
        clearInterval(this._pingTimer);
        this._pingTimer = setInterval(() => this._keepalive(), this._opts.mqttPingMs);
        this._set('up');
        break;
      case 3: { // PUBLISH
        if (body.length < 2) return;
        const qos = (flags >> 1) & 3, tl = (body[0] << 8) | body[1];
        let p = 2 + tl;
        if (qos) {
          const id0 = body[p], id1 = body[p + 1];
          p += 2;
          this._raw(Uint8Array.of(qos === 1 ? 0x40 : 0x50, 2, id0, id1)); // PUBACK / PUBREC
        }
        if (p > body.length) return;
        if (td.decode(body.subarray(2, 2 + tl)) !== this._in) return;
        let text;
        try { text = td.decode(body.subarray(p)); } catch { return; }
        this._sink.onFrame(text, this);
        break;
      }
      case 6: // PUBREL -> PUBCOMP (only if a broker ever upgrades QoS)
        if (body.length >= 2) this._raw(Uint8Array.of(0x70, 2, body[0], body[1]));
        break;
      default: // PINGRESP (13) and others: lastRx already refreshed
        break;
    }
  }

  _keepalive() {
    if (this.state !== 'up') return;
    if (now() - this.lastRx > this._opts.mqttPingMs * 2 + 3000) { this._fail(); return; }
    this._raw(PINGREQ);
  }

  _raw(bytes) {
    const ws = this._ws;
    if (!ws) return false;
    if (ws.readyState > 1) { this._fail(); return false; } // closing/closed under us
    if (ws.readyState !== 1) return false;
    if (ws.bufferedAmount > 512 * 1024) { this._fail(); return false; } // stuck socket
    try { ws.send(bytes); return true; } catch { this._fail(); return false; }
  }

  send(text) {
    if (this.state !== 'up') return false;
    return this._raw(mqPacket(0x30, [mqStr(this._out), te.encode(text)]));
  }

  // Socket failed / timed out / closed: mark down and retry with backoff.
  _fail() {
    this._drop();
    if (this._stopped) return;
    this.fails++;
    this._set('down');
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this._connect(), backoff(this._retry++));
  }

  _drop() {
    clearInterval(this._pingTimer); this._pingTimer = 0;
    clearTimeout(this._probe); this._probe = 0;
    const ws = this._ws;
    this._ws = null;
    this._buf = EMPTY;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
      // MQTT DISCONNECT first: some brokers (test.mosquitto.org) ignore a bare WebSocket close
      // and would keep the socket half-open until their keepalive expires.
      try { if (ws.readyState === 1) ws.send(DISCONNECT); } catch { /* ignore */ }
      try { ws.close(); } catch { /* ignore */ }
    }
  }

  // Called when the page becomes visible / the network comes back: verify or reconnect now.
  check() {
    if (this._stopped) return;
    if (this.state === 'down') { this._retry = 0; this._connect(); return; }
    if (this.state !== 'up') return;
    if (now() - this.lastRx > 15000) { this._retry = 0; this._connect(); return; }
    const mark = now();
    this._raw(PINGREQ);
    clearTimeout(this._probe);
    this._probe = setTimeout(() => {
      this._probe = 0;
      if (this.state === 'up' && this.lastRx < mark) { this._retry = 0; this._connect(); }
    }, 4000);
  }

  tick() {}

  stop(finalText) {
    if (this._stopped) return;
    if (finalText && this.state === 'up') this.send(finalText);
    this._stopped = true;
    clearTimeout(this._timer); this._timer = 0;
    this._drop();
    this.state = 'down';
  }
}

/* ------------------------------------------------------------------------------------------ */
/* WebRTC data channel via PeerJS (lazy-loaded).                                                */
/* ------------------------------------------------------------------------------------------ */

function rtcSupported() {
  return typeof window !== 'undefined' && typeof document !== 'undefined' &&
    typeof globalThis.RTCPeerConnection === 'function';
}

let peerjsLoad = null;
function loadPeerJS(url) {
  if (typeof window.Peer === 'function') return Promise.resolve(window.Peer);
  if (peerjsLoad) return peerjsLoad;
  peerjsLoad = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = url;
    s.async = true;
    s.onload = () => {
      if (typeof window.Peer === 'function') resolve(window.Peer);
      else { peerjsLoad = null; reject(new Error('PeerJS not found')); }
    };
    s.onerror = () => { peerjsLoad = null; s.remove(); reject(new Error('PeerJS failed to load')); };
    document.head.appendChild(s);
  });
  return peerjsLoad;
}

class RtcTransport {
  constructor(sink, cfg) {
    this.name = 'webrtc';
    this.state = 'down';
    this.sigOpen = false;  // registered with the signalling server (reachable)
    this.fails = 0;
    this.dead = false;
    this.lastRx = 0;
    this._sink = sink;
    this._c = cfg;         // {selfId, otherId, initiator, iceServers, peerjs, url, connectTimeoutMs}
    this._Peer = null;
    this._peer = null;
    this._conn = null;     // open data connection
    this._pend = null;     // outgoing connection being negotiated
    this._timers = new Set();
    this._sigTimer = 0;
    this._dialTimer = 0;
    this._sigRetry = 0;
    this._dialRetry = 0;
    this._stopped = true;
  }
  get reachable() { return this.sigOpen || this.state === 'up'; }
  _set(st) { if (this.state !== st) { this.state = st; this._sink.onState(this); } }
  _log(...a) { this._sink.log('[webrtc]', ...a); }
  _later(fn, ms) {
    const id = setTimeout(() => { this._timers.delete(id); if (!this._stopped) fn(); }, ms);
    this._timers.add(id);
    return id;
  }
  _cancel(id) { if (id) { clearTimeout(id); this._timers.delete(id); } return 0; }

  start() {
    this._stopped = false;
    this._set('connecting');
    this._load();
  }

  _load() {
    loadPeerJS(this._c.url).then((Peer) => {
      if (this._stopped) return;
      this._Peer = Peer;
      this._createPeer();
    }, (e) => {
      if (this._stopped) return;
      this._log('load failed', e && e.message);
      this.fails++;
      this._set('down');
      this._sink.onState(this);
      this._sigTimer = this._later(() => { this._sigTimer = 0; this._load(); }, backoff(this._sigRetry++, 3000, 60000));
    });
  }

  _createPeer() {
    this._sigTimer = this._cancel(this._sigTimer);
    this._destroyPeer();
    let peer;
    try {
      peer = new this._Peer(this._c.selfId, Object.assign({ debug: 0, config: { iceServers: this._c.iceServers } }, this._c.peerjs || {}));
    } catch (e) { this._sigFail(); return; }
    this._peer = peer;
    this._set(this._conn ? 'up' : 'connecting');
    peer.on('open', () => {
      if (this._peer !== peer) return;
      this.sigOpen = true;
      this._sigRetry = 0;
      this.fails = 0;
      this._log('signalling open as', this._c.selfId);
      this._sink.onState(this);
      if (this._c.initiator) this._dial();
    });
    peer.on('connection', (conn) => {
      if (this._peer !== peer) return;
      if (conn.peer !== this._c.otherId) { this._closeConn(conn); return; }
      this._watch(conn);
    });
    peer.on('disconnected', () => {
      if (this._peer !== peer) return;
      this.sigOpen = false;
      this._sink.onState(this);
      if (this._sigTimer) return;
      this._sigTimer = this._later(() => {
        this._sigTimer = 0;
        if (this._peer !== peer) return;
        if (peer.destroyed) { this._createPeer(); return; }
        if (peer.disconnected) { try { peer.reconnect(); } catch { this._sigFail(); } }
      }, backoff(this._sigRetry++, 1000, 30000));
    });
    peer.on('close', () => { if (this._peer === peer) this._sigFail(); });
    peer.on('error', (e) => {
      if (this._peer !== peer) return;
      const type = e && e.type;
      this._log('error', type, e && e.message);
      if (type === 'peer-unavailable') { this._dropPending(); this._scheduleDial(); return; }
      if (type === 'browser-incompatible' || type === 'invalid-id' || type === 'invalid-key' || type === 'ssl-unavailable') {
        this.dead = true; this._destroyPeer(); this.sigOpen = false; this._set('down'); this._sink.onState(this); return;
      }
      if (type === 'webrtc') { this._dropPending(); this._scheduleDial(); return; }
      // 'unavailable-id' (our id still held, e.g. by our own pre-reload page): start over with a
      // fresh Peer after a backoff — unless a data channel is open, then PeerJS only 'disconnected'
      // and our 'disconnected' handler keeps retrying reconnect() without killing the channel.
      // 'network'/'socket-error'/'server-error'...: PeerJS follows up with 'close' (destroyed) or
      // 'disconnected', which drive recovery.
      if ((type === 'unavailable-id' && !this._conn) || peer.destroyed) this._sigFail();
    });
    // registration that never completes (stuck socket) -> start over
    const reg = this._later(() => { if (this._peer === peer && !peer.open && !this.sigOpen && !this._conn) this._sigFail(); }, 20000);
    peer.on('open', () => this._cancel(reg));
  }

  _sigFail() {
    this._destroyPeer();
    if (this._stopped) return;
    this.fails++;
    this._set(this._conn ? 'up' : 'down');
    this._sink.onState(this);
    if (this._sigTimer) return;
    this._sigTimer = this._later(() => { this._sigTimer = 0; this._createPeer(); }, backoff(this._sigRetry++, 2000, 30000));
  }

  _destroyPeer() {
    const peer = this._peer;
    this._peer = null;
    this.sigOpen = false;
    this._dropPending();
    if (this._conn) { const c = this._conn; this._conn = null; this._closeConn(c); }
    if (peer) {
      try { peer.removeAllListeners(); } catch { /* ignore */ }
      try { peer.on('error', () => {}); peer.destroy(); } catch { /* ignore */ }
    }
  }

  _dial() {
    this._dialTimer = this._cancel(this._dialTimer);
    const peer = this._peer;
    if (this._stopped || !peer || !this.sigOpen || peer.disconnected || this._pend || this._conn) return;
    let conn;
    try { conn = peer.connect(this._c.otherId, { reliable: true, serialization: 'raw' }); } catch { conn = null; }
    if (!conn) { this._scheduleDial(); return; }
    this._pend = conn;
    this._watch(conn);
    conn._scTimer = this._later(() => {
      if (this._pend === conn) { this._log('connect timeout'); this._dropPending(); this._scheduleDial(); }
    }, this._c.connectTimeoutMs);
  }

  _scheduleDial(ms) {
    if (!this._c.initiator || this._stopped || this._dialTimer) return;
    this._dialTimer = this._later(() => { this._dialTimer = 0; this._dial(); },
      ms != null ? ms : backoff(this._dialRetry++, 2000, 30000));
  }

  _dropPending() {
    const c = this._pend;
    this._pend = null;
    if (c) this._closeConn(c);
  }

  _closeConn(conn) {
    if (conn._scTimer) conn._scTimer = this._cancel(conn._scTimer);
    try { conn.removeAllListeners(); } catch { /* ignore */ }
    try { conn.on('error', () => {}); conn.close(); } catch { /* ignore */ }
  }

  _watch(conn) {
    const down = () => {
      if (conn === this._pend) { this._pend = null; this._closeConn(conn); this._scheduleDial(); return; }
      if (conn !== this._conn) { this._closeConn(conn); return; }
      this._conn = null;
      this._closeConn(conn);
      this._log('data channel closed');
      this._set(this._peer ? 'connecting' : 'down');
      this._scheduleDial(1000);
    };
    conn.on('open', () => {
      if (this._stopped) { this._closeConn(conn); return; }
      if (conn._scTimer) conn._scTimer = this._cancel(conn._scTimer);
      if (this._pend === conn) this._pend = null;
      if (this._conn && this._conn !== conn) { const old = this._conn; this._conn = null; this._closeConn(old); }
      this._conn = conn;
      this._dialRetry = 0;
      this._discAt = 0;
      this.lastRx = now();
      this._log('data channel open');
      this._set('up');
    });
    conn.on('data', (d) => {
      if (conn !== this._conn) return;
      this.lastRx = now();
      if (typeof d === 'string') this._sink.onFrame(d, this);
    });
    conn.on('close', down);
    conn.on('error', down);
    conn.on('iceStateChanged', (st) => { if (conn === this._conn) this._discAt = st === 'disconnected' ? now() : 0; });
  }

  send(text) {
    const c = this._conn;
    if (!c || !c.open) return false;
    try { c.send(text); return true; } catch { return false; }
  }

  // Periodic health check: recycle a channel that looks open but carries nothing.
  tick(t) {
    const c = this._conn;
    if (!c || this.state !== 'up') return;
    if ((this._discAt && t - this._discAt > 8000) || t - this.lastRx > 15000) {
      this._log('channel stale, recycling');
      this._conn = null;
      this._closeConn(c);
      this._set(this._peer ? 'connecting' : 'down');
      this._scheduleDial(500);
    }
  }

  check() {
    if (this._stopped) return;
    const peer = this._peer;
    if (!this._Peer) return; // still loading
    if (!peer || peer.destroyed) { this._sigTimer = this._cancel(this._sigTimer); this._createPeer(); return; }
    if (peer.disconnected) { try { peer.reconnect(); } catch { this._sigFail(); return; } }
    if (this._conn && now() - this.lastRx > 10000) this.tick(now() + 60000);
    this.kick();
  }

  // The session just learned (over a relay) that the peer exists: dial now instead of waiting
  // for the backoff timer.
  kick() {
    if (this._stopped || !this._c.initiator || this._conn || this._pend) return;
    this._dialRetry = 0;
    this._dial();
  }

  stop(finalText) {
    if (this._stopped) return;
    if (finalText) this.send(finalText);
    this._stopped = true;
    for (const id of this._timers) clearTimeout(id);
    this._timers.clear();
    this._sigTimer = this._dialTimer = 0;
    this.state = 'down';
    // give the 'bye' a moment to leave before tearing the channel down
    if (finalText && this._conn) setTimeout(() => this._destroyPeer(), 150);
    else this._destroyPeer();
  }
}

/* ------------------------------------------------------------------------------------------ */
/* NetSession                                                                                   */
/* ------------------------------------------------------------------------------------------ */

export class NetSession {
  constructor(opts) {
    const o = Object.assign({}, DEFAULTS, opts || {});
    this._o = o;
    this._epoch = randStr(10);
    this._role = null;
    this._me = '';            // 'h' | 'g'
    this._other = '';
    this._closed = false;
    this._ls = Object.create(null);
    this._ts = [];
    this._peer = null;        // {epoch, confirmed, present, lastHeard, byeAt, restarted}
    this._everConfirmed = false;
    this._retired = new Set();
    this._fullSentAt = new Map();
    this._contests = new Map();
    this._fullEmitted = false;
    this._inExpect = 1;
    this._inBuf = new Map();
    this._outNext = 1;
    this._outQ = [];          // [{s, d, n}]
    this._lastHello = 0;
    this._helloTimer = 0;
    this._ackTimer = 0;
    this._tickTimer = 0;
    this._pending = null;
    this._pendTimer = 0;
    this._statusKey = '';
    this._unlisten = null;
    this._stats = { framesIn: 0, dupMsgs: 0, msgsIn: 0, msgsOut: 0, retransmits: 0 };
  }

  get role() { return this._role; }
  get peerPresent() { return !!(this._peer && this._peer.present); }

  on(event, cb) {
    if (typeof cb !== 'function') return () => {};
    (this._ls[event] || (this._ls[event] = new Set())).add(cb);
    return () => { const s = this._ls[event]; if (s) s.delete(cb); };
  }

  _emit(event, ...args) {
    if (this._closed) return;
    const set = this._ls[event];
    if (!set) return;
    for (const cb of [...set]) {
      try { cb(...args); } catch (e) { console.error('[net] listener error', e); }
      if (this._closed) return;
    }
  }

  _log(...a) { if (this._o.debug) console.log('[net]', this._role, this._epoch, ...a); }

  host(code) { return this._start('host', code); }
  join(code) { return this._start('guest', code); }

  _start(role, rawCode) {
    if (this._closed) return Promise.reject(netError('closed', 'session closed'));
    if (this._role) return Promise.reject(netError('busy', 'session already started'));
    const code = normalizeRoomCode(rawCode);
    if (code.length < 3 || code.length > 32) return Promise.reject(netError('bad-code', 'invalid room code'));
    const o = this._o;
    this._role = role;
    this._me = role === 'host' ? 'h' : 'g';
    this._other = role === 'host' ? 'g' : 'h';
    const appId = String(o.appId || DEFAULTS.appId);
    const room = roomHash(appId + '|' + code);
    const want = new Set(o.transports || DEFAULTS.transports);
    const sink = {
      onState: (t) => this._onTransportState(t),
      onFrame: (text, t) => this._onFrame(text, t),
      log: (...a) => this._log(...a),
    };
    if (want.has('webrtc') && rtcSupported()) {
      const pid = appId.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') + '-' + room;
      this._ts.push(new RtcTransport(sink, {
        selfId: pid + '-' + this._me,
        otherId: pid + '-' + this._other,
        initiator: role === 'guest',
        iceServers: o.iceServers,
        peerjs: o.peerjs,
        url: o.peerjsUrl || new URL('../vendor/net/peerjs.min.js', import.meta.url).href,
        connectTimeoutMs: o.rtcConnectTimeoutMs,
      }));
    }
    if (want.has('mqtt') && typeof WebSocket === 'function') {
      const base = appId.replace(/[+#\u0000]/g, '_') + '/' + room + '/';
      const seen = new Set();
      for (const url of o.brokers || []) {
        if (seen.has(url)) continue;
        seen.add(url);
        this._ts.push(new MqttTransport(sink, url, base + this._other, base + this._me, o));
      }
    }
    if (!this._ts.length) {
      this.close();
      return Promise.reject(netError('no-transport', 'no usable transport in this environment'));
    }
    const p = new Promise((resolve, reject) => { this._pending = { resolve, reject }; });
    this._pendTimer = setTimeout(() => this._failStart(), o.connectTimeoutMs);
    this._listenWindow();
    this._tickTimer = setInterval(() => this._tick(), 1000);
    this._emitStatus();
    for (const t of this._ts) { if (!this._closed) t.start(); }
    return p;
  }

  _failStart() {
    if (!this._pending) return;
    const p = this._pending;
    this._pending = null;
    clearTimeout(this._pendTimer);
    this._pendTimer = 0;
    this.close();
    p.reject(netError('no-transport', 'could not reach any server'));
  }

  _checkPending() {
    if (!this._pending) return;
    if (this._ts.some((t) => t.reachable)) {
      const p = this._pending;
      this._pending = null;
      clearTimeout(this._pendTimer);
      this._pendTimer = 0;
      p.resolve();
    } else if (this._ts.every((t) => t.dead || t.fails >= 2)) {
      this._failStart();
    }
  }

  _listenWindow() {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const wake = () => this._wake();
    const vis = () => { if (typeof document !== 'undefined' && document.visibilityState === 'visible') this._wake(); };
    const hide = () => { if (this._role) this._xmit({ t: 'by', o: this._peer ? this._peer.epoch : undefined }); };
    window.addEventListener('online', wake);
    window.addEventListener('pageshow', wake);
    window.addEventListener('pagehide', hide);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', vis);
    this._unlisten = () => {
      window.removeEventListener('online', wake);
      window.removeEventListener('pageshow', wake);
      window.removeEventListener('pagehide', hide);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', vis);
    };
  }

  _wake() {
    if (this._closed || !this._role) return;
    this._log('wake');
    for (const t of this._ts) t.check();
    const p = this._peer, t = now();
    if (p && p.present) p.lastHeard = Math.max(p.lastHeard, t - this._o.peerTimeoutMs + WAKE_GRACE_MS);
    this._sendHello();
    if (p && p.confirmed && this._outQ.length) this._retransmit();
  }

  /* ---------------- transports -> session ---------------- */

  _onTransportState(t) {
    if (this._closed) return;
    this._log('transport', t.name, t.state, t.sigOpen ? '(signalling)' : '');
    if (t.state === 'up') {
      this._sendHello(t);
      const p = this._peer;
      if (p && p.confirmed && this._outQ.length) this._retransmit(t);
    }
    this._emitStatus();
    this._checkPending();
  }

  _status() {
    return {
      online: this._ts.some((t) => t.reachable),
      transports: this._ts.map((t) => ({ name: t.name, state: t.state })),
      direct: this._ts.some((t) => t.name === 'webrtc' && t.state === 'up'),
    };
  }

  /** Current status snapshot (same shape as the 'status' event). */
  get status() { return this._status(); }

  _emitStatus() {
    const s = this._status();
    const key = JSON.stringify(s);
    if (key === this._statusKey) return;
    this._statusKey = key;
    this._emit('status', s);
  }

  // Serialise once and send over every transport that is up (or only `only`).
  _xmit(frame, only) {
    if (!this._role) return 0;
    frame.v = 1;
    frame.f = this._epoch;
    frame.r = this._me;
    const text = JSON.stringify(frame);
    let n = 0;
    for (const t of this._ts) {
      if (only && t !== only) continue;
      if (t.state === 'up' && t.send(text)) n++;
    }
    return n;
  }

  _sendHello(only) {
    const p = this._peer;
    const f = { t: 'hi' };
    if (p) f.o = p.epoch;
    if (p && p.confirmed) f.a = this._inExpect - 1;
    this._xmit(f, only);
    if (!only) this._lastHello = now();
  }

  _helloSoon() {
    if (this._helloTimer || this._closed) return;
    const wait = Math.max(30, 300 - (now() - this._lastHello));
    this._helloTimer = setTimeout(() => { this._helloTimer = 0; if (!this._closed) this._sendHello(); }, wait);
  }

  _ackSoon() {
    if (this._ackTimer || this._closed) return;
    this._ackTimer = setTimeout(() => {
      this._ackTimer = 0;
      const p = this._peer;
      if (!this._closed && p && p.confirmed) this._xmit({ t: 'k', o: p.epoch, a: this._inExpect - 1 });
    }, 25);
  }

  _sendFull(E) {
    const t = now(), last = this._fullSentAt.get(E) || 0;
    if (t - last < 1500) return;
    this._fullSentAt.set(E, t);
    this._log('room full ->', E);
    this._xmit({ t: 'fu', o: E });
  }

  _onFrame(text, tr) {
    if (this._closed || !this._role) return;
    let F;
    try { F = JSON.parse(text); } catch { return; }
    if (!F || typeof F !== 'object' || F.v !== 1 || typeof F.t !== 'string' || typeof F.f !== 'string' ||
        F.f.length > 40 || F.f === this._epoch || F.r !== this._other) return;
    this._stats.framesIn++;
    const t = now(), E = F.f, me = this._epoch;
    if (F.o != null && F.o !== me) return;           // addressed to another instance
    const toMe = F.o === me;

    if (F.t === 'fu') { if (toMe) this._onRoomFull(E); return; }
    if (this._retired.has(E)) { if (F.t !== 'by') this._sendFull(E); return; }

    let p = this._peer;
    if (F.t === 'by') {
      this._contests.delete(E);
      if (p && p.epoch === E) {
        p.byeAt = t;
        if (!p.confirmed) p.lastHeard = 0;           // a newcomer may take the seat at once
        if (p.present) { p.present = false; this._log('peer bye'); this._emit('peer', false, { restarted: false }); }
      }
      return;
    }

    if (!p) p = this._lock(E);
    else if (p.epoch !== E) {
      if (!p.confirmed) {
        // Tentative lock: switch to a newcomer that already addressed us, or when the tentative
        // peer has gone quiet (it vanished before the handshake completed).
        if (!toMe && t - p.lastHeard < this._o.heartbeatMs * 1.5) return;
        p = this._lock(E);
      } else if (!p.present) p = this._lock(E);
      else { this._contest(E); return; }
    } else if (p.byeAt && t - p.byeAt < BYE_QUIET_MS) return;

    p.lastHeard = t;
    if (!toMe) { this._helloSoon(); return; }        // peer has not locked onto us yet

    if (!p.confirmed) {
      p.confirmed = true;
      p.present = true;
      p.byeAt = 0;
      this._everConfirmed = true;
      // A replacement instance only gets what the app sends from its 'peer' event on.
      if (p.restarted) { this._outQ = []; this._outNext = 1; }
      this._log('peer confirmed', E, p.restarted ? '(restarted)' : '');
      this._helloSoon();
      this._kickRtc();
      this._emit('peer', true, { restarted: p.restarted });
      if (this._closed || this._peer !== p) return;
      if (this._outQ.length) this._retransmit();
    } else if (!p.present) {
      p.present = true;
      p.byeAt = 0;
      this._log('peer back');
      this._kickRtc();
      this._emit('peer', true, { restarted: false });
      if (this._closed || this._peer !== p) return;
      if (this._outQ.length) this._retransmit();
    }

    if (typeof F.a === 'number') this._onAck(F.a);
    switch (F.t) {
      case 'm': this._onData(F.m, p); break;
      case 'pi': this._xmit({ t: 'po', o: E, n: F.n }); break;
      case 'po': this._onPong(F.n); break;
      default: break;
    }
  }

  _kickRtc() { for (const t of this._ts) if (t.kick) t.kick(); }

  // Lock onto peer instance E (tentatively, until it addresses us). Resets ordering state.
  _lock(E) {
    const prev = this._peer;
    if (prev && prev.confirmed) {
      this._retired.add(prev.epoch);
      this._outQ = [];          // unacked messages were for the old instance: dropped
      this._outNext = 1;
    }
    this._log('lock', E, prev ? '(replacing ' + prev.epoch + ')' : '');
    this._peer = {
      epoch: E, confirmed: false, present: prev ? prev.present : false,
      lastHeard: now(), byeAt: 0, restarted: this._everConfirmed,
    };
    this._inExpect = 1;
    this._inBuf.clear();
    this._contests.clear();
    this._helloSoon();
    return this._peer;
  }

  // Another instance wants the seat while our confirmed peer seems present: ping the seated peer;
  // if it answers, the newcomer gets 'room-full', otherwise (after contestMs) it takes the seat.
  _contest(E) {
    const t = now();
    let c = this._contests.get(E);
    if (c && c.alive && t - c.decidedAt > 60000) { this._contests.delete(E); c = null; }
    if (!c) {
      c = { start: t, nonce: randStr(8), alive: false, decidedAt: 0, lastPing: 0 };
      this._contests.set(E, c);
      this._log('contest', E);
    }
    if (c.alive) { this._sendFull(E); return; }
    if (t - c.lastPing >= 1000) { c.lastPing = t; this._xmit({ t: 'pi', o: this._peer.epoch, n: c.nonce }); }
  }

  _onPong(n) {
    for (const [E, c] of this._contests) {
      if (!c.alive && c.nonce === n) { c.alive = true; c.decidedAt = now(); this._sendFull(E); }
    }
  }

  _onRoomFull(E) {
    const p = this._peer;
    if (p && p.epoch === E) {
      this._peer = null;
      this._inBuf.clear();
      this._inExpect = 1;
      if (p.present) this._emit('peer', false, { restarted: false });
    }
    if (!this._fullEmitted) {
      this._fullEmitted = true;
      this._log('room full');
      this._emit('error', netError('room-full', 'this room already has two players'));
    }
  }

  _onAck(a) {
    if (!(a < this._outNext)) return;
    const q = this._outQ;
    let i = 0;
    while (i < q.length && q[i].s <= a) i++;
    if (i) q.splice(0, i);
  }

  _onData(items, p) {
    if (!Array.isArray(items)) return;
    for (const it of items) {
      if (!Array.isArray(it) || typeof it[0] !== 'number') continue;
      const s = it[0];
      if (s < this._inExpect || this._inBuf.has(s)) { this._stats.dupMsgs++; continue; }
      if (s > this._inExpect + 10000) continue;
      this._inBuf.set(s, it[1]);
    }
    while (this._inBuf.has(this._inExpect)) {
      const d = this._inBuf.get(this._inExpect);
      this._inBuf.delete(this._inExpect);
      this._inExpect++;
      this._stats.msgsIn++;
      this._emit('message', d);
      if (this._closed || this._peer !== p) return;
    }
    this._ackSoon();
  }

  /* ---------------- app API ---------------- */

  send(msg) {
    if (this._closed) return;
    let json;
    try { json = JSON.stringify(msg); } catch (e) { throw netError('bad-message', 'message is not JSON-serialisable'); }
    if (json === undefined) throw netError('bad-message', 'message is not JSON-serialisable');
    if (json.length > MAX_MSG) throw netError('bad-message', 'message too large');
    const item = { s: this._outNext++, d: JSON.parse(json), n: json.length + 12, at: 0 };
    this._outQ.push(item);
    this._stats.msgsOut++;
    const p = this._peer;
    if (p && p.confirmed) this._sendData([item]);
  }

  _sendData(items, only) {
    const p = this._peer;
    if (!p || !p.confirmed || !items.length) return;
    let batch = [], size = 0;
    const flush = () => {
      if (!batch.length) return;
      this._xmit({ t: 'm', o: p.epoch, a: this._inExpect - 1, m: batch }, only);
      batch = []; size = 0;
    };
    const t = now();
    for (const it of items) {
      if (batch.length && size + it.n > CHUNK) flush();
      batch.push([it.s, it.d]);
      size += it.n;
      if (!only) it.at = t;
    }
    flush();
  }

  _retransmit(only) {
    if (!this._outQ.length) return;
    this._stats.retransmits++;
    this._sendData(this._outQ.slice(), only);
  }

  _tick() {
    if (this._closed) return;
    const t = now(), o = this._o, p = this._peer;
    for (const tr of this._ts) tr.tick(t);
    if (t - this._lastHello >= o.heartbeatMs) this._sendHello();
    if (p && p.present && t - p.lastHeard > o.peerTimeoutMs) {
      p.present = false;
      this._log('peer timeout');
      this._emit('peer', false, { restarted: false });
      if (this._closed) return;
    }
    for (const [E, c] of this._contests) {
      const cur = this._peer;
      if (c.alive) { if (t - c.decidedAt > 60000) this._contests.delete(E); continue; }
      if (!cur || !cur.confirmed || !cur.present) { this._contests.delete(E); continue; }
      if (t - c.start >= o.contestMs) {
        this._log('seated peer silent, newcomer takes the seat', E);
        this._lock(E);
        break;
      }
      if (t - c.lastPing >= 1000) { c.lastPing = t; this._xmit({ t: 'pi', o: cur.epoch, n: c.nonce }); }
    }
    // retransmit everything unacked once the oldest unacked message is overdue
    const q = this._peer;
    if (q && q.confirmed && this._outQ.length &&
        t - this._outQ[0].at >= (q.present ? o.retransmitMs : o.retransmitMs * 3)) this._retransmit();
    if (this._fullSentAt.size > 50) this._fullSentAt.clear();
  }

  close() {
    if (this._closed) return;
    const bye = this._role ? JSON.stringify({ t: 'by', o: this._peer ? this._peer.epoch : undefined, v: 1, f: this._epoch, r: this._me }) : null;
    this._closed = true;
    clearInterval(this._tickTimer);
    clearTimeout(this._helloTimer);
    clearTimeout(this._ackTimer);
    clearTimeout(this._pendTimer);
    this._tickTimer = this._helloTimer = this._ackTimer = this._pendTimer = 0;
    if (this._unlisten) { this._unlisten(); this._unlisten = null; }
    for (const t of this._ts) { try { t.stop(bye); } catch { /* ignore */ } }
    this._outQ = [];
    this._inBuf.clear();
    this._contests.clear();
    if (this._pending) {
      const p = this._pending;
      this._pending = null;
      p.reject(netError('closed', 'session closed'));
    }
  }
}

// Internals exposed for tests/tools only (not part of the app contract).
export const _internals = { MqttTransport, roomHash, DEFAULT_BROKERS, DEFAULT_ICE };
