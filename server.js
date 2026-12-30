const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 20;
const players = new Map(); // id -> {x, z}
let nextId = 1;

const page = fs.readFileSync(path.join(__dirname, 'index.html'));
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(page);
});
const wss = new WebSocketServer({ server, maxPayload: 512 });

function broadcast(msg, except) {
  const text = JSON.stringify(msg);
  for (const c of wss.clients) {
    if (c !== except && c.readyState === WebSocket.OPEN) c.send(text);
  }
}
const clamp = (v) => Math.max(-28, Math.min(28, v));

wss.on('connection', (ws) => {
  if (players.size >= MAX_PLAYERS) return ws.close(1013, 'full');
  const id = String(nextId++);
  players.set(id, { x: 0, z: 0 });
  ws.send(JSON.stringify({ t: 'welcome', id, players: Object.fromEntries(players) }));
  broadcast({ t: 'move', id, x: 0, z: 0 }, ws);

  let count = 0;
  const timer = setInterval(() => (count = 0), 1000);

  ws.on('error', () => {});
  ws.on('message', (data) => {
    if (++count > 30) return; // spam limit
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (!m) return;
    if (m.t === 'move' && Number.isFinite(m.x) && Number.isFinite(m.z)) {
      const p = { x: clamp(m.x), z: clamp(m.z) };
      players.set(id, p);
      broadcast({ t: 'move', id, ...p }, ws);
    } else if (m.t === 'hello') {
      broadcast({ t: 'hello', id }, ws);
    }
  });
  ws.on('close', () => {
    clearInterval(timer);
    players.delete(id);
    broadcast({ t: 'leave', id });
  });
});

server.listen(PORT, () => console.log('Listening on ' + PORT));
