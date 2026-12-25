const fs = require('fs');
const { JSDOM, VirtualConsole } = require('jsdom');
const html = fs.readFileSync(require('path').join(__dirname, '..', 'strg_v6.html'), 'utf8');
const errors = [], checks = [], updateCalls = [];
const nativeData = new Map();
nativeData.set('svalka_robots_settings_v1', JSON.stringify({controlMode:'desktop',mode:'duel',stick:'cross',fullscreen:true,themeId:'rust'}));
function check(name, ok, detail='') { checks.push({name,ok,detail}); console.log((ok?'OK  ':'FAIL')+' '+name+(detail?' · '+detail:'')); }
function fakeCtx() {
  const grad={addColorStop(){}};
  return new Proxy({}, {get(t,k){
    if(k==='canvas')return {width:960,height:540};
    if(k==='measureText')return () => ({width:20});
    if(k==='createLinearGradient'||k==='createRadialGradient')return () => grad;
    if(k==='getImageData')return (x,y,w,h)=>({data:new Uint8ClampedArray(Math.max(4,w*h*4)),width:w,height:h});
    if(k==='createImageData')return (a,b)=>{const ww=(typeof a==='object'?a.width:a)||1,hh=(typeof a==='object'?a.height:b)||1;return {data:new Uint8ClampedArray(ww*hh*4),width:ww,height:hh};};
    if(k==='createPattern')return () => ({});
    if(typeof t[k]!=='undefined')return t[k];
    return () => {};
  },set(t,k,v){t[k]=v;return true;}});
}
const vc=new VirtualConsole();vc.on('jsdomError',e=>errors.push(e.message));vc.on('error',(...a)=>errors.push(a.join(' ')));
const dom=new JSDOM(html,{runScripts:'dangerously',pretendToBeVisual:true,virtualConsole:vc,url:'file:///android_asset/game.html',beforeParse(w){
  const localData = new Map();
  Object.defineProperty(w, 'localStorage', { value:{
    getItem:k => localData.has(k) ? localData.get(k) : null,
    setItem:(k,v) => localData.set(k,String(v)),
    removeItem:k => localData.delete(k), clear:() => localData.clear()
  }});
  w.HTMLCanvasElement.prototype.getContext=function(){if(!this.__ctx)this.__ctx=fakeCtx();return this.__ctx;};
  w.AudioContext=function(){return {createGain:()=>({gain:{value:1,setTargetAtTime(){},linearRampToValueAtTime(){}},connect(){},disconnect(){}}),createBufferSource:()=>({connect(){},start(){},stop(){},playbackRate:{value:1}}),createBuffer:(c,l)=>({getChannelData:()=>new Float32Array(l),duration:1}),createDynamicsCompressor:()=>({threshold:{value:0},knee:{value:0},ratio:{value:0},attack:{value:0},release:{value:0},connect(){}}),decodeAudioData:(b,ok)=>ok&&ok({duration:1}),destination:{},currentTime:0,state:'running',resume:()=>Promise.resolve(),sampleRate:44100};};
  w.matchMedia=q=>({matches:q.includes('coarse'),media:q,addListener(){},removeListener(){},addEventListener(){},removeEventListener(){}});
  w.fetch=(...a)=>{const u=String(a[0]);if(!u.startsWith('data:')&&!u.startsWith('blob:'))errors.push('Unexpected fetch: '+u.slice(0,160));return Promise.reject(new Error('offline'));};
  w.requestAnimationFrame=()=>0;w.cancelAnimationFrame=()=>{};
  w.StorageAndroid={
    getString:(k,f)=>['svalka_robots_settings_v1','svalka_robots_levels_v1','svalka_robots_draft_v1'].includes(k)&&nativeData.has(k)?nativeData.get(k):f,
    setString:(k,v)=>{if(!['svalka_robots_settings_v1','svalka_robots_levels_v1','svalka_robots_draft_v1'].includes(k))return false;nativeData.set(k,String(v));return true;},
    removeString:k=>{if(!['svalka_robots_settings_v1','svalka_robots_levels_v1','svalka_robots_draft_v1'].includes(k))return false;nativeData.delete(k);return true;},
    getContentInfo:()=>JSON.stringify({version:'1.5',code:6,shellCode:1,canRollback:false}),
    checkForUpdates:manual=>{updateCalls.push(manual);}
  };
  w.localStorage.setItem('svalka_robots_levels_v1', JSON.stringify([{id:'legacy-level'}]));
  w.localStorage.setItem('svalka_robots_draft_v1', JSON.stringify({id:'legacy-draft',rows:[]}));
  w.addEventListener('error',e=>errors.push(e.message));
}});
const w=dom.window;
setTimeout(()=>{
  try {
    const S=w.__svalka;
    check('debug API exists',!!S);
    check('legacy levels migrate to native storage',nativeData.get('svalka_robots_levels_v1')==='[{\"id\":\"legacy-level\"}]'&&w.localStorage.getItem('svalka_robots_levels_v1')===null,nativeData.get('svalka_robots_levels_v1'));
    check('legacy draft migrates to native storage',nativeData.get('svalka_robots_draft_v1')==='{\"id\":\"legacy-draft\",\"rows\":[]}'&&w.localStorage.getItem('svalka_robots_draft_v1')===null,nativeData.get('svalka_robots_draft_v1'));
    if(!S)throw new Error('no __svalka');
    check('Android content identity',S.content.android===true&&S.content.version==='1.5'&&S.content.code===6,JSON.stringify(S.content));
    check('desktop saved mode is rejected',w.eval('S.controlMode')==='mobile'&&w.eval('S.mode')==='ai'&&w.eval('S.fullscreen')===false,JSON.stringify(w.eval('({mode:S.controlMode,game:S.mode,fs:S.fullscreen,stick:S.stick})')));
    check('cross touch scheme retained',w.eval('S.stick')==='cross'&&S.touch.active===true&&S.touch.stick==='cross',JSON.stringify(S.touch));
    check('Android root class',w.document.documentElement.classList.contains('android-shell'));
    check('keyboard tab hidden',w.getComputedStyle(w.document.querySelector('[data-tab="controls"]')).display==='none');
    check('desktop mode selector hidden',w.getComputedStyle(w.document.querySelector('#ctlSeg')).display==='none');
    check('settings defaults to touch tab',w.eval('settingsTab')==='device');
    const update=w.document.querySelector('#androidUpdateButton');
    check('manual update button visible',update&&!update.classList.contains('hidden'));
    update.click();check('manual update calls native bridge',updateCalls.length===1&&updateCalls[0]===true,JSON.stringify(updateCalls));
    check('version lower-right label',w.document.querySelector('#versionLabel').textContent==='ВЕРСИЯ 1.5');
    check('obsolete reload controls and help wording are absent',!w.document.querySelector('[data-hold="reload"]')&&!w.document.body.textContent.includes('блок и заряд')&&w.document.querySelector('[data-hold="down"] .lbl-g').textContent==='БЛОК'&&w.eval("!TOUCH_ACTS.includes('reload')&&!('reload' in TOUCH.btnCounts)&&!BIND_ACTIONS.some(a=>a.id==='reload')&&!('reload' in S.binds.p1)&&!('reload' in mergeSettings({binds:{p1:{reload:'KeyR'},p2:{reload:'ShiftRight'}}}).binds.p1)"));
    const visibleButtons=Array.from(w.document.querySelectorAll('button')).filter(b=>w.getComputedStyle(b).display!=='none').map(b=>b.textContent.trim());
    check('no visible APK/EXE download buttons',!visibleButtons.some(t=>/APK|EXE|СКАЧАТЬ/i.test(t)),visibleButtons.filter(t=>/APK|EXE|СКАЧАТЬ/i.test(t)).join(','));
    w.eval("lsSet('svalka_robots_levels_v1',[{id:'native-test'}])");
    check('native shared storage write',nativeData.get('svalka_robots_levels_v1')==='[{"id":"native-test"}]',nativeData.get('svalka_robots_levels_v1'));
    w.localStorage.setItem('svalka_robots_levels_v1','[{"id":"wrong-local"}]');
    check('native storage has priority',w.eval("lsGet('svalka_robots_levels_v1',[])")[0].id==='native-test');
    w.eval("lsSet('svalka_robots_draft_v1',{id:'delete-me'})");w.localStorage.setItem('svalka_robots_draft_v1','stale');w.eval("lsDel('svalka_robots_draft_v1')");
    check('delete removes native and legacy copies',!nativeData.has('svalka_robots_draft_v1')&&w.localStorage.getItem('svalka_robots_draft_v1')===null&&w.eval("lsGet('svalka_robots_draft_v1',null)")===null);
    w.eval('renderModeList()');check('duel option absent in APK',!w.document.querySelector('#modeList [data-mode=\"duel\"]'));
    w.eval("ED=makeEditorState(newEditorLevel(BUILTIN_LEVELS[0]));ED.testMode='duel';syncEditorModeSelect();");check('editor duel option absent in APK',!w.document.querySelector('#edMode option[value=\"duel\"]')&&w.eval('ED.testMode').startsWith('ai:'));
    w.eval("setStickStyle('arrows')");check('arrows scheme works',w.eval('S.stick')==='arrows'&&S.touch.stick==='arrows');
    w.eval("setStickStyle('joystick')");check('joystick scheme works',w.eval('S.stick')==='joystick'&&S.touch.stick==='joystick');
    w.eval("setControlMode('desktop')");check('desktop mode cannot be enabled',w.eval('S.controlMode')==='mobile');
    check('back on menu returns exit',w.eval('handleBackAction()')===false);
    w.eval('openHelp()');check('touch help replaces keyboard table',w.document.querySelector('#helpControlsTitle').textContent==='СЕНСОРНОЕ УПРАВЛЕНИЕ'&&w.document.querySelector('#helpKeyTable').textContent.includes('Джойстик'));
    check('back from help handled',w.eval('handleBackAction()')===true&&S.screen==='menu');
    S.startLevel('rustyard',{mode:'duel'});check('duel cannot be started in APK',w.eval('__svalka.game.mode')==='ai');
    S.startLevel('rustyard',{mode:'online'});check('explicit online mode remains available',w.eval('__svalka.game.mode')==='online');
    check('HTML title matches content',w.document.title.includes('версия 1.5'),w.document.title);
    let cleartextError='';try{w.eval("netNormalizeRelay('ws://example.ru/ws')");}catch(e){cleartextError=String(e.message);}
    check('APK rejects cleartext relay',cleartextError.includes('wss://'),cleartextError);
    check('APK accepts secure relay',w.eval("netNormalizeRelay('wss://example.ru/ws')")==='wss://example.ru/ws');
    w.eval("lsSet(NET_RELAY_STORE,'wss://example.ru/ws')");
    check('relay preference stays outside native game keys',!nativeData.has('svalka_robots_relay_v1')&&w.localStorage.getItem('svalka_robots_relay_v1')==='"wss://example.ru/ws"');
    S.startLevel('rustyard',{mode:'ai'});
    w.document.dispatchEvent(new w.KeyboardEvent('keydown',{key:'d',code:'KeyD',bubbles:true}));
    w.dispatchEvent(new w.KeyboardEvent('keydown',{key:'d',code:'KeyD',bubbles:true}));
    check('physical keyboard not bound in APK',w.eval('keysDown.size')===0,'keys='+w.eval('keysDown.size'));
    check('no browser network requests',!errors.some(e=>e.startsWith('Unexpected fetch')));
    check('no runtime errors',errors.length===0,errors.slice(0,4).join(' | '));
  } catch(e) { check('test harness completed',false,e.stack); }
  const failed=checks.filter(c=>!c.ok).length;
  console.log(`RESULT: ${checks.length-failed}/${checks.length} passed`);
  process.exit(failed?1:0);
},900);
