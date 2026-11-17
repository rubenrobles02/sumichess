// SumiChess — tests/net.test.mjs
// End-to-end test of js/net.js against the REAL public MQTT brokers (Node 22+: global WebSocket,
// no WebRTC -> the session must degrade to the MQTT relays). Run: node tests/net.test.mjs
// Exit code 0 = all checks passed. Needs internet access.

import { NetSession, generateRoomCode, normalizeRoomCode, isValidRoomCode, _internals } from '../js/net.js';

const T0 = Date.now();
const ts = () => ((Date.now() - T0) / 1000).toFixed(1).padStart(6) + 's';
let failures = 0, passes = 0;
function check(label, ok, detail = '') {
  if (ok) passes++; else failures++;
  console.log(`${ts()} ${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`);
  return ok;
}
const info = (...a) => console.log(ts(), '      ', ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) { if (cond()) return true; await sleep(25); }
  return cond();
}

// Records everything a session emits.
function track(name, s) {
  const r = { name, s, peer: [], msgs: [], errors: [], status: null };
  s.on('peer', (present, inf) => { r.peer.push({ present, restarted: !!(inf && inf.restarted), at: Date.now() }); });
  s.on('message', (m) => r.msgs.push({ m, at: Date.now() }));
  s.on('error', (e) => r.errors.push(e));
  s.on('status', (st) => { r.status = st; });
  return r;
}
const lastPeer = (r) => r.peer.length ? r.peer[r.peer.length - 1] : null;
function inOrderExactlyOnce(list, tag, n) {
  const got = list.filter((x) => x.m.k === tag).map((x) => x.m.i);
  const ok = got.length === n && got.every((v, i) => v === i);
  return { ok, detail: `${got.length}/${n} received${ok ? ', exact order' : ', got ' + JSON.stringify(got.slice(0, 80))}` };
}
// Simulates a crashed/reloaded page: sockets die without any 'bye'.
function crash(s) { for (const t of s._ts) t.stop(); s.close(); }

const watchdog = setTimeout(() => { console.log('WATCHDOG: test took too long'); process.exit(2); }, 240000);

try {
  /* ---------------- 0. room codes ---------------- */
  {
    const codes = Array.from({ length: 3000 }, generateRoomCode);
    check('generateRoomCode: 5 chars, unambiguous alphabet', codes.every((c) => /^[2-9A-HJKMNP-Z]{5}$/.test(c) && isValidRoomCode(c)));
    check('generateRoomCode: varied', new Set(codes).size > 2990);
    check('normalizeRoomCode', normalizeRoomCode(' ab-c d7 ') === 'ABCD7' && !isValidRoomCode('AB0CD') && !isValidRoomCode('ABCD'));
  }

  /* ---------------- 1. live broker probe ---------------- */
  const brokers = _internals.DEFAULT_BROKERS;
  const probe = await Promise.all(brokers.map((url) => new Promise((resolve) => {
    const topic = 'sumichess-probe/' + Math.random().toString(36).slice(2);
    const t0 = Date.now();
    let up = 0, sent = 0, done = false;
    const fin = (r) => { if (done) return; done = true; clearTimeout(to); tr.stop(); resolve({ url, ...r }); };
    const tr = new _internals.MqttTransport({
      onState(t) { if (t.state === 'up' && !up) { up = Date.now() - t0; sent = Date.now(); t.send('echo'); } },
      onFrame(text) { if (text === 'echo') fin({ ok: true, connectMs: up, rttMs: Date.now() - sent }); },
      log() {},
    }, url, topic, topic, { mqttConnectTimeoutMs: 10000, mqttPingMs: 10000 });
    const to = setTimeout(() => fin({ ok: false, connectMs: up }), 12000);
    tr.start();
  })));
  for (const p of probe) {
    check(`broker alive: ${p.url}`, p.ok, p.ok ? `connect+subscribe ${p.connectMs} ms, publish->deliver round trip ${p.rttMs} ms` : 'no echo within 12 s');
  }
  check('at least 2 default brokers alive', probe.filter((p) => p.ok).length >= 2);

  /* ---------------- 1b. each broker alone carries a whole session ---------------- */
  const solo = await Promise.all(brokers.map(async (url) => {
    const c = generateRoomCode(), N = 30;
    const h = new NetSession({ brokers: [url] }), g = new NetSession({ brokers: [url] });
    const hm = [], gm = [];
    h.on('message', (m) => hm.push(m.i)); g.on('message', (m) => gm.push(m.i));
    const t0 = Date.now();
    try {
      await Promise.all([h.host(c), g.join(c)]);
      const met = await waitFor(() => h.peerPresent && g.peerPresent, 20000);
      const tPeer = Date.now() - t0;
      for (let i = 0; i < N; i++) { h.send({ i }); g.send({ i }); }
      await waitFor(() => hm.length >= N && gm.length >= N, 20000);
      const ok = met && hm.length === N && gm.length === N && hm.every((v, i) => v === i) && gm.every((v, i) => v === i);
      return { url, ok, detail: `peer after ${tPeer} ms, ${N}+${N} msgs ok=${ok}, retransmit rounds ${h._stats.retransmits + g._stats.retransmits}` };
    } catch (e) {
      return { url, ok: false, detail: String(e.code || e) };
    } finally { h.close(); g.close(); }
  }));
  for (const r of solo) check(`broker alone carries a session: ${r.url}`, r.ok, r.detail);

  /* ---------------- 2. rejection when nothing is reachable ---------------- */
  {
    const s = new NetSession({ brokers: ['wss://127.0.0.1:9/mqtt'] });
    const t0 = Date.now();
    let code = null;
    try { await s.host(generateRoomCode()); } catch (e) { code = e.code; }
    check('host() rejects with no-transport when every server is unreachable', code === 'no-transport', `${Date.now() - t0} ms`);
    let code2 = null;
    try { await new NetSession().join('!!'); } catch (e) { code2 = e.code; }
    check('join() rejects a bad code', code2 === 'bad-code');
  }

  /* ---------------- 2b. a guest that vanishes mid-handshake must not block the seat ---------------- */
  {
    const c = generateRoomCode();
    const h = track('h0', new NetSession());
    await h.s.host(c);
    const deaf = new NetSession();
    deaf._onFrame = () => {};            // announces itself but never completes the handshake
    await deaf.join(c);
    await waitFor(() => h.s._peer && h.s._peer.epoch === deaf._epoch, 10000);
    crash(deaf);
    const g = track('g0', new NetSession());
    const t0 = Date.now();
    await g.s.join(c);
    const ok = await waitFor(() => h.s.peerPresent && g.s.peerPresent, 20000);
    check('a guest that vanished before the handshake completed does not block the seat', ok && h.peer.length === 1 && !h.peer[0].restarted, `${Date.now() - t0} ms`);
    h.s.close(); g.s.close();
  }

  /* ---------------- 3. guest first, host later, queued early messages ---------------- */
  const code = generateRoomCode();
  info('room code', code);
  const G = track('guest', new NetSession());
  let t0 = Date.now();
  await G.s.join(code);
  check('join() resolves with nobody hosting yet', true, `${Date.now() - t0} ms; status ${JSON.stringify(G.s.status.transports.map((t) => t.state))}`);
  check('role getter', G.s.role === 'guest' && G.s.peerPresent === false);
  for (let i = 0; i < 3; i++) G.s.send({ k: 'early', i });
  await sleep(1500);
  const H = track('host', new NetSession());
  t0 = Date.now();
  await H.s.host(code);
  info(`host() resolved in ${Date.now() - t0} ms`);
  const okPeer = await waitFor(() => H.s.peerPresent && G.s.peerPresent, 15000);
  check("both sides get 'peer' true", okPeer && lastPeer(H)?.present && lastPeer(G)?.present, `${Date.now() - t0} ms after host()`);
  check("first 'peer' event is not flagged restarted", lastPeer(H)?.restarted === false && lastPeer(G)?.restarted === false);
  await waitFor(() => H.msgs.length >= 3, 8000);
  const early = inOrderExactlyOnce(H.msgs, 'early', 3);
  check('messages sent before the host existed are delivered, in order', early.ok, early.detail);
  await waitFor(() => H.status && H.status.transports.every((t) => t.state === 'up') && G.status.transports.every((t) => t.state === 'up'), 15000);
  check('status: online, all relays up, no direct (Node)', H.status?.online && !H.status.direct && H.status.transports.every((t) => t.state === 'up'), JSON.stringify(H.status));

  /* ---------------- 4. 50 messages each way, burst ---------------- */
  {
    const dup0 = H.s._stats.dupMsgs + G.s._stats.dupMsgs;
    t0 = Date.now();
    for (let i = 0; i < 50; i++) { H.s.send({ k: 'h1', i, t: Date.now() }); G.s.send({ k: 'g1', i, t: Date.now() }); }
    await waitFor(() => H.msgs.filter((x) => x.m.k === 'g1').length >= 50 && G.msgs.filter((x) => x.m.k === 'h1').length >= 50, 20000);
    await sleep(1500); // let late duplicates arrive
    const a = inOrderExactlyOnce(G.msgs, 'h1', 50), b = inOrderExactlyOnce(H.msgs, 'g1', 50);
    check('50 host->guest messages: exactly once, in order', a.ok, a.detail);
    check('50 guest->host messages: exactly once, in order', b.ok, b.detail);
    const lat = G.msgs.filter((x) => x.m.k === 'h1').map((x) => x.at - x.m.t);
    info(`burst delivered in ${Date.now() - t0 - 1500} ms; latency avg ${Math.round(lat.reduce((s, v) => s + v, 0) / lat.length)} ms, max ${Math.max(...lat)} ms`);
    const dups = H.s._stats.dupMsgs + G.s._stats.dupMsgs - dup0;
    check('multi-broker duplicates were received and suppressed', dups > 0, `${dups} duplicate copies dropped`);
  }

  /* ---------------- 5. kill one broker socket on each side mid-stream ---------------- */
  {
    const hk = H.s._ts[0], gk = G.s._ts[1];
    for (let i = 0; i < 50; i++) {
      if (i === 10) { info(`killing host socket ${hk.name}`); hk._ws && hk._ws.close(); }
      if (i === 25) { info(`killing guest socket ${gk.name}`); gk._ws && gk._ws.close(); }
      H.s.send({ k: 'h2', i }); G.s.send({ k: 'g2', i });
      await sleep(30);
    }
    await waitFor(() => H.msgs.filter((x) => x.m.k === 'g2').length >= 50 && G.msgs.filter((x) => x.m.k === 'h2').length >= 50, 20000);
    await sleep(1000);
    const a = inOrderExactlyOnce(G.msgs, 'h2', 50), b = inOrderExactlyOnce(H.msgs, 'g2', 50);
    check('one broker killed mid-stream: host->guest nothing lost/duplicated', a.ok, a.detail);
    check('one broker killed mid-stream: guest->host nothing lost/duplicated', b.ok, b.detail);
    const back = await waitFor(() => hk.state === 'up' && gk.state === 'up', 30000);
    check('killed transports reconnect by themselves', back, `${hk.name}=${hk.state}, ${gk.name}=${gk.state}`);
    check("no spurious 'peer' events during broker loss", H.peer.length === 1 && G.peer.length === 1);
  }

  /* ---------------- 6. total outage on the host side ---------------- */
  {
    info('killing ALL host sockets');
    for (const t of H.s._ts) t._ws && t._ws.close();
    for (let i = 0; i < 10; i++) { H.s.send({ k: 'h3', i }); G.s.send({ k: 'g3', i }); }
    const off = await waitFor(() => H.status.online === false, 6000);
    check('host status goes offline (sockets detected dead)', off, JSON.stringify(H.status.transports.map((t) => t.state)));
    t0 = Date.now();
    await waitFor(() => H.msgs.filter((x) => x.m.k === 'g3').length >= 10 && G.msgs.filter((x) => x.m.k === 'h3').length >= 10, 30000);
    await sleep(1000);
    const a = inOrderExactlyOnce(G.msgs, 'h3', 10), b = inOrderExactlyOnce(H.msgs, 'g3', 10);
    check('messages queued during a total outage are flushed after reconnect', a.ok, a.detail + `, ${Date.now() - t0 - 1000} ms`);
    check('messages the peer sent while we were offline are retransmitted', b.ok, b.detail);
    check("peer stays present across a short outage", H.s.peerPresent && G.s.peerPresent && H.peer.length === 1);
  }

  /* ---------------- 7. third device gets room-full (as guest and as host) ---------------- */
  {
    const X = track('intruder-guest', new NetSession());
    await X.s.join(code);
    const gotFull = await waitFor(() => X.errors.some((e) => e.code === 'room-full'), 20000);
    check("third device (guest) gets 'error' room-full", gotFull, X.errors.map((e) => e.code).join(','));
    check("third device never sees 'peer' true", !X.peer.some((p) => p.present));
    X.s.close();
    const Y = track('intruder-host', new NetSession());
    await Y.s.host(code);
    const gotFull2 = await waitFor(() => Y.errors.some((e) => e.code === 'room-full'), 20000);
    check("second host on the same code gets room-full", gotFull2);
    check("second host never sees 'peer' true", !Y.peer.some((p) => p.present));
    Y.s.close();
    H.s.send({ k: 'h4', i: 0 }); G.s.send({ k: 'g4', i: 0 });
    await waitFor(() => H.msgs.some((x) => x.m.k === 'g4') && G.msgs.some((x) => x.m.k === 'h4'), 10000);
    check('original pair unaffected by intruders', H.peer.length === 1 && G.peer.length === 1 &&
      inOrderExactlyOnce(G.msgs, 'h4', 1).ok && inOrderExactlyOnce(H.msgs, 'g4', 1).ok);
  }

  /* ---------------- 8. guest page crash/reload without 'bye' -> epoch reset ---------------- */
  let G2;
  {
    crash(G.s);
    info('guest crashed (no bye); host sends 2 messages into the void');
    H.s.send({ k: 'void', i: 0 }); H.s.send({ k: 'void', i: 1 });
    await sleep(500);
    G2 = track('guest-reloaded', new NetSession());
    t0 = Date.now();
    await G2.s.join(code);
    const ok = await waitFor(() => H.peer.length >= 2 && G2.s.peerPresent, 20000);
    const hp = lastPeer(H);
    check("host gets 'peer' true (restarted) for the reloaded guest", ok && hp.present && hp.restarted, `${Date.now() - t0} ms after join; host peer events ${JSON.stringify(H.peer.map((p) => [p.present, p.restarted]))}`);
    check("reloaded guest gets 'peer' true", G2.s.peerPresent && lastPeer(G2).restarted === false);
    for (let i = 0; i < 10; i++) { H.s.send({ k: 'h5', i }); G2.s.send({ k: 'g5', i }); }
    await waitFor(() => H.msgs.filter((x) => x.m.k === 'g5').length >= 10 && G2.msgs.filter((x) => x.m.k === 'h5').length >= 10, 15000);
    await sleep(1000);
    const a = inOrderExactlyOnce(G2.msgs, 'h5', 10), b = inOrderExactlyOnce(H.msgs, 'g5', 10);
    check('after restart host->guest ordering restarts cleanly', a.ok, a.detail);
    check('after restart guest->host ordering restarts cleanly', b.ok, b.detail);
    check('unacked messages for the dead instance were discarded (documented)', !G2.msgs.some((x) => x.m.k === 'void'));
  }

  /* ---------------- 9. clean close + rejoin (bye path) ---------------- */
  let G3;
  {
    const n0 = H.peer.length;
    t0 = Date.now();
    G2.s.close();
    const gone = await waitFor(() => H.peer.length > n0 && !H.s.peerPresent, 8000);
    check("close() -> other side sees 'peer' false quickly", gone, `${Date.now() - t0} ms`);
    G3 = track('guest-rejoined', new NetSession());
    t0 = Date.now();
    await G3.s.join(code);
    const ok = await waitFor(() => H.s.peerPresent && G3.s.peerPresent, 15000);
    check("rejoin after close: 'peer' true (restarted) without waiting for timeouts", ok && lastPeer(H).restarted, `${Date.now() - t0} ms`);
    for (let i = 0; i < 5; i++) { H.s.send({ k: 'h6', i }); G3.s.send({ k: 'g6', i }); }
    await waitFor(() => H.msgs.filter((x) => x.m.k === 'g6').length >= 5 && G3.msgs.filter((x) => x.m.k === 'h6').length >= 5, 15000);
    check('messages flow after rejoin', inOrderExactlyOnce(G3.msgs, 'h6', 5).ok && inOrderExactlyOnce(H.msgs, 'g6', 5).ok);
  }

  /* ---------------- 10. host restart seen by the guest ---------------- */
  {
    t0 = Date.now();
    H.s.close();
    const gone = await waitFor(() => !G3.s.peerPresent, 8000);
    check("host close() -> guest sees 'peer' false", gone, `${Date.now() - t0} ms`);
    const H2 = track('host-restarted', new NetSession());
    t0 = Date.now();
    await H2.s.host(code);
    const ok = await waitFor(() => H2.s.peerPresent && G3.s.peerPresent, 15000);
    check("re-hosted room: guest gets 'peer' true (restarted)", ok && lastPeer(G3).restarted, `${Date.now() - t0} ms`);
    for (let i = 0; i < 5; i++) { H2.s.send({ k: 'h7', i }); G3.s.send({ k: 'g7', i }); }
    await waitFor(() => H2.msgs.filter((x) => x.m.k === 'g7').length >= 5 && G3.msgs.filter((x) => x.m.k === 'h7').length >= 5, 15000);
    check('messages flow after host restart', inOrderExactlyOnce(G3.msgs, 'h7', 5).ok && inOrderExactlyOnce(H2.msgs, 'g7', 5).ok);

    /* ---------------- 11. peer timeout without bye ---------------- */
    t0 = Date.now();
    crash(G3.s);
    const timedOut = await waitFor(() => !H2.s.peerPresent, 20000);
    check("silent peer -> 'peer' false after the heartbeat timeout", timedOut, `${Date.now() - t0} ms`);
    H2.s.close();
    let c = null;
    try { await H2.s.join(code); } catch (e) { c = e.code; }
    check('closed session rejects host/join with code closed', c === 'closed');
    H2.s.send({ k: 'after-close' }); // must be a silent no-op
  }
} catch (e) {
  failures++;
  console.error('UNEXPECTED', e);
}

/* ---------------- 12. nothing left running ---------------- */
await sleep(1500);
const res = process.getActiveResourcesInfo().filter((r) => r !== 'TTYWrap');
const timers = res.filter((r) => r === 'Timeout').length;
check('close() leaves no timers behind', timers <= 1, `active resources: ${JSON.stringify(res)}`); // 1 = the watchdog
clearTimeout(watchdog);
console.log(`\n${passes} passed, ${failures} failed (${((Date.now() - T0) / 1000).toFixed(1)} s)`);
process.exitCode = failures ? 1 : 0;
// The process must now exit on its own (no leaked sockets/timers); guard with an unref'd timer.
// Note: sockets the test itself killed abruptly in step 6 (no MQTT DISCONNECT, like a real network
// drop) can be held half-open by test.mosquitto.org until its 45 s keepalive expires.
const TEND = Date.now();
let leaked = false;
process.on('exit', () => { if (!leaked) console.log(`process exited on its own ${((Date.now() - TEND) / 1000).toFixed(1)} s after the last check`); });
setTimeout(() => { leaked = true; console.log('LEAK: process did not exit on its own'); process.exit(3); }, 60000).unref();
