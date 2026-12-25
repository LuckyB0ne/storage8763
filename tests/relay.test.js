'use strict';
const assert = require('assert');
let assertionCount = 0;
for (const name of ['ok', 'strictEqual', 'deepStrictEqual', 'notStrictEqual', 'match']) {
  const original = assert[name];
  assert[name] = function (...args) { original.apply(assert, args); assertionCount++; };
}
const fs = require('fs');
const http = require('http');
const WebSocket = require('ws');
const { createStorageServer, PROTOCOL } = require('../serve.js');

function once(ws, type, timeout = 2500) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); reject(new Error('Timed out waiting for ' + type)); }, timeout);
    const onMessage = data => {
      let msg; try { msg = JSON.parse(data.toString()); } catch (e) { return; }
      if (msg.type === type) { cleanup(); resolve(msg); }
    };
    const onClose = () => { cleanup(); reject(new Error('Socket closed while waiting for ' + type)); };
    const cleanup = () => { clearTimeout(timer); ws.off('message', onMessage); ws.off('close', onClose); };
    ws.on('message', onMessage); ws.on('close', onClose);
  });
}
function open(url) {
  const ws = new WebSocket(url);
  return new Promise((resolve, reject) => { ws.once('open', () => resolve(ws)); ws.once('error', reject); });
}
function send(ws, value) { ws.send(JSON.stringify(value)); }
function close(ws) { if (ws && ws.readyState < WebSocket.CLOSING) ws.close(); }
function get(port, pathname) {
  return new Promise((resolve, reject) => {
    http.get({ host:'127.0.0.1', port, path:pathname }, res => {
      const chunks = [];
      res.on('data', c => { chunks.push(c); });
      res.on('end', () => resolve({ status:res.statusCode, body:Buffer.concat(chunks).toString('utf8'), headers:res.headers }));
    }).on('error', reject);
  });
}

(async () => {
  const relay = createStorageServer({ maxRooms:2, roomTtlMs:60000 });
  await new Promise(resolve => relay.server.listen(0, '127.0.0.1', resolve));
  const port = relay.server.address().port;
  const url = 'ws://127.0.0.1:' + port + '/ws';
  const clients = [];
  try {
    const health = await get(port, '/health');
    assert.strictEqual(health.status, 200);
    assert.strictEqual(JSON.parse(health.body).protocol, PROTOCOL);
    for (const privatePath of ['/node_modules/ws/package.json', '/.git/config', '/android/signing/pass']) {
      assert.strictEqual((await get(port, privatePath)).status, 404);
    }
    const markdown = await get(port, '/RELAY.md');
    assert.strictEqual(markdown.status, 200);
    assert.match(markdown.headers['content-type'], /^text\/markdown; charset=utf-8/);
    const game = await get(port, '/strg_v6.html');
    assert.strictEqual(game.status, 200);
    assert.strictEqual(game.body, fs.readFileSync(require('path').join(__dirname, '..', 'strg_v6.html'), 'utf8'));

    // Relay-level malformed input checks are distinct from the game's snapshot
    // schema tests. Error responses must not crash the server or other rooms.
    const raw = await open(url); clients.push(raw);
    let errorPromise = once(raw, 'error');
    raw.send('{bad json');
    assert.strictEqual((await errorPromise).code, 'BAD_JSON');
    errorPromise = once(raw, 'error');
    raw.send(Buffer.from([1, 2, 3]));
    assert.strictEqual((await errorPromise).code, 'BINARY_NOT_ALLOWED');
    errorPromise = once(raw, 'error');
    send(raw, { type:'create', protocol:PROTOCOL + 1 });
    assert.strictEqual((await errorPromise).code, 'BAD_PROTOCOL');
    errorPromise = once(raw, 'error');
    send(raw, { type:'join', protocol:PROTOCOL, code:'0000' });
    assert.strictEqual((await errorPromise).code, 'BAD_CODE');
    errorPromise = once(raw, 'error');
    send(raw, { type:'message', protocol:PROTOCOL, data:{} });
    assert.strictEqual((await errorPromise).code, 'JOIN_REQUIRED');
    errorPromise = once(raw, 'error');
    raw.send(JSON.stringify({ protocol:PROTOCOL }));
    assert.strictEqual((await errorPromise).code, 'BAD_MESSAGE');

    const host = await open(url); clients.push(host);
    const createdPromise = once(host, 'created');
    send(host, { type:'create', protocol:PROTOCOL });
    const created = await createdPromise;
    assert.match(created.code, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/);
    assert.strictEqual(created.side, 1);

    const guest = await open(url); clients.push(guest);
    const joinedPromise = once(guest, 'joined');
    const hostPeerPromise = once(host, 'peer');
    const guestPeerPromise = once(guest, 'peer');
    send(guest, { type:'join', protocol:PROTOCOL, code:created.code.toLowerCase() });
    const joined = await joinedPromise;
    assert.strictEqual(joined.side, 2);
    assert.strictEqual((await hostPeerPromise).connected, true);
    assert.strictEqual((await guestPeerPromise).connected, true);

    const hostMessage = once(guest, 'message');
    send(host, { type:'message', data:{ type:'start', level:{ name:'TEST' }, startsIn:3000 } });
    assert.strictEqual((await hostMessage).data.level.name, 'TEST');
    const guestMessage = once(host, 'message');
    send(guest, { type:'message', data:{ type:'input', held:3, pressed:1 } });
    assert.strictEqual((await guestMessage).data.held, 3);

    const third = await open(url); clients.push(third);
    const fullPromise = once(third, 'error');
    send(third, { type:'join', protocol:PROTOCOL, code:created.code });
    assert.strictEqual((await fullPromise).code, 'ROOM_FULL');

    const otherHost = await open(url); clients.push(otherHost);
    const otherCreatedPromise = once(otherHost, 'created');
    send(otherHost, { type:'create', protocol:PROTOCOL });
    const otherCreated = await otherCreatedPromise;
    assert.notStrictEqual(otherCreated.code, created.code);
    const limited = await open(url); clients.push(limited);
    const limitPromise = once(limited, 'error');
    send(limited, { type:'create', protocol:PROTOCOL });
    assert.strictEqual((await limitPromise).code, 'ROOM_LIMIT');

    const hostGone = once(guest, 'peer');
    close(host);
    assert.strictEqual((await hostGone).reason, 'HOST_LEFT');
    console.log('relay tests: ' + assertionCount + '/' + assertionCount + ' passed');
  } finally {
    for (const ws of clients) close(ws);
    await new Promise(resolve => relay.server.close(resolve));
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
