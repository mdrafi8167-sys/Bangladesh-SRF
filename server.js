const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = process.env.PORT || 3000;
const { DATABASE_URL, GOOGLE_CLIENT_ID, FACEBOOK_APP_ID, FACEBOOK_APP_SECRET } = process.env;
const MAX_PLAYERS = 20;

// ---------- Storage ----------
// DATABASE_URL thakle Postgres. Na thakle file (shudhu test er jonno, Render e muche jay).
let db = null;
const FILE = path.join(__dirname, 'users.json');
let memory = {};
async function initStore() {
  if (DATABASE_URL) {
    const { Pool } = require('pg');
    db = new Pool({ connectionString: DATABASE_URL, ssl: { rejectUnauthorized: true } });
    await db.query(`CREATE TABLE IF NOT EXISTS users (
      id CHAR(8) PRIMARY KEY, login TEXT UNIQUE, token TEXT UNIQUE, data JSONB NOT NULL)`);
  } else if (fs.existsSync(FILE)) memory = JSON.parse(fs.readFileSync(FILE));
}
const saveFile = () => fs.writeFileSync(FILE, JSON.stringify(memory));
async function find(field, value) { // field: id | login | token
  if (!value) return null;
  if (db) {
    const r = await db.query(`SELECT id, login, token, data FROM users WHERE ${field} = $1`, [value]);
    return r.rows[0] || null;
  }
  return Object.values(memory).find((u) => u[field] === value) || null;
}
async function insert(u) { // false mane ID age theke ache
  if (db) {
    const r = await db.query('INSERT INTO users VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING',
      [u.id, u.login, u.token, u.data]);
    return r.rowCount === 1;
  }
  if (memory[u.id]) return false;
  memory[u.id] = u; saveFile(); return true;
}
async function update(u) {
  if (db) await db.query('UPDATE users SET token = $2, data = $3 WHERE id = $1', [u.id, u.token, u.data]);
  else { memory[u.id] = u; saveFile(); }
}

// ---------- Login ----------
const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const cleanName = (n) => String(n || '').trim().slice(0, 16) || 'Player';
async function getJson(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error('Login verify holo na');
  return r.json();
}
async function identify(provider, credential, name) {
  if (provider === 'guest') return { login: null, name };
  const c = encodeURIComponent(String(credential));
  if (provider === 'google' && GOOGLE_CLIENT_ID) {
    const g = await getJson('https://oauth2.googleapis.com/tokeninfo?id_token=' + c);
    if (g.aud !== GOOGLE_CLIENT_ID) throw new Error('Login verify holo na');
    return { login: 'google:' + g.sub, name: name || g.name };
  }
  if (provider === 'facebook' && FACEBOOK_APP_ID && FACEBOOK_APP_SECRET) {
    const d = await getJson(`https://graph.facebook.com/debug_token?input_token=${c}&access_token=${FACEBOOK_APP_ID}|${FACEBOOK_APP_SECRET}`);
    if (!d.data?.is_valid || d.data.app_id !== FACEBOOK_APP_ID) throw new Error('Login verify holo na');
    const me = await getJson('https://graph.facebook.com/me?fields=name&access_token=' + c);
    return { login: 'facebook:' + d.data.user_id, name: name || me.name };
  }
  throw new Error('Ei login ekhono chalu na');
}
async function profile(u) {
  const friends = [];
  for (const id of u.data.friends) {
    const f = await find('id', id);
    if (f) friends.push({ id, name: f.data.name });
  }
  const { name, level, coins, char, outfit, owned, daily } = fill(u.data);
  return { id: u.id, name, level, coins, char, outfit, owned, dailyReady: daily !== today(), friends };
}
const SHOP = { classic: 0, red: 200, green: 200, white: 300, black: 400 }; // outfit: dam
const today = () => new Date().toISOString().slice(0, 10);
function fill(d) {
  d.char ||= 'male'; d.outfit ||= 'classic'; d.owned ||= ['classic'];
  return d;
}
async function auth(b) {
  const u = await find('token', hash(b.token));
  if (!u) throw new Error('Abar login koro');
  fill(u.data);
  return u;
}
async function save(u) {
  await update(u);
  return { profile: await profile(u) };
}

const routes = {
  async '/api/login'(b) {
    const who = await identify(b.provider, b.credential, b.name && cleanName(b.name));
    const token = crypto.randomBytes(32).toString('hex');
    let u = await find('login', who.login);
    if (u) { u.token = hash(token); await update(u); }
    else {
      do { // 8 digit, karo sathe milbe na
        u = { id: String(crypto.randomInt(0, 1e8)).padStart(8, '0'), login: who.login, token: hash(token),
          data: { name: cleanName(who.name), level: 1, coins: 500, friends: [] } };
      } while (!(await insert(u)));
    }
    return { token, profile: await profile(u) };
  },
  async '/api/char'(b) {
    const u = await auth(b);
    if (b.char !== 'male' && b.char !== 'female') throw new Error('Character nai');
    u.data.char = b.char;
    return save(u);
  },
  async '/api/buy'(b) {
    const u = await auth(b);
    if (!Object.hasOwn(SHOP, b.item)) throw new Error('Item nai');
    if (u.data.owned.includes(b.item)) throw new Error('Age theke kena ache');
    if (u.data.coins < SHOP[b.item]) throw new Error('Coin kom');
    u.data.coins -= SHOP[b.item];
    u.data.owned.push(b.item);
    return save(u);
  },
  async '/api/equip'(b) {
    const u = await auth(b);
    if (!u.data.owned.includes(b.item)) throw new Error('Age kino');
    u.data.outfit = b.item;
    return save(u);
  },
  async '/api/daily'(b) {
    const u = await auth(b);
    if (u.data.daily === today()) throw new Error('Ajker bonus neya shesh');
    u.data.daily = today();
    u.data.coins += 100;
    return save(u);
  },
  async '/api/me'(b) {
    const u = await find('token', hash(b.token));
    if (!u) throw new Error('Abar login koro');
    return { profile: await profile(u) };
  },
  async '/api/friend'(b) {
    const u = await find('token', hash(b.token));
    if (!u) throw new Error('Abar login koro');
    const f = await find('id', String(b.id));
    if (!f || f.id === u.id) throw new Error('Ei ID pawa jay nai');
    if (!u.data.friends.includes(f.id) && u.data.friends.length < 100) u.data.friends.push(f.id);
    await update(u);
    return { profile: await profile(u) };
  },
};

// ---------- HTTP ----------
const files = {
  '/': ['index.html', 'text/html; charset=utf-8'],
};
function reply(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}
const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/api/config') return reply(res, 200, { google: GOOGLE_CLIENT_ID || null, facebook: FACEBOOK_APP_ID || null });
  if (req.method === 'POST' && Object.hasOwn(routes, url)) {
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > 8000) req.destroy(); });
    req.on('end', async () => {
      try { reply(res, 200, await routes[url](JSON.parse(body))); }
      catch (e) { console.error(e.message); reply(res, 400, { error: e.message }); }
    });
    return;
  }
  if (!Object.hasOwn(files, url)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': files[url][1] });
  fs.createReadStream(path.join(__dirname, files[url][0])).pipe(res);
});

// ---------- Multiplayer ----------
const players = new Map(); // id -> {x, z}
const wss = new WebSocketServer({ server, maxPayload: 512 });
function broadcast(msg, except) {
  const text = JSON.stringify(msg);
  for (const c of wss.clients) if (c !== except && c.readyState === WebSocket.OPEN) c.send(text);
}
const clamp = (v) => Math.max(-28, Math.min(28, v));

wss.on('connection', async (ws, req) => {
  ws.on('error', () => {});
  const token = new URL(req.url, 'http://x').searchParams.get('token');
  const u = await find('token', hash(token)).catch(() => null);
  if (!u) return ws.close(1008, 'login');
  const id = u.id;
  if (ws.readyState !== WebSocket.OPEN) return;
  if (players.has(id) || players.size >= MAX_PLAYERS) return ws.close(1013, 'busy');
  const { char, outfit } = fill(u.data);
  players.set(id, { x: 0, z: 0, char, outfit });
  ws.send(JSON.stringify({ t: 'welcome', id, players: Object.fromEntries(players) }));
  broadcast({ t: 'move', id, x: 0, z: 0, char, outfit }, ws);

  let count = 0;
  const timer = setInterval(() => (count = 0), 1000);
  ws.on('message', (data) => {
    if (++count > 30) return;
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (!m) return;
    if (m.t === 'move' && Number.isFinite(m.x) && Number.isFinite(m.z)) {
      const p = { x: clamp(m.x), z: clamp(m.z), char, outfit };
      players.set(id, p);
      broadcast({ t: 'move', id, ...p }, ws);
    } else if (m.t === 'hello') broadcast({ t: 'hello', id }, ws);
  });
  ws.on('close', () => {
    clearInterval(timer);
    players.delete(id);
    broadcast({ t: 'leave', id });
  });
});

initStore().then(() => server.listen(PORT, () => console.log('Listening on ' + PORT)));
