// Стенд: запускает игру Storage №8763 в jsdom с поддельным canvas и прогоняет все уровни.
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const htmlPath = process.argv[2] ? require('path').resolve(process.argv[2]) : require('path').join(__dirname, '..', 'strg_v6.html');
const html = fs.readFileSync(htmlPath, 'utf8');

const errors = [], failures = [];
function fail(message) { failures.push(message); console.error('FAIL ' + message); }
function check(name, ok, detail = '') { if (ok) console.log('OK  ' + name); else fail(name + (detail ? ': ' + detail : '')); }
const vc = new VirtualConsole();
vc.on('jsdomError', e => errors.push('jsdomError: ' + (e.message || e)));
vc.on('error', (...a) => errors.push('console.error: ' + a.join(' ')));

function fakeCtx(window) {
  const grad = { addColorStop() {} };
  const c = new Proxy({}, {
    get(t, k) {
      if (k === 'canvas') return { width: 960, height: 540 };
      if (k === 'fillText') return text => { const a = window.__drawTexts || (window.__drawTexts = []); a.push(String(text)); };
      if (k === 'measureText') return () => ({ width: 20 });
      if (k === 'createLinearGradient' || k === 'createRadialGradient') return () => grad;
      if (k === 'getImageData') return (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(4, w * h * 4)), width: w, height: h });
      if (k === 'createImageData') return (a, b) => { const ww = (typeof a === 'object' ? a.width : a) || 1, hh = (typeof a === 'object' ? a.height : b) || 1; return { data: new Uint8ClampedArray(ww * hh * 4), width: ww, height: hh }; };
      if (k === 'putImageData') return () => {};
      if (k === 'createPattern') return () => ({});
      if (k === 'setTransform' || k === 'transform') return () => {};
      if (typeof t[k] !== 'undefined') return t[k];
      return () => {};
    },
    set(t, k, v) { t[k] = v; return true; }
  });
  return c;
}

const dom = new JSDOM(html, {
  runScripts: 'dangerously',
  pretendToBeVisual: true,
  virtualConsole: vc,
  url: 'https://example.org/',
  beforeParse(window) {
    // поддельный 2D-контекст для всех канвасов
    window.HTMLCanvasElement.prototype.getContext = function () {
      if (!this.__ctx) this.__ctx = fakeCtx(window);
      return this.__ctx;
    };
    window.AudioContext = function () {
      return {
        createGain: () => ({ gain: { value: 1, setTargetAtTime() {}, linearRampToValueAtTime() {} }, connect() {}, disconnect() {} }),
        createBufferSource: () => ({ buffer: null, connect() {}, start() {}, stop() {}, loop: false, onended: null, playbackRate: { value: 1 } }),
        createBuffer: (ch, len, sr) => ({ getChannelData: () => new Float32Array(len), duration: len / sr }),
        createDynamicsCompressor: () => ({ threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 }, connect() {} }),
        decodeAudioData: (b, ok) => { if (ok) ok({ duration: 1 }); },
        destination: {}, currentTime: 0, state: 'running', resume() { return Promise.resolve(); }, sampleRate: 44100
      };
    };
    window.matchMedia = window.matchMedia || (q => ({ matches: false, media: q, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
    window.fetch = () => Promise.reject(new Error('no net'));
    window.requestAnimationFrame = () => 0;
    window.cancelAnimationFrame = () => {};
    window.addEventListener('error', e => errors.push('window.error: ' + (e.message || e.error)));
  }
});

const w = dom.window;

setTimeout(() => {
  const S = w.__svalka;
  console.log('=== отладочный доступ:', S ? 'есть' : 'НЕТ');
  if (!S) { console.log('ОШИБКИ:', errors.slice(0, 10)); process.exit(1); }

  console.log('=== экран:', S.screen);

  // список уровней
  const levels = w.eval('BUILTIN_LEVELS.map(l=>({id:l.id,name:l.name,blocks:l.rows.join("").replace(/\\./g,"").length,turrets:l.turrets.length,float:!!l.floatBlocks,water:l.water?l.water.c0+"-"+l.water.c1:null}))');
  console.log('=== встроенные полигоны:');
  for (const l of levels) console.log('   ', l.id.padEnd(14), l.name.padEnd(16), 'блоков=' + String(l.blocks).padStart(3), 'пушек=' + l.turrets, 'парящие=' + (l.float ? 'да' : 'нет'), 'вода=' + (l.water || '-'));

  // проверка валидатора
  const bad = w.eval('BUILTIN_LEVELS.map(l=>({id:l.id,errs:validateLevel(l)})).filter(x=>x.errs.length)');
  console.log('=== ошибки валидации:', bad.length ? JSON.stringify(bad) : 'нет');
  if (bad.length) fail('builtin level validation: ' + JSON.stringify(bad));
  if (levels.length !== 9) fail('expected 9 builtin levels, got ' + levels.length);

  // прогон каждого уровня
  for (const l of levels) {
    const before = errors.length;
    try {
      w.__svalka.startLevel(l.id, { mode: 'duel' });
      w.__svalka.step(240, 1 / 60);
      const st = w.__svalka.state();
      w.__svalka.step(240, 1 / 60);
      const stClean = w.__svalka.state();
      w.__svalka.forceShip();
      w.__svalka.step(300, 1 / 60);
      const st2 = w.__svalka.state();
      console.log('OK  ' + l.id.padEnd(14),
        't=' + st2.time.toFixed(1),
        'пушек=' + st2.turrets.length,
        'ящиков=' + st2.crates.length,
        'питомцев=' + st2.pets.length,
        'чистый p1/p2=' + Math.round(stClean.p1.hp) + '/' + Math.round(stClean.p2.hp) + '  потом p1.hp=' + Math.round(st2.p1.hp),
        'p2.hp=' + Math.round(st2.p2.hp),
        'бомб=' + st2.strikes,
        'новыхОшибок=' + (errors.length - before));
      if (errors.length !== before) fail(l.id + ' produced console errors');
    } catch (e) {
      fail(l.id + ' exception: ' + e.message);
      console.log('!!  ' + l.id + ' ИСКЛЮЧЕНИЕ: ' + e.message);
    }
  }

  // проверка отрисовки всех спрайтов (дымовой тест рисования)
  try {
    const before = errors.length;
    w.eval(`
      const cv = document.createElement('canvas'); cv.width=960; cv.height=540;
      const ctx = cv.getContext('2d');
      const pal = resolvePalette(S);
      applyPalette(pal);
      let t = { id:1, col:5, row:5, x:120, baseY:144, owner:1, facing:1, angle:-0.3, weapon:'mortar', muzzle:0, recoil:0, spin:0 };
      for (const wk of WEAPON_ORDER) { t.weapon = wk; t.muzzle = 0.2; drawTurretSprite(ctx, t, 1.5, {}); drawTurretSprite(ctx, t, 1.5, {editor:true}); }
      t.owner = 2; t.facing = -1;
      for (const wk of WEAPON_ORDER) { t.weapon = wk; drawTurretSprite(ctx, t, 2.5, {}); }
      for (const k of CRATE_ORDER) { drawCrateSprite(ctx, k, 100, 100, 1, {}); drawCrateIcon(ctx, k, 10, 10, 1); }
      for (const k of CRATE_ORDER) { drawCrateWithChute(ctx, {x:100,y:100,w:20,h:18,chute:true,t:1,phase:1,kind:k}, 1.2); drawCrateWithChute(ctx, {x:100,y:100,w:20,h:18,chute:false,t:1,phase:1,kind:k}, 1.2); }
      drawWater(ctx, {c0:11,c1:28,tick:0}, 1.3);
      drawWater(ctx, null, 1.3);
      pxHeart(ctx, 10, 10, '#fff', 1);
      'DRAW OK'
    `);
    console.log('OK  отрисовка всех спрайтов (пушки, ящики, вода, иконки)');
    if (errors.length !== before) fail('sprite drawing produced console errors');
  } catch (e) {
    fail('sprite drawing exception: ' + e.message); console.log('!!  отрисовка: ' + e.message + '\n' + (e.stack || '').split('\n').slice(0, 4).join('\n')); }

  // полный кадр боя на каждой карте
  for (const l of levels) {
    const before = errors.length;
    try {
      w.__svalka.startLevel(l.id, { mode: 'duel' });
      w.__svalka.step(30, 1 / 60);
      w.eval(`
        const cv = document.createElement('canvas'); cv.width=960; cv.height=540;
        const ctx = cv.getContext('2d');
        drawGameFrame(ctx, __svalka.game, 1.0, 1/60);
      `);
      console.log('OK  полный кадр боя: ' + l.id + '  новыхОшибок=' + (errors.length - before));
      if (errors.length !== before) fail(l.id + ' frame produced console errors');
    } catch (e) {
      fail(l.id + ' frame exception: ' + e.message); console.log('!!  кадр ' + l.id + ': ' + e.message + '\n' + (e.stack || '').split('\n').slice(1, 3).join('\n')); }
  }

  // Focused v5 mechanics: one canonical pool is spent by every shot and block.
  try {
    const r = JSON.parse(w.eval(`(()=>{
      const g = __svalka.startLevel('doublewall', {mode:'duel'});
      g.crates.length = 0; g.supply.timer = 999; g.banner = null;
      const p = g.players[1], own = g.turrets.filter(t => t.owner === 1);
      p.ammo = 2; p.ammoTimer = 0; p.mounted = null;
      const shots0 = p.stats.shots, built0 = p.stats.built;
      const a = own[0], b = own[1]; a.cooldown = 0; b.cooldown = 0;
      attemptFire(g, p, a, WEAPONS[a.weapon]);
      const afterFirst = p.ammo;
      b.cooldown = 0; attemptFire(g, p, b, WEAPONS[b.weapon]);
      const afterSecond = p.ammo, shotsAtZero = p.stats.shots;
      a.cooldown = 0; attemptFire(g, p, a, WEAPONS[a.weapon]);
      const zeroShotBlocked = p.ammo === 0 && p.stats.shots === shotsAtZero;
      // Use the real grounded tryBuild path for the last unit, not only its primitive.
      p.ammo = 1; p.buildCd = 0; p.x = 10; p.y = GROUND_Y - p.h; p.onGround = true; p.facing = 1; p.mounted = null;
      const buildIdx = (ROWS - 1) * COLS + 1, buildTargetEmpty = !g.cells[buildIdx];
      const placed = buildTargetEmpty && tryBuild(g, p);
      const placedCorrect = placed && g.cells[buildIdx] && g.cells[buildIdx].type === 'brick';
      const afterBuild = p.ammo;
      let zeroCell = null;
      for (let r = 0; r < ROWS && !zeroCell; r++) for (let c = 0; c < COLS && !zeroCell; c++) {
        if (!g.cells[r * COLS + c] && (r === ROWS - 1 || g.cells[(r + 1) * COLS + c])) zeroCell = {c,r};
      }
      const zeroBuildBlocked = !!zeroCell && !placePlayerBlock(g, p, zeroCell.c, zeroCell.r, null) && p.ammo === 0;
      // A different empty supported cell proves that zero ammo, not occupancy, blocks tryBuild.
      p.x = 34; p.y = GROUND_Y - p.h; p.onGround = true; p.buildCd = 0;
      const zeroIdx = (ROWS - 1) * COLS + 2, zeroTargetEmpty = !g.cells[zeroIdx];
      const zeroTryBuildBlocked = zeroTargetEmpty && !tryBuild(g, p) && !g.cells[zeroIdx] && p.ammo === 0;
      return JSON.stringify({afterFirst,afterSecond,zeroShotBlocked,placed,placedCorrect,afterBuild,zeroBuildBlocked,zeroTargetEmpty,zeroTryBuildBlocked,
        shotsSpent:p.stats.shots - shots0 === 2, blockSpent:p.stats.built - built0 === 1,
        turretFieldsRetired:own.every(t => !('mag' in t) && !('reserve' in t) && !('reloading' in t)),
        weaponFieldsRetired:WEAPON_ORDER.every(k => !('mag' in WEAPONS[k]) && !('reserve' in WEAPONS[k]) && !('reload' in WEAPONS[k]))});
    })()`));
    check('shared ammo: first shot spends one', r.afterFirst === 1, JSON.stringify(r));
    check('shared ammo: second turret spends the same pool', r.afterSecond === 0 && r.shotsSpent, JSON.stringify(r));
    check('shared ammo: zero blocks another shot', r.zeroShotBlocked, JSON.stringify(r));
    check('shared ammo: grounded tryBuild spends the last unit', r.placed && r.placedCorrect && r.afterBuild === 0 && r.blockSpent, JSON.stringify(r));
    check('shared ammo: zero blocks placement primitives and tryBuild', r.zeroBuildBlocked && r.zeroTargetEmpty && r.zeroTryBuildBlocked, JSON.stringify(r));
    check('separate magazines and reload fields are retired', r.turretFieldsRetired && r.weaponFieldsRetired, JSON.stringify(r));
  } catch (e) { fail('shared ammo regression exception: ' + e.stack); }

  // Both jumping and falling overlap pickups work before the crate lands.
  try {
    const r = JSON.parse(w.eval(`(()=>{
      function trial(vy, chute) {
        const g = __svalka.startLevel('rustyard', {mode:'duel'});
        g.crates.length = 0; g.supply.timer = 999; g.ship.active = false; g.banner = null;
        const p = g.players[1], foe = g.players[2];
        p.x = 100; p.y = 120; p.vx = 0; p.vy = vy; p.onGround = false; p.ammo = 10; p.ammoTimer = 0; p.mounted = null;
        foe.x = 800; foe.y = 400; foe.vx = 0; foe.vy = 0;
        const cr = spawnCrate(g, 'ammo', p.x + p.w / 2, p.y, {chute,life:30});
        cr.vy = chute ? 0 : 220; cr.landed = false;
        const airborne = !p.onGround && !cr.landed;
        updateCrates(g, 1 / 60);
        return {airborne,ammo:p.ammo,collected:p.stats.crates === 1,removed:!g.crates.includes(cr),crateLanded:cr.landed};
      }
      return JSON.stringify({jump:trial(-180, true),fall:trial(240, false)});
    })()`));
    for (const kind of ['jump', 'fall']) {
      const t = r[kind];
      check('airborne crate pickup: ' + kind, t.airborne && !t.crateLanded && t.collected && t.removed && t.ammo === 15, JSON.stringify(t));
    }
  } catch (e) { fail('airborne pickup regression exception: ' + e.stack); }

  // HUD contains only identity/HP/shared ammo on two side panels; crate text is gone.
  try {
    const r = JSON.parse(w.eval(`(()=>{
      const g = __svalka.startLevel('doublewall', {mode:'duel'}); g.banner = null;
      g.players[1].hp = 83; g.players[2].hp = 61; g.players[1].ammo = 7; g.players[2].ammo = 9;
      const cv = document.createElement('canvas'); cv.width = 960; cv.height = 540; const ctx = cv.getContext('2d');
      const panels = [], original = drawHudPanel; window.__drawTexts = [];
      drawHudPanel = function(c,x,y,w,h,a) { panels.push({x,y,w,h}); return original(c,x,y,w,h,a); };
      drawHud(ctx, g, g.time); drawHudPanel = original;
      const texts = window.__drawTexts.slice();
      const allowed = [playerLabel(g,1),playerLabel(g,2),'83 / 100','61 / 100','ПАТРОНЫ 7','ПАТРОНЫ 9'];
      window.__drawTexts = [];
      drawCrateWithChute(ctx, {x:100,y:100,w:20,h:18,chute:true,t:1,phase:1,kind:'ammo'}, 1.2);
      const crateTexts = window.__drawTexts.slice();
      return JSON.stringify({panels,texts,allowed,crateTexts,onlyHud:texts.length === 6 && texts.every(t => allowed.includes(t)) && allowed.every(t => texts.includes(t)),
        noCrateLabels:crateTexts.length === 0,
        labelFunctionsRemoved:typeof drawCrateLabel === 'undefined' && typeof drawCrateLegend === 'undefined'});
    })()`));
    check('HUD has exactly two side panels and no bottom-center panel', JSON.stringify(r.panels) === JSON.stringify([{x:8,y:481,w:464,h:56},{x:488,y:481,w:464,h:56}]), JSON.stringify(r.panels));
    check('HUD text is only name, HP and shared ammo', r.onlyHud, JSON.stringify(r.texts));
    check('crate legend, letter designations and individual labels are removed', r.noCrateLabels && r.labelFunctionsRemoved, JSON.stringify(r.crateTexts));
  } catch (e) { fail('HUD regression exception: ' + e.stack); }

  // Inspect the real startBattle banner and advance the real simulation clock.
  try {
    S.startLevel('rustyard', {mode:'duel'});
    const initial = JSON.parse(w.eval(`JSON.stringify({text:game.banner && game.banner.text,duration:game.banner ? game.banner.until - game.time : -1})`));
    check('start banner duration is at most three seconds', initial.text && initial.text.startsWith('БОЙ НАЧАЛСЯ') && initial.duration > 0 && initial.duration <= 3, JSON.stringify(initial));
    S.step(131, 1 / 60);
    const beforeExpiry = w.eval(`!!game.banner && game.banner.text.startsWith('БОЙ НАЧАЛСЯ')`);
    S.step(3, 1 / 60);
    const expired = w.eval(`game.banner === null`);
    check('start banner follows its actual 2.2 second expiry', beforeExpiry && expired, JSON.stringify({beforeExpiry,expired,time:w.eval('game.time')}));
  } catch (e) { fail('start banner regression exception: ' + e.stack); }

  // The visible help and touch controls must not advertise a retired reload action.
  try {
    const r = JSON.parse(w.eval(`JSON.stringify({
      oldWording:document.body.textContent.includes('блок и заряд'),
      reloadButtons:document.querySelectorAll('[data-hold="reload"]').length,
      reloadBindings:BIND_ACTIONS.some(a=>a.id==='reload'),
      downLabel:document.querySelector('[data-hold="down"] .lbl-g')?.textContent,
      downAria:document.querySelector('[data-hold="down"]')?.getAttribute('aria-label')
    })`));
    check('visible touch help and controls have no reload action', !r.oldWording && r.reloadButtons === 0 && !r.reloadBindings && r.downLabel === 'БЛОК' && ['Блок или ствол вниз', 'Вниз'].includes(r.downAria), JSON.stringify(r));
  } catch (e) { fail('touch help regression exception: ' + e.stack); }

  console.log('\n=== ВСЕГО ОШИБОК В КОНСОЛИ:', errors.length);
  errors.slice(0, 25).forEach(e => console.log('   -', e));
  if (errors.length) fail('browser console errors: ' + errors.length);
  if (failures.length) { console.error('offline smoke: ' + failures.length + ' failure(s)'); process.exit(1); }
  console.log('offline smoke: 9 maps, sprites, full frames and 14 focused v6 regressions passed');
  process.exit(0);
}, 900);
