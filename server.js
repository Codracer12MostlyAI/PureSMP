'use strict';
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const store = require('./store');
const mc = require('./mcping');

const PORT = process.env.PORT || 3000;
const PROD = process.env.NODE_ENV === 'production';
const SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const ENV_STAFF = (process.env.ADMIN_USERS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const LEADERBOARD_KEY = process.env.LEADERBOARD_API_KEY || '';

const CHANNELS = [
  { id: 'announcements', name: 'announcements', topic: 'Server news from the Pure SMP Team', staffOnly: true },
  { id: 'general', name: 'general', topic: 'Talk about anything' },
  { id: 'builds', name: 'builds', topic: 'Show off what you made' },
  { id: 'trading', name: 'trading', topic: 'Buy, sell and swap items' },
  { id: 'help', name: 'help', topic: 'Questions about joining or playing' },
];
const TICKET_CATEGORIES = ['Question', 'Bug report', 'Player report', 'Ban appeal', 'Other'];
const STATS = ['playtime', 'kills', 'deaths', 'mobs']; // kills = player kills
const COLORS = ['#829ff8', '#7fd1a8', '#f0b35a', '#ef8f8f', '#c49bf5', '#6fc6e8', '#e8a6d0', '#a8c66c'];
const NAME_RE = /^[A-Za-z0-9_]{3,16}$/; // Minecraft username rules
const HISTORY = 300; // messages kept per channel
const POLL_MS = 60e3; // how often the Minecraft server is pinged
const COOKIE = 'smp_session';
const ADMIN_COOKIE = 'smp_admin';
const TEAM = { id: 'team', name: 'Pure SMP Team', role: 'staff', color: '#829ff8', team: true };

if (!process.env.SESSION_SECRET) console.warn('SESSION_SECRET is not set: everyone is signed out on restart.');
if (!ADMIN_PASSWORD) console.warn('ADMIN_PASSWORD is not set: the admin panel is locked.');

const db = () => store.data;
const settings = () => db().settings;
const now = () => Date.now();
const newId = () => crypto.randomBytes(9).toString('base64url');

// ---------- auth ----------

function hashPassword(pw, salt = crypto.randomBytes(16).toString('hex')) {
  return salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
}

function checkPassword(pw, stored) {
  const [salt, hash] = stored.split(':');
  const a = Buffer.from(hash, 'hex');
  const b = crypto.scryptSync(pw, salt, 64);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const hmac = (body) => crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
const sameString = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};

function signToken(subject, ttlMs) {
  const body = `${subject}.${now() + ttlMs}`;
  return `${body}.${hmac(body)}`;
}

function readToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  const [subject, exp, sig] = parts;
  const good = hmac(`${subject}.${exp}`);
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
  if (Number(exp) < now()) return null;
  return subject;
}

const userFromToken = (token) => {
  const uid = readToken(token);
  return (uid && db().users[uid]) || null;
};

// Admin sessions are tied to the current password, so changing it signs everyone out.
const adminSubject = () => 'admin-' + crypto.createHash('sha256').update(ADMIN_PASSWORD + SECRET).digest('hex').slice(0, 16);
const isAdminToken = (token) => !!ADMIN_PASSWORD && readToken(token) === adminSubject();

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// Staff = usernames from the admin panel plus any in ADMIN_USERS.
const staffNames = () => new Set([...ENV_STAFF, ...settings().staff.map((n) => n.toLowerCase())]);

function syncRole(user) {
  const role = staffNames().has(user.nameLower) ? 'staff' : 'member';
  if (user.role !== role) {
    user.role = role;
    store.save();
  }
  return user;
}

const isStaff = (u) => !!u && u.role === 'staff';
const publicUser = (u) => (u ? { id: u.id, name: u.name, role: u.role, color: u.color } : null);
const authorOf = (userId) => (userId === TEAM.id ? TEAM : publicUser(db().users[userId]));

// Small in-memory limiter for sign-in attempts.
const attempts = new Map();
function limited(key, max, windowMs) {
  const t = now();
  const list = (attempts.get(key) || []).filter((x) => t - x < windowMs);
  list.push(t);
  attempts.set(key, list);
  return list.length > max;
}

// ---------- public site settings ----------

function publicConfig() {
  const s = settings();
  return {
    serverAddress: s.serverAddress,
    eaglerAddress: s.eaglerAddress,
    serverVersion: s.serverVersion,
    status: serverStatus,
    channels: CHANNELS,
    ticketCategories: TICKET_CATEGORIES,
  };
}

// ---------- app ----------

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '64kb' }));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

app.use((req, _res, next) => {
  const cookies = parseCookies(req.headers.cookie);
  const u = userFromToken(cookies[COOKIE]);
  req.user = u ? syncRole(u) : null;
  req.admin = isAdminToken(cookies[ADMIN_COOKIE]);
  next();
});

const fail = (res, status, error) => res.status(status).json({ error });
const requireUser = (req, res, next) => (req.user ? next() : fail(res, 401, 'Sign in to do that.'));
const requireStaff = (req, res, next) => (req.admin || isStaff(req.user) ? next() : fail(res, 403, 'Only staff can do that.'));
const requireAdmin = (req, res, next) => (req.admin ? next() : fail(res, 401, 'Sign in to the admin panel first.'));

const cookieOpts = (maxAge) => ({ httpOnly: true, sameSite: 'lax', secure: PROD, maxAge });

app.get('/healthz', (_req, res) => res.send('ok'));
app.get('/api/config', (_req, res) => res.json(publicConfig()));
app.get('/api/me', (req, res) => res.json({ user: publicUser(req.user), admin: req.admin }));

app.post('/api/register', (req, res) => {
  if (limited('auth:' + req.ip, 20, 10 * 60e3)) return fail(res, 429, 'Too many attempts. Wait a few minutes.');
  const name = String(req.body.name || '').trim();
  const password = String(req.body.password || '');
  if (!NAME_RE.test(name)) return fail(res, 400, 'Use your in-game name (Java or Eaglercraft): 3–16 letters, numbers or underscores.');
  if (password.length < 8) return fail(res, 400, 'Passwords need at least 8 characters.');
  const nameLower = name.toLowerCase();
  if (Object.values(db().users).some((u) => u.nameLower === nameLower)) {
    return fail(res, 409, 'That username already has an account. Sign in instead.');
  }
  const user = {
    id: newId(),
    name,
    nameLower,
    pass: hashPassword(password),
    color: COLORS[Object.keys(db().users).length % COLORS.length],
    createdAt: now(),
  };
  db().users[user.id] = syncRole(user);
  store.save();
  res.cookie(COOKIE, signToken(user.id, 30 * 864e5), cookieOpts(30 * 864e5));
  res.json({ user: publicUser(user) });
});

app.post('/api/login', (req, res) => {
  if (limited('auth:' + req.ip, 20, 10 * 60e3)) return fail(res, 429, 'Too many attempts. Wait a few minutes.');
  const nameLower = String(req.body.name || '').trim().toLowerCase();
  const user = Object.values(db().users).find((u) => u.nameLower === nameLower);
  if (!user || !checkPassword(String(req.body.password || ''), user.pass)) {
    return fail(res, 401, 'Username or password is wrong.');
  }
  res.cookie(COOKIE, signToken(user.id, 30 * 864e5), cookieOpts(30 * 864e5));
  res.json({ user: publicUser(syncRole(user)) });
});

app.post('/api/logout', (_req, res) => {
  res.clearCookie(COOKIE);
  res.json({ ok: true });
});

// ---------- chat ----------

function serializeMessage(m) {
  return { id: m.id, channel: m.channel, text: m.text, ts: m.ts, author: authorOf(m.userId) };
}

function addMessage(channelId, userId, text) {
  const msg = { id: newId(), channel: channelId, userId, text, ts: now() };
  const list = (db().messages[channelId] ||= []);
  list.push(msg);
  if (list.length > HISTORY) list.splice(0, list.length - HISTORY);
  store.save();
  io.emit('chat:new', serializeMessage(msg));
  return msg;
}

function deleteMessage(channelId, id) {
  const list = db().messages[channelId] || [];
  const i = list.findIndex((m) => m.id === id);
  if (i < 0) return false;
  list.splice(i, 1);
  store.save();
  io.emit('chat:deleted', { channel: channelId, id });
  return true;
}

app.get('/api/channels/:id/messages', (req, res) => {
  if (!CHANNELS.some((c) => c.id === req.params.id)) return fail(res, 404, 'That channel does not exist.');
  const list = db().messages[req.params.id] || [];
  res.json({ messages: list.slice(-100).map(serializeMessage) });
});

// ---------- leaderboard ----------

function findPlayer(name) {
  return Object.values(db().leaderboard).find((p) => p.player.toLowerCase() === name.toLowerCase());
}

function upsertPlayer(input) {
  const player = String(input.player || '').trim();
  if (!NAME_RE.test(player)) throw new Error('Player names are 3–16 letters, numbers or underscores.');
  const row = findPlayer(player) || { id: newId() };
  row.player = player;
  for (const stat of STATS) {
    if (input[stat] === undefined || input[stat] === '' || input[stat] === null) {
      row[stat] = row[stat] || 0;
      continue;
    }
    const n = Number(input[stat]);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${stat} must be a number of 0 or more.`);
    row[stat] = Math.round(n * 1000) / 1000;
  }
  row.updatedAt = now();
  db().leaderboard[row.id] = row;
  return row;
}

const leaderboardList = () => Object.values(db().leaderboard);
const announceLeaderboard = () => io.emit('leaderboard:update', leaderboardList());

app.get('/api/leaderboard', (_req, res) => res.json({ players: leaderboardList() }));

app.post('/api/leaderboard', requireStaff, (req, res) => {
  try {
    const row = upsertPlayer(req.body);
    store.save();
    announceLeaderboard();
    res.json({ player: row });
  } catch (err) {
    fail(res, 400, err.message);
  }
});

app.delete('/api/leaderboard/:id', requireStaff, (req, res) => {
  delete db().leaderboard[req.params.id];
  store.save();
  announceLeaderboard();
  res.json({ ok: true });
});

// For the PureStats plugin or a script: POST {players: [{player, playtime, kills, deaths, mobs}]}
// with header "x-api-key: <LEADERBOARD_API_KEY>".
app.post('/api/leaderboard/sync', (req, res) => {
  if (!LEADERBOARD_KEY || !sameString(req.headers['x-api-key'] || '', LEADERBOARD_KEY)) {
    return fail(res, 401, 'Invalid API key.');
  }
  const players = Array.isArray(req.body.players) ? req.body.players.slice(0, 1000) : [];
  const errors = [];
  for (const p of players) {
    try { upsertPlayer(p); } catch (err) { errors.push({ player: p && p.player, error: err.message }); }
  }
  store.save();
  announceLeaderboard();
  res.json({ updated: players.length - errors.length, errors });
});

// ---------- live server status + automatic playtime ----------

let serverStatus = null; // null until an address is set and pinged

async function pollServer() {
  const address = settings().serverAddress;
  if (!address) {
    serverStatus = null;
    io.emit('status', serverStatus);
    return serverStatus;
  }
  try {
    const res = await mc.ping(address);
    const t = now();
    const names = res.sample.filter((n) => NAME_RE.test(n));
    for (const name of names) {
      const row = findPlayer(name) || { id: newId(), player: name, playtime: 0, kills: 0, deaths: 0, mobs: 0 };
      // Count the time since we last saw them, if they were here at the last ping.
      const gap = t - (row.lastSeen || 0);
      if (row.lastSeen && gap < POLL_MS * 2.5) row.playtime = Math.round((row.playtime + gap / 3600e3) * 1000) / 1000;
      row.lastSeen = t;
      row.updatedAt = t;
      db().leaderboard[row.id] = row;
    }
    serverStatus = {
      online: true,
      players: res.online,
      max: res.max,
      version: res.version,
      motd: res.motd,
      playing: names,
      namesHidden: res.online > 0 && names.length === 0,
      checkedAt: t,
    };
    if (names.length) {
      store.save();
      announceLeaderboard();
    }
  } catch (err) {
    serverStatus = { online: false, error: err.message, checkedAt: now() };
  }
  io.emit('status', serverStatus);
  return serverStatus;
}

// ---------- tickets ----------

function serializeTicket(t, full) {
  const last = t.messages[t.messages.length - 1];
  const out = {
    id: t.id,
    num: t.num,
    category: t.category,
    subject: t.subject,
    status: t.status,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    author: publicUser(db().users[t.userId]),
    replies: t.messages.length - 1,
    preview: last ? last.text.slice(0, 140) : '',
  };
  if (full) {
    out.messages = t.messages.map((m) => ({ id: m.id, text: m.text, ts: m.ts, author: authorOf(m.userId) }));
  }
  return out;
}

const canSeeTicket = (user, t) => t && (isStaff(user) || t.userId === user.id);

function announceTicket(t) {
  io.to('user:' + t.userId).to('staff').emit('ticket:update', serializeTicket(t, false));
}

app.get('/api/tickets', requireUser, (req, res) => {
  const list = Object.values(db().tickets)
    .filter((t) => canSeeTicket(req.user, t))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((t) => serializeTicket(t, false));
  res.json({ tickets: list });
});

app.post('/api/tickets', requireUser, (req, res) => {
  const category = TICKET_CATEGORIES.includes(req.body.category) ? req.body.category : 'Other';
  const subject = String(req.body.subject || '').trim().slice(0, 120);
  const text = String(req.body.text || '').trim().slice(0, 4000);
  if (!subject) return fail(res, 400, 'Add a subject so staff know what this is about.');
  if (!text) return fail(res, 400, 'Describe the problem before sending.');
  const open = Object.values(db().tickets).filter((t) => t.userId === req.user.id && t.status === 'open').length;
  if (open >= 5 && !isStaff(req.user)) return fail(res, 429, 'You have 5 open tickets. Close one before opening another.');
  const t = {
    id: newId(),
    num: ++db().ticketSeq,
    userId: req.user.id,
    category,
    subject,
    status: 'open',
    createdAt: now(),
    updatedAt: now(),
    messages: [{ id: newId(), userId: req.user.id, text, ts: now() }],
  };
  db().tickets[t.id] = t;
  store.save();
  announceTicket(t);
  res.json({ ticket: serializeTicket(t, true) });
});

app.get('/api/tickets/:id', requireUser, (req, res) => {
  const t = db().tickets[req.params.id];
  if (!canSeeTicket(req.user, t)) return fail(res, 404, 'Ticket not found.');
  res.json({ ticket: serializeTicket(t, true) });
});

app.post('/api/tickets/:id/reply', requireUser, (req, res) => {
  const t = db().tickets[req.params.id];
  if (!canSeeTicket(req.user, t)) return fail(res, 404, 'Ticket not found.');
  const text = String(req.body.text || '').trim().slice(0, 4000);
  if (!text) return fail(res, 400, 'Write a reply first.');
  t.messages.push({ id: newId(), userId: req.user.id, text, ts: now() });
  t.updatedAt = now();
  if (t.status === 'closed' && !isStaff(req.user)) t.status = 'open'; // a player reply reopens it
  store.save();
  announceTicket(t);
  res.json({ ticket: serializeTicket(t, true) });
});

app.post('/api/tickets/:id/status', requireUser, (req, res) => {
  const t = db().tickets[req.params.id];
  if (!canSeeTicket(req.user, t)) return fail(res, 404, 'Ticket not found.');
  t.status = req.body.status === 'closed' ? 'closed' : 'open';
  t.updatedAt = now();
  store.save();
  announceTicket(t);
  res.json({ ticket: serializeTicket(t, true) });
});

// ---------- admin panel ----------

app.get('/api/admin/me', (req, res) => res.json({ admin: req.admin, enabled: !!ADMIN_PASSWORD }));

app.post('/api/admin/login', (req, res) => {
  if (!ADMIN_PASSWORD) return fail(res, 503, 'The admin panel is locked. Set ADMIN_PASSWORD in Render, then redeploy.');
  if (limited('admin:' + req.ip, 8, 15 * 60e3)) return fail(res, 429, 'Too many attempts. Wait 15 minutes.');
  if (!sameString(req.body.password || '', ADMIN_PASSWORD)) return fail(res, 401, 'Wrong password.');
  res.cookie(ADMIN_COOKIE, signToken(adminSubject(), 7 * 864e5), cookieOpts(7 * 864e5));
  res.json({ admin: true });
});

app.post('/api/admin/logout', (_req, res) => {
  res.clearCookie(ADMIN_COOKIE);
  res.json({ ok: true });
});

function adminOverview() {
  const s = settings();
  return {
    settings: { serverAddress: s.serverAddress, eaglerAddress: s.eaglerAddress, serverVersion: s.serverVersion },
    status: serverStatus,
    staff: [...staffNames()].sort().map((key) => {
      const u = Object.values(db().users).find((x) => x.nameLower === key);
      const typed = settings().staff.find((n) => n.toLowerCase() === key);
      return { name: u ? u.name : typed || key, key, hasAccount: !!u, fromEnv: ENV_STAFF.includes(key) };
    }),
    announcements: (db().messages.announcements || []).slice(-30).reverse().map(serializeMessage),
    counts: {
      accounts: Object.keys(db().users).length,
      openTickets: Object.values(db().tickets).filter((t) => t.status === 'open').length,
      players: leaderboardList().length,
    },
  };
}

app.get('/api/admin/overview', requireAdmin, (_req, res) => res.json(adminOverview()));

app.put('/api/admin/settings', requireAdmin, async (req, res) => {
  const serverAddress = String(req.body.serverAddress || '').trim().replace(/^https?:\/\//, '');
  const eaglerAddress = String(req.body.eaglerAddress || '').trim();
  const serverVersion = String(req.body.serverVersion || '').trim().slice(0, 80);
  if (serverAddress && !/^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(serverAddress)) {
    return fail(res, 400, 'Server IP should look like play.puresmp.net or 123.45.67.89:25565.');
  }
  if (eaglerAddress && !/^wss?:\/\/[^\s]+$/.test(eaglerAddress)) {
    return fail(res, 400, 'The Eaglercraft address starts with wss:// (for example wss://play.puresmp.net).');
  }
  Object.assign(settings(), { serverAddress, eaglerAddress, serverVersion });
  store.save();
  await pollServer();
  io.emit('config:update', publicConfig());
  res.json(adminOverview());
});

app.post('/api/admin/refresh', requireAdmin, async (_req, res) => {
  await pollServer();
  res.json(adminOverview());
});

app.post('/api/admin/staff', requireAdmin, (req, res) => {
  const name = String(req.body.name || '').trim();
  if (!NAME_RE.test(name)) return fail(res, 400, 'Use an in-game name: 3–16 letters, numbers or underscores.');
  if (!staffNames().has(name.toLowerCase())) settings().staff.push(name);
  Object.values(db().users).forEach(syncRole);
  store.save();
  res.json(adminOverview());
});

app.delete('/api/admin/staff/:name', requireAdmin, (req, res) => {
  const key = req.params.name.toLowerCase();
  if (ENV_STAFF.includes(key)) return fail(res, 400, 'That name comes from ADMIN_USERS in Render. Remove it there.');
  settings().staff = settings().staff.filter((n) => n.toLowerCase() !== key);
  Object.values(db().users).forEach(syncRole);
  store.save();
  res.json(adminOverview());
});

app.post('/api/admin/announce', requireAdmin, (req, res) => {
  const text = String(req.body.text || '').trim().slice(0, 2000);
  if (!text) return fail(res, 400, 'Write the announcement first.');
  addMessage('announcements', TEAM.id, text);
  res.json(adminOverview());
});

app.delete('/api/admin/messages/:channel/:id', requireAdmin, (req, res) => {
  if (!deleteMessage(req.params.channel, req.params.id)) return fail(res, 404, 'Message not found.');
  res.json(adminOverview());
});

app.post('/api/admin/leaderboard/reset', requireAdmin, (_req, res) => {
  db().leaderboard = {};
  store.save();
  announceLeaderboard();
  res.json(adminOverview());
});

app.use('/api', (_req, res) => fail(res, 404, 'Not found.'));

// ---------- realtime ----------

const server = http.createServer(app);
const io = new Server(server);
const online = new Map(); // userId -> open socket count
const lastSent = new Map(); // userId -> timestamp, for chat slow mode

const onlineList = () => [...online.keys()].map((id) => publicUser(db().users[id])).filter(Boolean);

io.on('connection', (socket) => {
  const cookies = parseCookies(socket.handshake.headers.cookie);
  const user = userFromToken(cookies[COOKIE]);
  const admin = isAdminToken(cookies[ADMIN_COOKIE]);
  if (user) {
    syncRole(user);
    socket.join('user:' + user.id);
    if (isStaff(user)) socket.join('staff');
    online.set(user.id, (online.get(user.id) || 0) + 1);
    io.emit('presence', onlineList());
  } else {
    socket.emit('presence', onlineList());
  }

  socket.on('chat:send', (payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    if (!user) return reply({ error: 'Sign in to chat.' });
    const channel = CHANNELS.find((c) => c.id === (payload && payload.channel));
    if (!channel) return reply({ error: 'That channel does not exist.' });
    if (channel.staffOnly && !isStaff(user)) return reply({ error: 'Only staff can post in #' + channel.name + '.' });
    const text = String((payload && payload.text) || '').trim().slice(0, 1000);
    if (!text) return reply({ error: 'Type a message first.' });
    if (now() - (lastSent.get(user.id) || 0) < 700) return reply({ error: 'Slow down a little.' });
    lastSent.set(user.id, now());
    addMessage(channel.id, user.id, text);
    reply({ ok: true });
  });

  socket.on('chat:delete', (payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    const list = db().messages[payload && payload.channel] || [];
    const msg = list.find((m) => m.id === (payload && payload.id));
    if (!msg) return reply({ error: 'Message not found.' });
    if (!admin && (!user || (msg.userId !== user.id && !isStaff(user)))) {
      return reply({ error: 'You can only delete your own messages.' });
    }
    deleteMessage(payload.channel, payload.id);
    reply({ ok: true });
  });

  socket.on('chat:typing', (payload) => {
    if (!user || !CHANNELS.some((c) => c.id === (payload && payload.channel))) return;
    socket.broadcast.emit('chat:typing', { channel: payload.channel, user: publicUser(user) });
  });

  socket.on('disconnect', () => {
    if (!user) return;
    const n = (online.get(user.id) || 1) - 1;
    if (n <= 0) online.delete(user.id);
    else online.set(user.id, n);
    io.emit('presence', onlineList());
  });
});

// ---------- start ----------

store.init().then((where) => {
  const s = db().settings;
  s.serverAddress ??= process.env.SERVER_ADDRESS || '';
  s.eaglerAddress ??= '';
  s.serverVersion ??= process.env.SERVER_VERSION || '';
  s.staff ??= [];
  server.listen(PORT, () => console.log(`Pure SMP on http://localhost:${PORT} (state: ${where})`));
  pollServer();
  setInterval(pollServer, POLL_MS);
}).catch((err) => {
  console.error('Could not load saved state:', err);
  process.exit(1);
});

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    await store.flush();
    process.exit(0);
  });
}
