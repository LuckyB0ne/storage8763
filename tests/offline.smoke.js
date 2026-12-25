// Стенд: запускает игру Storage №8763 в jsdom с поддельным canvas и прогоняет все уровни.
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const htmlPath = process.argv[2] ? require('path').resolve(process.argv[2]) : require('path').join(__dirname, '..', 'strg_v4.html');
const html = fs.readFileSync(htmlPath, 'utf8');

const errors = [], failures = [];
function fail(message) { failures.push(message); console.error('FAIL ' + message); }
const vc = new VirtualConsole();
vc.on('jsdomError', e => errors.push('jsdomError: ' + (e.message || e)));
vc.on('error', (...a) => errors.push('console.error: ' + a.join(' ')));

function fakeCtx() {
  const grad = { addColorStop() {} };
  const c = new Proxy({}, {
    get(t, k) {
      if (k === 'canvas') return { width: 960, height: 540 };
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
      if (!this.__ctx) this.__ctx = fakeCtx();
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
      let t = { id:1, col:5, row:5, x:120, baseY:144, owner:1, facing:1, angle:-0.3, weapon:'mortar', mag:3, reserve:3, reloading:false, reloadT:0, reloadDur:1, muzzle:0, recoil:0, spin:0 };
      for (const wk of WEAPON_ORDER) { t.weapon = wk; t.muzzle = 0.2; t.reloading = true; drawTurretSprite(ctx, t, 1.5, {}); drawTurretSprite(ctx, t, 1.5, {editor:true}); }
      t.owner = 2; t.facing = -1;
      for (const wk of WEAPON_ORDER) { t.weapon = wk; drawTurretSprite(ctx, t, 2.5, {}); }
      for (const k of CRATE_ORDER) { drawCrateSprite(ctx, k, 100, 100, 1, {}); drawCrateIcon(ctx, k, 10, 10, 1); drawCrateLabel(ctx, k, 100, 60, 1); }
      for (const k of CRATE_ORDER) { drawCrateWithChute(ctx, {x:100,y:100,w:20,h:18,chute:true,t:1,phase:1,kind:k}, 1.2); drawCrateWithChute(ctx, {x:100,y:100,w:20,h:18,chute:false,t:1,phase:1,kind:k}, 1.2); }
      drawCrateLegend(ctx, 480, 5, false);
      drawCrateLegend(ctx, 480, 5, true);
      drawWater(ctx, {c0:11,c1:28,tick:0}, 1.3);
      drawWater(ctx, null, 1.3);
      pxHeart(ctx, 10, 10, '#fff', 1); pxBrick(ctx, 20, 10, 1);
      for (const wk of WEAPON_ORDER) pxGun(ctx, 30, 10, wk, 1);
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

  console.log('\n=== ВСЕГО ОШИБОК В КОНСОЛИ:', errors.length);
  errors.slice(0, 25).forEach(e => console.log('   -', e));
  if (errors.length) fail('browser console errors: ' + errors.length);
  if (failures.length) { console.error('offline smoke: ' + failures.length + ' failure(s)'); process.exit(1); }
  console.log('offline smoke: 9 maps, sprites and full frames passed');
  process.exit(0);
}, 900);
