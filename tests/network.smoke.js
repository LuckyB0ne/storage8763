/* Two isolated jsdom browsers + the real relay. Run with: node tests/network.smoke.js */
'use strict';
const assert = require('assert');
let assertionCount = 0;
for (const name of ['ok', 'strictEqual', 'deepStrictEqual', 'notStrictEqual', 'match']) {
  const original = assert[name];
  assert[name] = function (...args) { original.apply(assert, args); assertionCount++; };
}
const fs = require('fs');
const { JSDOM, VirtualConsole } = require('jsdom');
const WS = require('ws');
const { createStorageServer, PROTOCOL } = require('../serve.js');
const html = fs.readFileSync(require('path').join(__dirname, '..', 'strg_v6.html'), 'utf8');

class BrowserWebSocket {
  constructor(url) {
    this.readyState = 0; this.onopen = null; this.onmessage = null; this.onclose = null; this.onerror = null;
    this.ws = new WS(url);
    this.ws.on('open', () => { this.readyState = 1; if (this.onopen) this.onopen({}); });
    this.ws.on('message', data => { if (this.onmessage) this.onmessage({ data:data.toString() }); });
    this.ws.on('error', err => { if (this.onerror) this.onerror(err); });
    this.ws.on('close', (code, reason) => { this.readyState = 3; if (this.onclose) this.onclose({ code, reason:reason.toString() }); });
  }
  send(data) { this.ws.send(data); }
  close() { if (this.readyState < 2) { this.readyState = 2; this.ws.close(); } }
}
BrowserWebSocket.OPEN = 1;

function fakeCtx(window) {
  const grad = { addColorStop() {} };
  return new Proxy({}, {
    get(t, k) {
      if (k === 'canvas') return { width:960, height:540 };
      if (k === 'fillText') return text => { const a = window.__drawTexts || (window.__drawTexts = []); a.push(String(text)); if (a.length > 200) a.shift(); };
      if (k === 'measureText') return () => ({ width:20 });
      if (k === 'createLinearGradient' || k === 'createRadialGradient') return () => grad;
      if (k === 'getImageData') return (x, y, w, h) => ({ data:new Uint8ClampedArray(Math.max(4, w * h * 4)), width:w, height:h });
      if (k === 'createImageData') return (a, b) => { const ww = (typeof a === 'object' ? a.width : a) || 1, hh = (typeof a === 'object' ? a.height : b) || 1; return { data:new Uint8ClampedArray(ww * hh * 4), width:ww, height:hh }; };
      if (k === 'putImageData') return () => {};
      if (k === 'createPattern') return () => ({});
      if (k === 'setTransform' || k === 'transform') return () => {};
      if (typeof t[k] !== 'undefined') return t[k];
      return () => {};
    },
    set(t, k, v) { t[k] = v; return true; }
  });
}
function makeBrowser(port, errors) {
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push(e.message || String(e)));
  vc.on('error', (...a) => errors.push(a.join(' ')));
  const dom = new JSDOM(html, {
    runScripts:'dangerously', pretendToBeVisual:true, virtualConsole:vc,
    url:'http://127.0.0.1:' + port + '/',
    beforeParse(window) {
      window.WebSocket = BrowserWebSocket;
      window.HTMLCanvasElement.prototype.getContext = function () { if (!this.__ctx) this.__ctx = fakeCtx(window); return this.__ctx; };
      window.AudioContext = function () { return {
        createGain:() => ({ gain:{ value:1, setTargetAtTime() {}, linearRampToValueAtTime() {} }, connect() {}, disconnect() {} }),
        createBufferSource:() => ({ buffer:null, connect() {}, start() {}, stop() {}, loop:false, onended:null, playbackRate:{ value:1 } }),
        createBuffer:(ch, len, sr) => ({ getChannelData:() => new Float32Array(len), duration:len / sr }),
        createDynamicsCompressor:() => ({ threshold:{ value:0 }, knee:{ value:0 }, ratio:{ value:0 }, attack:{ value:0 }, release:{ value:0 }, connect() {} }),
        decodeAudioData:(b, ok) => { if (ok) ok({ duration:1 }); }, destination:{}, currentTime:0, state:'running', resume:() => Promise.resolve(), sampleRate:44100
      }; };
      window.matchMedia = window.matchMedia || (q => ({ matches:false, media:q, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
      window.fetch = () => Promise.reject(new Error('no net'));
      window.requestAnimationFrame = () => 0; window.cancelAnimationFrame = () => {};
      window.addEventListener('error', e => errors.push(e.message || String(e.error)));
    }
  });
  return dom;
}
async function waitFor(fn, label, timeout = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeout) { try { if (fn()) return; } catch (e) {} await new Promise(r => setTimeout(r, 20)); }
  throw new Error('Timed out: ' + label);
}
function manualFrame(window) {
  // Drive the game's real loop with deterministic timestamps. jsdom still does
  // not provide a real browser RAF, canvas, input device, or WebView.
  window.eval('window.__manualFrameTs = (typeof window.__manualFrameTs === "number" ? window.__manualFrameTs : rafLast) + 20; loop(window.__manualFrameTs)');
}
function packet(window, value, expression) {
  window.__testPacket = JSON.stringify(value);
  return window.eval(expression + '(JSON.parse(window.__testPacket))');
}
const GAME_STORAGE_KEYS = ['svalka_robots_settings_v1', 'svalka_robots_levels_v1', 'svalka_robots_draft_v1'];
function storageSnapshot(window) {
  return GAME_STORAGE_KEYS.map(key => window.localStorage.getItem(key));
}

(async () => {
  const relay = createStorageServer({ maxRooms:3, roomTtlMs:60000 });
  await new Promise(r => relay.server.listen(0, '127.0.0.1', r));
  const port = relay.server.address().port;
  const errors = [], hostDom = makeBrowser(port, errors), guestDom = makeBrowser(port, errors);
  const host = hostDom.window, guest = guestDom.window;
  try {
    await waitFor(() => host.__svalka && guest.__svalka, 'game initialization');
    for (const w of [host, guest]) for (const key of GAME_STORAGE_KEYS) w.localStorage.setItem(key, JSON.stringify({ keep:true, key }));
    const hostStorage = storageSnapshot(host), guestStorage = storageSnapshot(guest);

    // Network maps are strictly validated and never imported into the archive.
    assert.strictEqual(packet(guest, {}, 'netLevelFromWire'), null);
    const powderWire = JSON.parse(host.eval('JSON.stringify(netLevelToWire(BUILTIN_LEVELS[2]))'));
    assert.ok(packet(guest, powderWire, 'netLevelFromWire'), 'valid network map rejected');
    const badRows = JSON.parse(JSON.stringify(powderWire)); badRows.rows = [];
    assert.strictEqual(packet(guest, badRows, 'netLevelFromWire'), null);
    const badSpawn = JSON.parse(JSON.stringify(powderWire)); badSpawn.spawns.p1.c = 39.5;
    assert.strictEqual(packet(guest, badSpawn, 'netLevelFromWire'), null);
    assert.deepStrictEqual(JSON.parse(host.eval('JSON.stringify(BUILTIN_LEVELS.map(level => ({id:level.id, ok:!!netLevelFromWire(netLevelToWire(level)), nameLength:level.name.length, descLength:level.desc.length, errors:validateLevel(level)})).filter(x => !x.ok))')), [], 'a builtin map failed network validation');

    host.document.getElementById('networkRelay').value = 'ws://127.0.0.1:' + port + '/ws';
    guest.document.getElementById('networkRelay').value = 'ws://127.0.0.1:' + port + '/ws';
    host.eval('netConnect(true)');
    await waitFor(() => host.eval('NET.connected'), 'host created');
    const code = host.eval('NET.code');
    assert.match(code, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/);
    guest.document.getElementById('networkCode').value = code;
    guest.eval('netConnect(false)');
    await waitFor(() => host.eval('NET.peer') && guest.eval('NET.peer'), 'peer connection');
    await waitFor(() => guest.eval('!!NET.lobbyLevel'), 'lobby map');
    assert.strictEqual(host.eval('NET.side'), 1); assert.strictEqual(guest.eval('NET.side'), 2);
    assert.strictEqual(host.eval('NET.role'), 'host'); assert.strictEqual(guest.eval('NET.role'), 'guest');
    assert.ok(guest.document.getElementById('networkLobbyNote').textContent.includes('ПРАВАЯ СТОРОНА'));
    assert.ok(guest.document.getElementById('networkLobbyNote').textContent.includes('цвет'));
    host.eval('NET.levelIndex = 2; netSendLobby()');
    await waitFor(() => guest.eval('NET.lobbyLevel && NET.lobbyLevel.id === "powder"'), 'host-selected map');

    host.eval('netStartHost()');
    await waitFor(() => host.eval('game && game.mode === "online"') && guest.eval('game && game.mode === "online"'), 'both battles started');
    assert.ok(host.eval('netCountdownActive(game)') && guest.eval('netCountdownActive(game)'), 'countdown did not start');
    assert.strictEqual(host.eval('game.netSide'), 1); assert.strictEqual(guest.eval('game.netSide'), 2);
    for (const w of [host, guest]) {
      w.eval('keysDown.add(S.binds.p1.left); pendingPress.add(S.binds.p1.left); buildHumanControls(true)');
      assert.ok(w.eval('!inputs[1].left && !inputs[2].left && pendingPress.size === 0'), 'countdown accepted input');
      w.eval('clearInputState()');
      manualFrame(w);
      assert.strictEqual(w.eval('game.time'), 0, 'physics advanced during countdown');
    }
    assert.ok(guest.eval('(window.__drawTexts || []).some(t => t.includes("СТАРТ ЧЕРЕЗ"))'), 'countdown text was not drawn');
    assert.ok(guest.eval('(window.__drawTexts || []).some(t => t.includes("ВЫ · ИГРОК 2") && t.includes("ПРАВАЯ СТОРОНА"))'), 'guest side text was not drawn');

    // A snapshot arriving before the guest's local countdown ends must not
    // clear that countdown. Reset only the test sequence after this check.
    const countdownAt = guest.eval('game.netStartsAt');
    const earlyState = JSON.parse(host.eval('JSON.stringify(netSnapshot(game))'));
    packet(guest, { v:PROTOCOL, type:'snapshot', seq:1, state:earlyState }, 'netHandleGame');
    assert.strictEqual(guest.eval('game.netStartsAt'), countdownAt, 'early snapshot cleared countdown');
    assert.ok(guest.eval('netCountdownActive(game)'), 'early snapshot unlocked guest input');
    guest.eval('NET.lastSnapshotSeq = 0');
    // Drive the real countdown-to-battle transition and inspect its own banner.
    host.eval('game.netStartsAt = Date.now() - 1'); guest.eval('game.netStartsAt = Date.now() - 1');
    manualFrame(host); manualFrame(guest);
    for (const w of [host, guest]) {
      const onlineBanner = JSON.parse(w.eval('JSON.stringify({text:game.banner && game.banner.text,duration:game.banner ? game.banner.until - game.time : -1,countdown:game.netStartsAt})'));
      assert.ok(onlineBanner.text && onlineBanner.text.startsWith('БОЙ НАЧАЛСЯ') && onlineBanner.duration > 0 && onlineBanner.duration <= 3 && onlineBanner.countdown === 0, 'online start banner timing/transition is wrong');
    }
    const initialText = host.eval('JSON.stringify({type:"message",data:{v:1,type:"snapshot",seq:1,state:netSnapshot(game)}})');
    const size = Buffer.byteLength(initialText, 'utf8');
    console.log('initial snapshot UTF-8 bytes:', size, 'JS characters:', initialText.length);
    assert.ok(size < 240 * 1024, 'snapshot exceeds relay budget');

    // Guest input is sampled by the real loop, sent as a mask, and applied only
    // by the host. Manual timestamps drive loop(); no direct stepGame calls.
    const before1 = host.eval('game.players[1].x'), before2 = host.eval('game.players[2].x');
    host.eval("keysDown.add('KeyD'); pendingPress.add('KeyD')");
    for (let i = 0; i < 12; i++) manualFrame(host);
    host.eval("keysDown.delete('KeyD')");
    guest.eval("keysDown.add('KeyA'); pendingPress.add('KeyA')"); manualFrame(guest);
    await waitFor(() => host.eval('NET.remoteHeld & 1'), 'guest left input at host');
    for (let i = 0; i < 12; i++) manualFrame(host);
    guest.eval("keysDown.delete('KeyA')"); manualFrame(guest);
    await waitFor(() => !(host.eval('NET.remoteHeld & 1')), 'guest key release at host');
    await new Promise(r => setTimeout(r, 80)); manualFrame(host);
    const after1 = host.eval('game.players[1].x'), after2 = host.eval('game.players[2].x');
    assert.ok(after1 > before1, 'host player did not move right: ' + before1 + ' -> ' + after1);
    assert.ok(after2 < before2, 'guest player did not move left: ' + before2 + ' -> ' + after2);
    await waitFor(() => guest.eval('NET.lastSnapshotSeq > 0') && Math.abs(guest.eval('game.players[1].x') - after1) < 2 && Math.abs(guest.eval('game.players[2].x') - after2) < 2, 'loop snapshot replication');
    const guestTime = guest.eval('game.time'); manualFrame(guest);
    assert.strictEqual(guest.eval('game.time'), guestTime, 'guest simulated authoritative physics');

    // One shot and one placed block spend the same authoritative player pool;
    // the guest receives only that pool, never independent turret magazines.
    const sharedNet = JSON.parse(host.eval(`(()=>{
      const p = game.players[1], other = game.players[2], t = game.turrets.find(x => x.owner === 1);
      p.ammo = 2; other.ammo = 9; t.cooldown = 0; t.falling = false;
      attemptFire(game, p, t, WEAPONS[t.weapon]);
      const afterShot = p.ammo;
      let cell = null;
      for (let r = 0; r < ROWS && !cell; r++) for (let c = 0; c < COLS && !cell; c++) {
        if (!game.cells[r * COLS + c] && (r === ROWS - 1 || game.cells[(r + 1) * COLS + c])) cell = {c,r};
      }
      const placed = !!cell && placePlayerBlock(game, p, cell.c, cell.r, null);
      netHostSnapshot(true);
      return JSON.stringify({afterShot,afterBuild:p.ammo,other:other.ammo,placed,cell,seq:NET.lastSnapshotSeq});
    })()`));
    assert.strictEqual(sharedNet.afterShot, 1); assert.ok(sharedNet.placed); assert.strictEqual(sharedNet.afterBuild, 0);
    await waitFor(() => guest.eval('NET.lastSnapshotSeq >= ' + sharedNet.seq) && guest.eval('game.players[1].ammo') === 0, 'shared ammo shot/block snapshot');
    assert.strictEqual(guest.eval('game.players[2].ammo'), sharedNet.other, 'other player ammo was not replicated');
    assert.strictEqual(guest.eval('game.cells[' + sharedNet.cell.r + ' * COLS + ' + sharedNet.cell.c + '].type'), 'brick', 'placed block was not replicated');
    assert.ok(guest.eval(`game.turrets.every(t => !('mag' in t) && !('reserve' in t) && !('reloading' in t)) && !('mag' in NET_TURRET_SPEC) && !('reserve' in NET_TURRET_SPEC) && !('reloading' in NET_TURRET_SPEC)`), 'legacy turret ammo fields remain on the wire');

    // A bad packet is rejected atomically: same game object, same sequence,
    // no pause, and no writes to any of the three private game-storage keys.
    guest.eval('window.__verifiedGame = game');
    const verifiedSeq = guest.eval('NET.lastSnapshotSeq');
    const badState = JSON.parse(guest.eval('JSON.stringify(netSnapshot(game))')); badState.players[1].x = 'not-a-number';
    packet(guest, { v:PROTOCOL, type:'snapshot', seq:verifiedSeq + 1, state:badState }, 'netHandleGame');
    assert.ok(guest.eval('game === window.__verifiedGame'), 'bad snapshot replaced game');
    assert.strictEqual(guest.eval('NET.lastSnapshotSeq'), verifiedSeq, 'bad snapshot advanced sequence');
    assert.ok(guest.eval('!game.paused && NET.statusError'), 'bad snapshot was not rejected cleanly');
    const badArray = JSON.parse(guest.eval('JSON.stringify(netSnapshot(game))'));
    badArray.projectiles = Array.from({ length:257 }, () => badArray.projectiles[0] || earlyState.projectiles[0] || null);
    packet(guest, { v:PROTOCOL, type:'snapshot', seq:verifiedSeq + 2, state:badArray }, 'netHandleGame');
    assert.ok(guest.eval('game === window.__verifiedGame && NET.lastSnapshotSeq === ' + verifiedSeq), 'oversize state array was accepted');
    const legacyMagazine = JSON.parse(guest.eval('JSON.stringify(netSnapshot(game))'));
    legacyMagazine.turrets[0].mag = 99;
    packet(guest, { v:PROTOCOL, type:'snapshot', seq:verifiedSeq + 3, state:legacyMagazine }, 'netHandleGame');
    assert.ok(guest.eval('game === window.__verifiedGame && NET.lastSnapshotSeq === ' + verifiedSeq), 'legacy independent magazine field was accepted');
    assert.deepStrictEqual(storageSnapshot(host), hostStorage, 'host game storage changed');
    assert.deepStrictEqual(storageSnapshot(guest), guestStorage, 'guest game storage changed');

    // Mount references are IDs on the wire and object references after apply.
    const mountSeq = guest.eval('NET.lastSnapshotSeq');
    host.eval('mountPlayer(game,game.players[1],game.turrets.find(t=>t.owner===1))');
    await new Promise(r => setTimeout(r, 80)); manualFrame(host);
    await waitFor(() => guest.eval('NET.lastSnapshotSeq > ' + mountSeq) && guest.eval('!!game.players[1].mounted'), 'mounted snapshot');
    assert.ok(guest.eval('game.players[1].mounted === game.turrets.find(t=>t.id===game.players[1].mounted.id)'));
    assert.ok(guest.eval('!NET.statusError'), 'valid snapshot did not clear prior packet error');

    // Exercise every dynamic snapshot family, including optional crate.sink,
    // all weapon kinds, a drone laser, TNT, falling blocks and supply drops.
    host.eval(`(()=>{
      const p = game.players[1], enemy = game.players[2], base = game.turrets[0];
      for (const kind of WEAPON_ORDER) { const cfg = WEAPONS[kind]; spawnProjectile(game, 1, Object.assign({}, base, { weapon:kind }), cfg, -0.3, cfg.speed); }
      spawnRobots(game, p); spawnDogs(game, p); startAirstrike(game, p); startShip(game);
      const drone = game.pets.find(x => x.kind === 'drone');
      drone.x = enemy.x; drone.y = enemy.y - 68; drone.fireT = 0; drone.bob = 0; updateDrone(game, drone, 1/60);
      const tnt = game.cells.find(c => c && c.type === 'tnt'); if (tnt) triggerTNT(game, tnt);
      const cell = game.cells.find(c => c && c.type !== 'tnt');
      if (cell) { game.cells[cell.row * COLS + cell.col] = null; game.falling.push(fallingBlockFromCell(cell)); game.structureDirty = true; }
      if (game.crates[0]) game.crates[0].sink = 1;
      addExplosionFx(game, 480, 240, 48, '#ffb067', true);
    })()`);
    const fullSceneSeq = guest.eval('NET.lastSnapshotSeq');
    const fullSceneText = host.eval('JSON.stringify({type:"message",data:{v:1,type:"snapshot",seq:NET.lastSnapshotSeq+1,state:netSnapshot(game)}})');
    const fullSceneSize = Buffer.byteLength(fullSceneText, 'utf8');
    host.eval('netHostSnapshot(true)');
    await waitFor(() => guest.eval('NET.lastSnapshotSeq > ' + fullSceneSeq), 'full dynamic snapshot');
    assert.ok(fullSceneSize < 240 * 1024, 'full dynamic snapshot exceeds relay budget');
    assert.ok(guest.eval('game.projectiles.some(p => p.kind === "laser") && WEAPON_ORDER.every(k => game.projectiles.some(p => p.kind === k))'), 'projectile families missing');
    assert.ok(guest.eval('game.pets.some(p => p.kind === "drone") && game.pets.some(p => p.kind === "dog")'), 'pet families missing');
    assert.strictEqual(guest.eval('game.strikes.length'), 8);
    assert.strictEqual(guest.eval('game.timers.length'), 1);
    assert.strictEqual(guest.eval('game.falling.length'), 1);
    assert.strictEqual(guest.eval('game.ship.dropPlan.length'), 3);
    assert.ok(guest.eval('game.crates.some(c => c.sink === 1)'), 'optional crate.sink was lost');
    assert.ok(guest.eval('game.rings.length > 0 && game.particles.length > 0'), 'effects missing');
    const fullGuestTime = guest.eval('game.time'); manualFrame(guest);
    assert.strictEqual(guest.eval('game.time'), fullGuestTime, 'guest simulated full dynamic frame');
    console.log('full dynamic snapshot UTF-8 bytes:', fullSceneSize, 'JS characters:', fullSceneText.length);

    // The client refuses an over-budget packet before it reaches the relay.
    const acceptedOversize = host.eval(`(()=>{ const s = netSnapshot(game), base = s.projectiles[0]; s.projectiles = Array.from({length:2000}, () => Object.assign({}, base)); return netSend({type:'snapshot',seq:999999,state:s}); })()`);
    assert.strictEqual(acceptedOversize, false, 'oversize packet was sent');
    const seqBeforeOversize = guest.eval('NET.lastSnapshotSeq');
    await new Promise(r => setTimeout(r, 80));
    assert.strictEqual(guest.eval('NET.lastSnapshotSeq'), seqBeforeOversize, 'oversize packet reached guest');

    host.eval('game.players[2].alive=false; game.players[2].hp=0; game.winner=1; finishGame(game)');
    await waitFor(() => guest.eval('currentScreen === "result"'), 'guest result');
    assert.strictEqual(host.eval('currentScreen'), 'result');
    assert.strictEqual(host.document.getElementById('resultTitle').textContent, 'ПОБЕДА!');
    assert.strictEqual(guest.document.getElementById('resultTitle').textContent, 'ПОРАЖЕНИЕ');
    assert.ok(guest.document.getElementById('resultRematch').disabled, 'guest can start rematch alone');
    guest.eval('restartBattle()'); await new Promise(r => setTimeout(r, 80));
    assert.strictEqual(guest.eval('currentScreen'), 'result', 'guest rematch started without host');

    host.eval('restartBattle()');
    await waitFor(() => host.eval('currentScreen === null && game && !game.over && netCountdownActive(game)') && guest.eval('currentScreen === null && game && !game.over && netCountdownActive(game)'), 'host rematch');
    assert.strictEqual(guest.eval('game.level.id'), 'powder');
    guest.eval('closeNetwork()');
    await waitFor(() => host.eval('NET.connected && !NET.peer && !game && currentScreen === "network"'), 'host peer-loss handling');
    assert.strictEqual(guest.eval('currentScreen'), 'menu');

    // The same host room accepts a fresh guest, and host loss closes the game.
    guest.document.getElementById('networkCode').value = code; guest.eval('netConnect(false)');
    await waitFor(() => host.eval('NET.peer') && guest.eval('NET.peer && !!NET.lobbyLevel'), 'fresh guest rejoin');
    assert.strictEqual(guest.eval('NET.side'), 2);
    host.eval('netStartHost()');
    await waitFor(() => host.eval('game && game.mode === "online"') && guest.eval('game && game.mode === "online"'), 'rejoined battle');
    host.eval('closeNetwork()');
    await waitFor(() => guest.eval('!NET.connected && !game'), 'guest host-loss handling');
    assert.strictEqual(host.eval('currentScreen'), 'menu');
    assert.deepStrictEqual(storageSnapshot(host), hostStorage, 'host storage changed after reconnect');
    assert.deepStrictEqual(storageSnapshot(guest), guestStorage, 'guest storage changed after reconnect');

    // A packet can be below 240 KiB in UTF-16 characters yet exceed both the
    // client budget and the relay's 256 KiB UTF-8 maxPayload. Exercise the real
    // snapshot sender with a fake socket: it must refuse and close, not leave
    // the guest frozen on an old frame. No packet leaves this jsdom client.
    const snapshotFailure = JSON.parse(host.eval(`(()=>{
      NET.role = 'host'; NET.side = 1; NET.code = 'TEST';
      netBeginBattle(BUILTIN_LEVELS[0], 3500, netPaletteToWire(), true);
      game.netStartsAt = 0;
      game.banner = { text:'я'.repeat(140000), sub:'', side:1, until:game.time + 10 };
      window.__fakeSends = 0;
      NET.socket = { readyState:1, send(){ window.__fakeSends++; }, close(){ this.readyState = 3; } };
      NET.connected = true; NET.peer = true; NET.started = true; NET.snapshotWarned = false;
      const characters = JSON.stringify({type:'message',data:{v:1,type:'snapshot',seq:1,state:netSnapshot(game)}}).length;
      netHostSnapshot(true);
      return JSON.stringify({ characters, sends:window.__fakeSends, connected:NET.connected, hasGame:!!game, status:NET.statusText, error:NET.statusError });
    })()`));
    assert.ok(snapshotFailure.characters < 240 * 1024, 'UTF-8 boundary fixture is not below the old character limit');
    assert.strictEqual(snapshotFailure.sends, 0, 'multibyte oversize snapshot reached socket');
    assert.ok(!snapshotFailure.connected && !snapshotFailure.hasGame && snapshotFailure.error && snapshotFailure.status.includes('СНИМОК'), 'oversize snapshot left a stale guest battle');
    assert.deepStrictEqual(storageSnapshot(host), hostStorage, 'snapshot refusal changed game storage');

    await new Promise(r => setTimeout(r, 80));
    assert.deepStrictEqual(errors, [], 'browser console errors');
    console.log('network smoke: ' + assertionCount + ' assertions passed; code', code, 'initial', size, 'full', fullSceneSize, 'UTF-8 bytes (manual RAF/jsdom)');
  } finally {
    try { host.eval('closeNetwork()'); } catch (e) {}
    try { guest.eval('closeNetwork()'); } catch (e) {}
    hostDom.window.close(); guestDom.window.close();
    await new Promise(r => setTimeout(r, 80));
    await new Promise(r => relay.server.close(r));
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
