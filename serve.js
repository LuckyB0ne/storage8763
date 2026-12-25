// Static Storage №8763 site plus a deliberately small two-client WebSocket relay.
// The relay never simulates the game and never receives save-game storage.
// Bind 0.0.0.0 so the same file works locally, in Arena preview, and on Node hosting.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer, WebSocket } = require('ws');

const ROOT = __dirname;
const HOST = process.env.HOST || '0.0.0.0';
const PORT = Number(process.env.PORT || 8080);
const PROTOCOL = 1;
const MAX_ROOMS = Math.max(1, Number(process.env.MAX_ROOMS || 3));
const ROOM_TTL_MS = Math.max(60000, Number(process.env.ROOM_TTL_MS || 2 * 60 * 60 * 1000));
const MAX_PAYLOAD = 256 * 1024;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no easily confused 0/O, 1/I

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.apk': 'application/vnd.android.package-archive',
  '.exe': 'application/octet-stream',
  '.zip': 'application/zip'
};

function json(res, status, value) {
  const data = Buffer.from(JSON.stringify(value));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': data.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(data);
}

function createStorageServer(options = {}) {
  const rooms = new Map();
  const maxRooms = Math.max(1, Number(options.maxRooms || MAX_ROOMS));
  const roomTtl = Math.max(60000, Number(options.roomTtlMs || ROOM_TTL_MS));

  const server = http.createServer((req, res) => {
    let urlPath;
    try { urlPath = decodeURIComponent((req.url || '/').split('?')[0]); }
    catch (e) { res.writeHead(400); return res.end('Bad request'); }
    if (urlPath === '/health' || urlPath === '/api/health') {
      return json(res, 200, { ok:true, protocol:PROTOCOL, rooms:rooms.size, maxRooms });
    }
    if (urlPath === '/' || urlPath === '') urlPath = '/index.html';
    const filePath = path.join(ROOT, path.normalize(urlPath).replace(/^(\.\.[/\\])+/, ''));
    if (!filePath.startsWith(ROOT + path.sep) && filePath !== ROOT) {
      res.writeHead(403); return res.end('Forbidden');
    }
    const relative = path.relative(ROOT, filePath).split(path.sep);
    // Do not expose VCS, local configuration, dependencies, or signing material.
    if (relative.some(p => p.startsWith('.')) || relative[0] === 'node_modules' || relative[0] === 'android' && relative[1] === 'signing') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404 Not Found');
    }
    fs.readFile(filePath, (err, data) => {
      if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('404 Not Found'); }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      });
      res.end(data);
    });
  });

  const wss = new WebSocketServer({ noServer:true, maxPayload:MAX_PAYLOAD, clientTracking:true });

  function send(ws, message) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      try { ws.send(JSON.stringify(message)); } catch (e) { /* close handler cleans up */ }
    }
  }
  function fail(ws, code, message) { send(ws, { type:'error', code, message }); }
  function publicRoom(room) { return { code:room.code, hostConnected:!!room.host, guestConnected:!!room.guest }; }
  function makeCode() {
    for (let attempt = 0; attempt < 100; attempt++) {
      let code = '';
      for (let i = 0; i < 4; i++) code += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
      if (!rooms.has(code)) return code;
    }
    return null;
  }
  function detach(ws) {
    const meta = ws._storageRoom;
    if (!meta || !meta.room) return;
    const room = meta.room;
    if (meta.role === 'host') {
      if (rooms.get(room.code) === room) rooms.delete(room.code);
      room.host = null;
      if (room.guest) {
        send(room.guest, { type:'peer', connected:false, reason:'HOST_LEFT' });
        room.guest._storageRoom = null;
        try { room.guest.close(1000, 'Host left'); } catch (e) {}
      }
      room.guest = null;
    } else {
      if (room.guest === ws) room.guest = null;
      send(room.host, { type:'peer', connected:false, reason:'GUEST_LEFT' });
    }
    ws._storageRoom = null;
  }

  wss.on('connection', (ws, req) => {
    ws._storageRoom = null;
    ws._storageWindow = Date.now();
    ws._storageCount = 0;
    ws._storageAlive = true;
    ws.on('pong', () => { ws._storageAlive = true; });
    ws.on('close', () => detach(ws));
    ws.on('error', () => detach(ws));
    ws.on('message', (data, isBinary) => {
      if (isBinary) return fail(ws, 'BINARY_NOT_ALLOWED', 'Use JSON text messages');
      const now = Date.now();
      if (now - ws._storageWindow >= 10000) { ws._storageWindow = now; ws._storageCount = 0; }
      if (++ws._storageCount > 240) {
        try { ws.close(1008, 'Message rate limit'); } catch (e) {}
        return;
      }
      let msg;
      try {
        const text = data.toString('utf8');
        if (text.length > MAX_PAYLOAD) return fail(ws, 'MESSAGE_TOO_LARGE', 'Message is too large');
        msg = JSON.parse(text);
      } catch (e) { return fail(ws, 'BAD_JSON', 'Invalid JSON'); }
      if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.type !== 'string') {
        return fail(ws, 'BAD_MESSAGE', 'Invalid message');
      }
      const meta = ws._storageRoom;
      if (!meta) {
        if (msg.protocol !== PROTOCOL) return fail(ws, 'BAD_PROTOCOL', 'Unsupported relay protocol');
        if (msg.type === 'create') {
          if (rooms.size >= maxRooms) return fail(ws, 'ROOM_LIMIT', 'All relay rooms are busy');
          const code = makeCode();
          if (!code) return fail(ws, 'ROOM_LIMIT', 'Could not allocate a room');
          const room = { code, host:ws, guest:null, createdAt:now, touched:now };
          rooms.set(code, room);
          ws._storageRoom = { room, role:'host' };
          return send(ws, { type:'created', protocol:PROTOCOL, code, side:1, room:publicRoom(room) });
        }
        if (msg.type === 'join') {
          const code = typeof msg.code === 'string' ? msg.code.trim().toUpperCase() : '';
          if (!/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/.test(code)) return fail(ws, 'BAD_CODE', 'Enter four room characters');
          const room = rooms.get(code);
          if (!room || !room.host || now - room.touched > roomTtl) {
            if (room) rooms.delete(code);
            return fail(ws, 'ROOM_NOT_FOUND', 'Room not found or expired');
          }
          if (room.guest) return fail(ws, 'ROOM_FULL', 'This room already has two players');
          room.guest = ws; room.touched = now;
          ws._storageRoom = { room, role:'guest' };
          send(ws, { type:'joined', protocol:PROTOCOL, code, side:2, room:publicRoom(room) });
          send(room.host, { type:'peer', connected:true, room:publicRoom(room) });
          return send(ws, { type:'peer', connected:true, room:publicRoom(room) });
        }
        return fail(ws, 'JOIN_REQUIRED', 'Create or join a room first');
      }
      const room = meta.room;
      room.touched = now;
      if (now - room.createdAt > roomTtl) {
        detach(ws);
        return fail(ws, 'ROOM_EXPIRED', 'Room expired');
      }
      if (msg.type === 'ping') return send(ws, { type:'pong', at:msg.at });
      if (msg.type !== 'message' || !msg.data || typeof msg.data !== 'object' || Array.isArray(msg.data)) {
        return fail(ws, 'BAD_MESSAGE', 'Expected a relay message');
      }
      const other = meta.role === 'host' ? room.guest : room.host;
      if (!other || other.readyState !== WebSocket.OPEN) return fail(ws, 'PEER_OFFLINE', 'The other player is offline');
      // Relay-only: game messages are forwarded without interpreting their contents.
      send(other, { type:'message', data:msg.data });
    });
  });

  server.on('upgrade', (req, socket, head) => {
    let pathname;
    try { pathname = new URL(req.url || '/', 'http://relay.local').pathname; }
    catch (e) { socket.destroy(); return; }
    if (pathname !== '/ws') { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
  });

  const heartbeat = setInterval(() => {
    const now = Date.now();
    for (const [code, room] of rooms) {
      if (now - room.touched > roomTtl) {
        rooms.delete(code);
        for (const ws of [room.host, room.guest]) if (ws) {
          send(ws, { type:'peer', connected:false, reason:'ROOM_EXPIRED' });
          ws._storageRoom = null;
          try { ws.close(1000, 'Room expired'); } catch (e) {}
        }
      }
    }
    for (const ws of wss.clients) {
      if (ws._storageAlive === false) { detach(ws); try { ws.terminate(); } catch (e) {} continue; }
      ws._storageAlive = false;
      try { ws.ping(); } catch (e) {}
    }
  }, 30000);
  heartbeat.unref();

  server.on('close', () => {
    clearInterval(heartbeat);
    for (const ws of wss.clients) { try { ws.close(1001, 'Server shutting down'); } catch (e) {} }
    wss.close();
  });

  return { server, wss, rooms, maxRooms, protocol:PROTOCOL };
}

if (require.main === module) {
  const { server } = createStorageServer();
  server.listen(PORT, HOST, () => console.log('Storage №8763 site + relay on http://' + HOST + ':' + PORT + ' (WebSocket /ws)'));
}

module.exports = { createStorageServer, PROTOCOL, CODE_ALPHABET, MAX_PAYLOAD };
