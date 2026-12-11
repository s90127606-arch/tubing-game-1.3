const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const PORT = parseInt(process.env.PORT || '8081', 10);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.ico': 'image/x-icon' };

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const fp = path.join(__dirname, p);
  fs.readFile(fp, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(fp)] || 'application/octet-stream' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server });
const clients = new Map();      // id -> { ws, room }
const rooms = new Map();        // name -> { admin, members:Set }

function roomList() { return Array.from(rooms.keys()); }
function broadcastRooms() {
  const data = { type: 'rooms', rooms: roomList() };
  for (const c of clients.values()) send(c.ws, data);
}
function send(ws, obj) { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function broadcastRoom(room, data, exceptId) {
  const r = rooms.get(room);
  if (!r) return;
  for (const id of r.members) {
    const c = clients.get(id);
    if (c && id !== exceptId) send(c.ws, data);
  }
}
function joinRoom(id, name) {
  const c = clients.get(id);
  if (!c) return;
  if (c.room) leaveRoom(id);
  c.room = name;
  if (!rooms.has(name)) rooms.set(name, { admin: id, members: new Set(), finishOrder: [] });
  const r = rooms.get(name);
  r.members.add(id);
  if (!r.finishOrder) r.finishOrder = [];
  // назначаем свободный слот в ряду (минимальный незанятый)
  const used = new Set();
  for (const mid of r.members) {
    const mc = clients.get(mid);
    if (mc && mc.slot != null) used.add(mc.slot);
  }
  let slot = 0;
  while (used.has(slot)) slot++;
  c.slot = slot;
  c.name = 'Игрок ' + (slot + 1);
  c.ready = false;
  // новый игрок сбрасывает готовность всех
  for (const mid of r.members) { const mc = clients.get(mid); if (mc) mc.ready = false; }
  send(c.ws, { type: 'joined', name, slot });
  broadcastRoster(name);
  broadcastRoom(name, { type: 'count', n: r.members.size });
  broadcastRooms();
}
function leaveRoom(id) {
  const c = clients.get(id);
  if (!c || !c.room) return;
  const roomName = c.room;
  const r = rooms.get(roomName);
  if (r) { r.members.delete(id); if (r.members.size) broadcastRoom(roomName, { type: 'count', n: r.members.size }); }
  c.room = null;
  c.slot = null;
  c.ready = false;
  send(c.ws, { type: 'joined', name: null });
  broadcastRoster(roomName);
  broadcastRooms();
}
function closeRoom(id, name) {
  const c = clients.get(id);
  if (!c) return;
  const target = name || c.room;
  const r = rooms.get(target);
  if (!r || r.admin !== id) return;   // только админ комнаты
  for (const mid of r.members) { const mc = clients.get(mid); if (mc) { mc.room = null; mc.slot = null; mc.ready = false; send(mc.ws, { type: 'joined', name: null }); } }
  rooms.delete(target);
  if (c.room === target) c.room = null;
  broadcastRooms();
}
function broadcastRoster(room) {
  const r = rooms.get(room);
  if (!r) return;
  const players = [];
  for (const mid of r.members) {
    const mc = clients.get(mid);
    if (mc) players.push({ id: mid, name: mc.name || 'Игрок', slot: mc.slot, ready: !!mc.ready, admin: r.admin === mid, wins: mc.wins || 0 });
  }
  players.sort((a, b) => (a.slot || 0) - (b.slot || 0));
  const data = { type: 'roster', players };
  for (const mid of r.members) { const mc = clients.get(mid); if (mc) send(mc.ws, data); }
}
function checkStart(room) {
  const r = rooms.get(room);
  if (!r || !r.members.size) return;
  for (const mid of r.members) { const mc = clients.get(mid); if (!mc || !mc.ready) return; }
  broadcastRoom(room, { type: 'start' });
  r.finishOrder = [];
  for (const mid of r.members) { const mc = clients.get(mid); if (mc) mc.ready = false; }
  broadcastRoster(room);
}

wss.on('connection', (ws) => {
  const id = Math.random().toString(36).slice(2);
  clients.set(id, { ws, room: null, slot: null, name: null, ready: false, wins: 0 });
  send(ws, { type: 'id', id });
  send(ws, { type: 'rooms', rooms: roomList() });

  ws.on('message', (buf) => {
    let m; try { m = JSON.parse(buf.toString()); } catch (e) { return; }
    if (m.type === 'rooms') {
      send(ws, { type: 'rooms', rooms: roomList() });
    } else if (m.type === 'create' || m.type === 'join') {
      const name = String(m.name || 'Комната').slice(0, 24);
      joinRoom(id, name);
    } else if (m.type === 'leave') {
      leaveRoom(id);
    } else if (m.type === 'ready') {
      const c = clients.get(id);
      if (c && c.room) {
        c.ready = (m.ready != null) ? !!m.ready : !c.ready;
        broadcastRoster(c.room);
        checkStart(c.room);
      }
    } else if (m.type === 'close') {
      closeRoom(id, m.room);
    } else if (m.type === 'finish') {
      const c = clients.get(id);
      const r = (c && c.room) ? rooms.get(c.room) : null;
      if (r) {
        if (!r.finishOrder) r.finishOrder = [];
        if (!r.finishOrder.includes(id)) {
          r.finishOrder.push(id);
          if (r.finishOrder.length === 1) {
            c.wins = (c.wins || 0) + 1;
            broadcastRoom(c.room, { type: 'win', id, wins: c.wins });
          }
          broadcastRoster(c.room);
        }
      }
    } else if (m.type === 'pos') {
      const c = clients.get(id);
      if (c && c.room) broadcastRoom(c.room, { type: 'pos', id, slot: c.slot, x: m.x, y: m.y, z: m.z, yaw: m.yaw, tube: m.tube, color: m.color }, id);
    }
  });

  ws.on('close', () => { leaveRoom(id); clients.delete(id); });
});

server.listen(PORT, () => console.log('Tubing rooms on http://localhost:' + PORT));