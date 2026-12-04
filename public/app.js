'use strict';

// ---------- helpers ----------

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// Build DOM without innerHTML so user text is never parsed as markup.
function el(tag, props, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    node.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return node;
}

function icon(name, cls = 'ico') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', cls);
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}

// Minecraft head from the player's skin, falling back to an initial.
function avatar(user, size = '') {
  const name = (user && user.name) || '?';
  const box = el('span', { class: 'avatar ' + size });
  if (user && user.team) {
    // The Pure SMP Team posts with the block logo.
    box.classList.add('team');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#mark');
    svg.append(use);
    box.append(svg);
    return box;
  }
  box.style.background = (user && user.color) || 'var(--surface-2)';
  box.textContent = name[0].toUpperCase();
  const img = new Image();
  img.alt = '';
  img.onload = () => { box.textContent = ''; box.append(img); };
  img.src = 'https://mc-heads.net/avatar/' + encodeURIComponent(name) + '/64';
  return box;
}

async function api(url, { method = 'GET', body } = {}) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong. Try again.');
  return data;
}

let toastTimer;
function toast(text, isError) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.toggle('error', !!isError);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2800);
}

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
const fullFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
function dayLabel(ts) {
  const d = new Date(ts), today = new Date();
  const yest = new Date(); yest.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === yest.toDateString()) return 'Yesterday';
  return dayFmt.format(d);
}
function ago(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  if (s < 86400 * 7) return Math.floor(s / 86400) + 'd ago';
  return fullFmt.format(ts);
}
function nameLine(user) {
  const strong = el('strong', { text: (user && user.name) || 'Deleted user' });
  if (user && user.color) strong.style.color = user.role === 'staff' ? 'var(--fg)' : user.color;
  return [strong, user && user.role === 'staff' ? el('span', { class: 'tag', text: 'Staff' }) : null];
}

// ---------- state ----------

const state = {
  me: null,
  admin: false,
  adminData: null,
  config: { channels: [], ticketCategories: [] },
  route: 'home',
  channel: 'general',
  messages: {}, // channel -> array
  loaded: new Set(),
  unread: new Set(),
  online: [],
  typing: new Map(), // userId -> {name, channel, until}
  players: [],
  stat: 'playtime',
  tickets: [],
  ticketFilter: 'open',
  ticketId: null, // null | 'new' | id
  ticket: null,
};
const isStaff = () => !!state.me && state.me.role === 'staff';
const canEditBoard = () => isStaff() || state.admin;

const KDR_MIN_KILLS = 3; // so one lucky kill doesn't top the KDR board
const count = (n) => Math.round(n).toLocaleString();
const kdr = (p) => (p.kills || 0) / Math.max(p.deaths || 0, 1);
// `always` tabs show from day one; the rest appear once someone has that stat.
const STATS = {
  playtime: { label: 'Playtime', unit: 'h', always: true, value: (p) => p.playtime || 0, fmt: (n) => n.toLocaleString(undefined, { maximumFractionDigits: 1 }) },
  kills: { label: 'Kills', unit: 'kills', always: true, value: (p) => p.kills || 0, fmt: count },
  kdr: { label: 'KDR', unit: 'K/D', always: true, value: kdr, fmt: (n) => n.toFixed(2) },
  deaths: { label: 'Deaths', unit: 'deaths', value: (p) => p.deaths || 0, fmt: count },
  mobs: { label: 'Mob kills', unit: 'mobs', value: (p) => p.mobs || 0, fmt: count },
};
const STORED_STATS = ['playtime', 'kills', 'deaths', 'mobs'];

// ---------- socket ----------

const socket = io({ autoConnect: true });

socket.on('connect', () => {
  // Messages sent while we were away: reload what we have.
  for (const ch of state.loaded) loadMessages(ch, true);
});
socket.on('presence', (list) => {
  state.online = list;
  renderMembers();
});
socket.on('chat:new', (msg) => {
  const list = (state.messages[msg.channel] ||= []);
  if (list.some((m) => m.id === msg.id)) return;
  list.push(msg);
  state.typing.delete(msg.author && msg.author.id);
  if (msg.channel === state.channel && state.route === 'chat') appendMessage(msg);
  else if (!state.me || msg.author.id !== state.me.id) {
    state.unread.add(msg.channel);
    renderChannels();
  }
  renderTyping();
});
socket.on('chat:deleted', ({ channel, id }) => {
  const list = state.messages[channel];
  if (!list) return;
  const i = list.findIndex((m) => m.id === id);
  if (i >= 0) list.splice(i, 1);
  if (channel === state.channel) renderMessages(false);
});
socket.on('chat:typing', ({ channel, user }) => {
  state.typing.set(user.id, { name: user.name, channel, until: Date.now() + 4000 });
  renderTyping();
});
socket.on('status', (status) => {
  state.config.status = status;
  renderConfig();
  if (state.route === 'leaderboard') renderLeaderboard();
});
socket.on('config:update', (config) => {
  state.config = config;
  renderConfig();
  if (state.route === 'leaderboard') renderLeaderboard();
});
socket.on('leaderboard:update', (players) => {
  state.players = players;
  if (state.route === 'leaderboard') renderLeaderboard();
});
socket.on('ticket:update', (summary) => {
  const i = state.tickets.findIndex((t) => t.id === summary.id);
  if (i >= 0) state.tickets[i] = summary;
  else state.tickets.unshift(summary);
  state.tickets.sort((a, b) => b.updatedAt - a.updatedAt);
  if (state.route === 'tickets') {
    renderTicketList();
    if (state.ticketId === summary.id) openTicket(summary.id, true);
  }
});
setInterval(() => {
  let changed = false;
  for (const [id, t] of state.typing) if (t.until < Date.now()) { state.typing.delete(id); changed = true; }
  if (changed) renderTyping();
}, 1000);

function reconnectSocket() {
  socket.disconnect();
  socket.connect();
}

// ---------- routing ----------

const VIEWS = ['home', 'chat', 'leaderboard', 'tickets', 'admin'];

function parseHash() {
  const parts = location.hash.replace(/^#\/?/, '').split('/');
  const route = VIEWS.includes(parts[0]) ? parts[0] : 'home';
  return { route, arg: parts[1] || null };
}

function route() {
  const { route, arg } = parseHash();
  state.route = route;
  for (const v of $$('[data-view]')) v.hidden = v.dataset.view !== route;
  for (const a of $$('#nav a')) a.classList.toggle('active', a.dataset.route === route && route !== 'home');
  document.body.classList.toggle('full', route === 'chat');
  $('#nav').classList.remove('open');
  $('#menu-btn').setAttribute('aria-expanded', 'false');
  document.title = route === 'home' ? 'Pure SMP' : `${route[0].toUpperCase() + route.slice(1)} · Pure SMP`;

  if (route === 'chat') enterChat();
  if (route === 'leaderboard') enterLeaderboard();
  if (route === 'tickets') enterTickets(arg);
  if (route === 'admin') enterAdmin();
  if (route !== 'home' || !pendingScroll) window.scrollTo(0, 0);
  if (route === 'home' && pendingScroll) {
    const target = document.getElementById(pendingScroll);
    pendingScroll = null;
    if (target) requestAnimationFrame(() => target.scrollIntoView());
  }
}

let pendingScroll = null;
document.addEventListener('click', (e) => {
  const link = e.target.closest('[data-goto]');
  if (!link) return;
  e.preventDefault();
  const id = link.dataset.goto;
  if (state.route === 'home') {
    document.getElementById(id).scrollIntoView();
    $('#nav').classList.remove('open');
  } else {
    pendingScroll = id;
    location.hash = '#/';
  }
});

window.addEventListener('hashchange', route);
$('#menu-btn').addEventListener('click', () => {
  const open = $('#nav').classList.toggle('open');
  $('#menu-btn').setAttribute('aria-expanded', String(open));
});

// ---------- auth ----------

let authMode = 'login';
let afterAuth = null;

function openAuth(mode = 'login', then) {
  afterAuth = then || null;
  setAuthMode(mode);
  $('#auth-error').textContent = '';
  $('#auth').showModal();
  $('#auth-name').focus();
}
function setAuthMode(mode) {
  authMode = mode;
  for (const b of $$('#auth .seg button')) b.classList.toggle('on', b.dataset.mode === mode);
  $('#auth-submit').textContent = mode === 'login' ? 'Sign in' : 'Create account';
  $('#auth-pass').autocomplete = mode === 'login' ? 'current-password' : 'new-password';
}
$$('#auth .seg button').forEach((b) => b.addEventListener('click', () => setAuthMode(b.dataset.mode)));
$('#auth-cancel').addEventListener('click', () => $('#auth').close());
$('#auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#auth-submit');
  btn.disabled = true;
  try {
    const { user } = await api(authMode === 'login' ? '/api/login' : '/api/register', {
      method: 'POST',
      body: { name: $('#auth-name').value, password: $('#auth-pass').value },
    });
    $('#auth').close();
    $('#auth-pass').value = '';
    setMe(user);
    toast(authMode === 'login' ? `Welcome back, ${user.name}.` : `Account created. Welcome, ${user.name}.`);
    if (afterAuth) afterAuth();
  } catch (err) {
    $('#auth-error').textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-auth]');
  if (b) openAuth(b.dataset.auth);
});

async function signOut() {
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  setMe(null);
  toast('Signed out.');
}

function setMe(user) {
  state.me = user;
  reconnectSocket();
  renderAccount();
  renderMePanel();
  renderComposer();
  renderMembers();
  if (state.route === 'leaderboard') renderLeaderboard();
  if (state.route === 'tickets') enterTickets(parseHash().arg);
  if (state.route === 'chat') renderMessages(false);
}

function renderAccount() {
  const btn = $('#account-btn');
  btn.replaceChildren();
  if (state.me) {
    btn.append(avatar(state.me, 'sm'), el('span', { class: 'name', text: state.me.name }));
    btn.setAttribute('aria-label', 'Signed in as ' + state.me.name + '. Sign out');
    btn.title = 'Sign out';
  } else {
    btn.textContent = 'Sign in';
    btn.removeAttribute('aria-label');
    btn.title = '';
  }
}
$('#account-btn').addEventListener('click', () => (state.me ? signOut() : openAuth('login')));

// ---------- home ----------

// "Online · 3/20 playing", "Offline" or "Launching soon"
function statusText(status) {
  if (!status) return { text: 'Launching soon', cls: '' };
  if (!status.online) return { text: 'Offline', cls: 'off' };
  return { text: `Online · ${status.players}/${status.max} playing`, cls: 'on' };
}

function renderConfig() {
  const { serverAddress, eaglerAddress, serverVersion, status } = state.config;
  $('#server-address').textContent = serverAddress || 'Address to be added';
  $('[data-copy="serverAddress"]').hidden = !serverAddress;
  $('#eagler-box').hidden = !eaglerAddress;
  $('#eagler-address').textContent = eaglerAddress || '';
  $('#server-version').textContent = serverVersion || 'To be confirmed';
  const s = statusText(status);
  const pill = $('#status-pill');
  pill.textContent = s.text;
  pill.className = 'status-pill ' + s.cls;
}
document.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-copy]');
  if (!btn) return;
  const value = state.config[btn.dataset.copy];
  try {
    await navigator.clipboard.writeText(value);
    toast('Copied ' + value);
  } catch {
    const range = document.createRange();
    range.selectNodeContents(btn.previousElementSibling);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    toast('Press Ctrl+C or ⌘C to copy.');
  }
});

// ---------- chat ----------

const channelById = (id) => state.config.channels.find((c) => c.id === id);

function enterChat() {
  if (!channelById(state.channel)) state.channel = 'general';
  state.unread.delete(state.channel);
  renderChannels();
  renderChatHead();
  renderComposer();
  renderMePanel();
  renderMembers();
  if (state.loaded.has(state.channel)) renderMessages(true);
  else loadMessages(state.channel);
}

async function loadMessages(channel, quiet) {
  if (!quiet && channel === state.channel) {
    $('#messages').replaceChildren(el('div', { class: 'empty' }, 'Loading messages…'));
  }
  try {
    const { messages } = await api(`/api/channels/${channel}/messages`);
    state.messages[channel] = messages;
    state.loaded.add(channel);
    if (channel === state.channel && state.route === 'chat') renderMessages(true);
  } catch (err) {
    if (channel === state.channel) {
      $('#messages').replaceChildren(el('div', { class: 'empty' }, el('strong', { text: 'Messages could not load.' }), err.message));
    }
  }
}

function switchChannel(id) {
  state.channel = id;
  state.unread.delete(id);
  enterChat();
  if (window.innerWidth > 820) $('#composer-input') && $('#composer-input').focus();
}

function renderChannels() {
  const ul = $('#channel-list');
  ul.replaceChildren(...state.config.channels.map((c) => el('li', null,
    el('button', {
      type: 'button',
      class: [c.id === state.channel && 'on', state.unread.has(c.id) && 'unread'].filter(Boolean).join(' '),
      'aria-current': c.id === state.channel ? 'true' : null,
      onclick: () => switchChannel(c.id),
    }, icon(c.staffOnly ? 'megaphone' : 'hash'), c.name),
  )));
}

function renderChatHead() {
  const c = channelById(state.channel);
  if (!c) return;
  $('#channel-name').textContent = c.name;
  $('#channel-topic').textContent = c.topic;
}

function renderComposer() {
  const form = $('#composer');
  const c = channelById(state.channel);
  if (!c) return;
  form.classList.remove('locked');
  if (!state.me) {
    form.classList.add('locked');
    form.replaceChildren(
      el('span', { text: 'Sign in to join the conversation.' }),
      el('button', { class: 'btn primary sm', type: 'button', onclick: () => openAuth('login') }, 'Sign in'),
    );
    return;
  }
  if (c.staffOnly && !isStaff()) {
    form.classList.add('locked');
    form.replaceChildren(el('span', { text: `Only staff can post in #${c.name}.` }));
    return;
  }
  const input = $('#composer-input') || el('input', { id: 'composer-input', maxlength: '1000', 'aria-label': 'Message' });
  input.placeholder = `Message #${c.name}`;
  form.replaceChildren(input, el('button', { class: 'icon-btn', type: 'submit', 'aria-label': 'Send' }, icon('send')));
}

let lastTypingSent = 0;
$('#composer').addEventListener('input', () => {
  if (Date.now() - lastTypingSent > 2500) {
    lastTypingSent = Date.now();
    socket.emit('chat:typing', { channel: state.channel });
  }
});
$('#composer').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('#composer-input');
  if (!input) return;
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  lastTypingSent = 0;
  socket.emit('chat:send', { channel: state.channel, text }, (res) => {
    if (res && res.error) {
      toast(res.error, true);
      if (!input.value) input.value = text;
    }
  });
});

function messageNode(msg, prev) {
  const grouped = prev && prev.author && msg.author && prev.author.id === msg.author.id && msg.ts - prev.ts < 5 * 60e3;
  const canDelete = state.me && (isStaff() || (msg.author && msg.author.id === state.me.id));
  const del = canDelete ? el('span', { class: 'del' }, el('button', {
    class: 'icon-btn', type: 'button', 'aria-label': 'Delete message', title: 'Delete message',
    onclick: () => socket.emit('chat:delete', { channel: msg.channel, id: msg.id }, (res) => res && res.error && toast(res.error, true)),
  }, icon('trash'))) : null;
  if (grouped) {
    return el('div', { class: 'msg', dataset: { id: msg.id } },
      el('span', { class: 'stamp', text: timeFmt.format(msg.ts) }),
      el('div', { class: 'body', text: msg.text }), del);
  }
  return el('div', { class: 'msg first', dataset: { id: msg.id } },
    avatar(msg.author),
    el('div', null,
      el('div', { class: 'meta' }, nameLine(msg.author), el('time', { datetime: new Date(msg.ts).toISOString(), text: dayLabel(msg.ts) + ' at ' + timeFmt.format(msg.ts) })),
      el('div', { class: 'body', text: msg.text })),
    del);
}

function renderMessages(scrollToEnd) {
  const box = $('#messages');
  const list = state.messages[state.channel] || [];
  const c = channelById(state.channel);
  if (!list.length) {
    box.replaceChildren(el('div', { class: 'empty' },
      el('span', { class: 'ico-lg' }, icon(c && c.staffOnly ? 'megaphone' : 'hash')),
      el('strong', { text: c ? `Welcome to #${c.name}` : 'No messages' }),
      el('span', { text: c && c.staffOnly ? 'Server news will show up here.' : 'This is the start of the channel. Say hello.' })));
    return;
  }
  const nearEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
  const nodes = [];
  let prev = null;
  for (const m of list) {
    if (!prev || new Date(prev.ts).toDateString() !== new Date(m.ts).toDateString()) {
      nodes.push(el('div', { class: 'day', text: dayLabel(m.ts) }));
      prev = null;
    }
    nodes.push(messageNode(m, prev));
    prev = m;
  }
  box.replaceChildren(...nodes);
  if (scrollToEnd || nearEnd) box.scrollTop = box.scrollHeight;
}

function appendMessage(msg) {
  const box = $('#messages');
  const list = state.messages[msg.channel];
  if (list.length === 1 || !box.querySelector('.msg')) return renderMessages(true);
  const prev = list[list.length - 2];
  const nearEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 160;
  if (new Date(prev.ts).toDateString() !== new Date(msg.ts).toDateString()) {
    box.append(el('div', { class: 'day', text: dayLabel(msg.ts) }), messageNode(msg, null));
  } else {
    box.append(messageNode(msg, prev));
  }
  if (nearEnd || (state.me && msg.author.id === state.me.id)) box.scrollTop = box.scrollHeight;
}

function renderTyping() {
  const names = [...state.typing.values()].filter((t) => t.channel === state.channel && t.until > Date.now()).map((t) => t.name);
  const box = $('#typing');
  if (!names.length) return (box.textContent = '');
  box.textContent = names.length === 1 ? `${names[0]} is typing…`
    : names.length === 2 ? `${names[0]} and ${names[1]} are typing…`
    : 'Several people are typing…';
}

function renderMembers() {
  const box = $('#members');
  const count = $('#online-count');
  if (count) count.textContent = state.online.length + ' online';
  if (!box) return;
  const staff = state.online.filter((u) => u.role === 'staff');
  const members = state.online.filter((u) => u.role !== 'staff');
  const group = (title, list) => [
    el('h4', { text: `${title} — ${list.length}` }),
    list.length
      ? el('ul', null, list.map((u) => el('li', null, el('span', { class: 'dot-wrap' }, avatar(u, 'sm')), el('span', { text: u.name }))))
      : el('p', { class: 'none', text: title === 'Staff' ? 'No staff online right now.' : 'Nobody else is here yet.' }),
  ];
  box.replaceChildren(...group('Staff', staff), ...group('Players', members));
}

function renderMePanel() {
  const box = $('#me-panel');
  if (!state.me) {
    box.replaceChildren(el('p', { style: 'font-size:13px;color:var(--muted);flex:1', text: 'Reading as a guest' }),
      el('button', { class: 'btn primary sm', type: 'button', onclick: () => openAuth('login') }, 'Sign in'));
    return;
  }
  box.replaceChildren(
    el('span', { class: 'dot-wrap' }, avatar(state.me, 'sm')),
    el('div', { class: 'who' }, el('strong', { text: state.me.name }), el('span', { text: isStaff() ? 'Staff' : 'Player' })),
    el('button', { class: 'link-btn', type: 'button', onclick: signOut }, 'Sign out'),
  );
}

// ---------- leaderboard ----------

async function enterLeaderboard() {
  renderLeaderboard();
  try {
    const { players } = await api('/api/leaderboard');
    state.players = players;
    renderLeaderboard();
  } catch (err) {
    toast(err.message, true);
  }
}

function renderLiveStrip() {
  const strip = $('#live-strip');
  const status = state.config.status;
  const s = statusText(status);
  const parts = [el('span', { class: 'status-pill ' + s.cls, text: s.text }), el('code', { text: state.config.serverAddress })];
  if (status && status.online && status.playing.length) {
    parts.push(el('span', { class: 'now-playing' }, 'Playing now: ',
      status.playing.flatMap((n, i) => [i ? ', ' : '', el('strong', { text: n })])));
  } else if (status && status.online && status.namesHidden) {
    parts.push(el('span', { class: 'now-playing', text: 'The server hides player names, so playtime cannot be counted yet.' }));
  } else if (status && !status.online) {
    parts.push(el('span', { class: 'now-playing', text: 'Playtime pauses while the server is offline.' }));
  }
  strip.replaceChildren(...parts);
}

function renderLeaderboard() {
  const launched = !!state.config.serverAddress;
  const hasPlayers = state.players.length > 0;
  $('#lb-prelaunch').hidden = launched || hasPlayers;
  $('#live-strip').hidden = !launched;
  if (launched) renderLiveStrip();
  const showBoard = launched || hasPlayers;
  for (const id of ['#stat-tabs', '#podium']) $(id).hidden = !showBoard;
  $('.table-wrap').hidden = !showBoard;

  const keys = Object.keys(STATS).filter((k) => STATS[k].always || state.players.some((p) => p[k] > 0));
  if (!keys.includes(state.stat)) state.stat = 'playtime';
  const stat = STATS[state.stat];
  $('#stat-tabs').replaceChildren(...keys.map((key) => el('button', {
    type: 'button', role: 'tab', 'aria-selected': String(key === state.stat), class: key === state.stat ? 'on' : null,
    onclick: () => { state.stat = key; renderLeaderboard(); },
  }, STATS[key].label)));
  $('#stat-head').textContent = stat.label;
  const showKD = ['kills', 'kdr', 'deaths'].includes(state.stat);
  $('#kd-head').hidden = !showKD;
  $('#kdr-note').hidden = state.stat !== 'kdr';

  const ranked = state.stat === 'kdr' ? state.players.filter((p) => (p.kills || 0) >= KDR_MIN_KILLS) : state.players;
  const sorted = [...ranked].sort((a, b) => stat.value(b) - stat.value(a) || (b.kills || 0) - (a.kills || 0) || a.player.localeCompare(b.player));
  const staff = canEditBoard() && showBoard;
  $$('.staff-col').forEach((n) => (n.hidden = !staff));
  $('#lb-form').hidden = !staff;
  const myName = state.me && state.me.name.toLowerCase();
  const playing = new Set(((state.config.status && state.config.status.playing) || []).map((n) => n.toLowerCase()));

  $('#podium').replaceChildren(...sorted.slice(0, 3).map((p, i) => el('div', { class: `place p${i + 1}` },
    el('span', { class: 'medal', text: ['1st', '2nd', '3rd'][i] }),
    avatar({ name: p.player, color: '#33415f' }, 'lg'),
    el('div', { class: 'who' },
      el('strong', { text: p.player }),
      el('div', { class: 'val' }, stat.fmt(stat.value(p)), ' ', el('span', { class: 'unit', text: stat.unit }))),
  )));

  const body = $('#board-body');
  if (!sorted.length) {
    const kdrEmpty = state.stat === 'kdr' && state.players.length;
    body.replaceChildren(el('tr', null, el('td', { colspan: '6' }, el('div', { class: 'empty' },
      el('strong', { text: kdrEmpty ? 'No KDR ranks yet' : 'No players on the board yet' }),
      kdrEmpty ? `Players need ${KDR_MIN_KILLS} kills to get a KDR rank.` : 'Join the server and you show up here within a minute.'))));
    return;
  }
  body.replaceChildren(...sorted.map((p, i) => el('tr', { class: p.player.toLowerCase() === myName ? 'me' : null },
    el('td', { class: 'rank', text: String(i + 1) }),
    el('td', null, el('div', { class: 'player' }, avatar({ name: p.player, color: '#33415f' }, 'sm'), p.player,
      playing.has(p.player.toLowerCase()) ? el('span', { class: 'live-dot', title: 'Playing now', text: 'Playing' }) : null)),
    el('td', { class: 'num', text: stat.fmt(stat.value(p)) + (state.stat === 'playtime' ? ' h' : '') }),
    showKD ? el('td', { class: 'num muted hide-sm', text: `${count(p.kills || 0)} / ${count(p.deaths || 0)}` }) : null,
    el('td', { class: 'num muted hide-sm', text: playing.has(p.player.toLowerCase()) ? 'now' : p.lastSeen ? ago(p.lastSeen) : p.updatedAt ? ago(p.updatedAt) : '' }),
    staff ? el('td', { class: 'staff-col' },
      el('button', { class: 'icon-btn', type: 'button', title: 'Edit', 'aria-label': `Edit ${p.player}`, onclick: () => fillPlayerForm(p) }, '✎'),
      el('button', { class: 'icon-btn', type: 'button', title: 'Remove', 'aria-label': `Remove ${p.player}`, onclick: () => removePlayer(p) }, icon('trash'))) : null,
  )));
}

function fillPlayerForm(p) {
  $('#lb-player').value = p.player;
  for (const k of STORED_STATS) $('#lb-' + k).value = p[k] || 0;
  $('#lb-form').scrollIntoView({ block: 'center' });
  $('#lb-playtime').focus();
}

let pendingRemove = null;
async function removePlayer(p) {
  // Two clicks to remove: the first arms it.
  if (pendingRemove !== p.id) {
    pendingRemove = p.id;
    toast(`Click remove again to take ${p.player} off the board.`);
    setTimeout(() => { if (pendingRemove === p.id) pendingRemove = null; }, 4000);
    return;
  }
  pendingRemove = null;
  try {
    await api('/api/leaderboard/' + p.id, { method: 'DELETE' });
    toast(`${p.player} removed.`);
  } catch (err) {
    toast(err.message, true);
  }
}

$('#lb-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = { player: $('#lb-player').value.trim() };
  for (const k of STORED_STATS) body[k] = $('#lb-' + k).value;
  try {
    const { player } = await api('/api/leaderboard', { method: 'POST', body });
    toast(`${player.player} saved.`);
    e.target.reset();
  } catch (err) {
    toast(err.message, true);
  }
});

// ---------- tickets ----------

async function enterTickets(arg) {
  const signedIn = !!state.me;
  $('#tickets-gate').hidden = signedIn;
  $('#tickets-app').hidden = !signedIn;
  $('#tickets-sub').textContent = isStaff()
    ? 'Every player ticket lands here. Reply, then close it when it is sorted.'
    : 'Report a bug, a player or a problem with your build. Only you and staff can read your tickets.';
  if (!signedIn) return;
  try {
    const { tickets } = await api('/api/tickets');
    state.tickets = tickets;
  } catch (err) {
    toast(err.message, true);
  }
  renderTicketList();
  if (arg === 'new') showNewTicket();
  else if (arg) openTicket(arg);
  else {
    state.ticketId = null;
    $('#tickets-app').classList.remove('detail');
    renderTicketEmpty();
  }
}

$$('#ticket-filter button').forEach((b) => b.addEventListener('click', () => {
  state.ticketFilter = b.dataset.filter;
  $$('#ticket-filter button').forEach((x) => x.classList.toggle('on', x === b));
  renderTicketList();
}));
$('#new-ticket').addEventListener('click', () => { location.hash = '#/tickets/new'; });

function renderTicketList() {
  const ul = $('#ticket-list');
  const list = state.tickets.filter((t) => state.ticketFilter === 'all' || t.status === state.ticketFilter);
  if (!list.length) {
    ul.replaceChildren(el('li', { class: 'none', text: state.ticketFilter === 'closed' ? 'No closed tickets.' : state.ticketFilter === 'open' ? 'No open tickets. Nice.' : 'No tickets yet.' }));
    return;
  }
  ul.replaceChildren(...list.map((t) => el('li', null, el('button', {
    type: 'button', class: t.id === state.ticketId ? 'on' : null,
    onclick: () => { location.hash = '#/tickets/' + t.id; },
  },
  el('div', { class: 't-top' }, el('span', { class: 't-num', text: `#${t.num} · ${t.category}` }), el('span', { class: 'pill ' + t.status, text: t.status })),
  el('div', { class: 't-subj', text: t.subject }),
  el('div', { class: 't-meta', text: (isStaff() && t.author ? t.author.name + ' · ' : '') + ago(t.updatedAt) + (t.replies ? ` · ${t.replies} ${t.replies === 1 ? 'reply' : 'replies'}` : '') }),
  ))));
}

function renderTicketEmpty() {
  $('#ticket-pane').replaceChildren(el('div', { class: 'pane-empty' }, el('div', { class: 'empty' },
    el('strong', { text: state.tickets.length ? 'Pick a ticket' : 'Need a hand?' }),
    el('span', { text: state.tickets.length ? 'Choose one from the list to read the thread.' : 'Open a ticket and staff will reply here.' }),
    el('button', { class: 'btn primary', type: 'button', style: 'margin-top:8px', onclick: () => { location.hash = '#/tickets/new'; } }, 'New ticket'))));
}

const backBtn = () => el('button', { class: 'btn ghost sm back-btn', type: 'button', onclick: () => { location.hash = '#/tickets'; } }, '← All tickets');

function showNewTicket() {
  state.ticketId = 'new';
  $('#tickets-app').classList.add('detail');
  renderTicketList();
  const form = el('form', { class: 'new-ticket', autocomplete: 'off' },
    backBtn(),
    el('h2', { text: 'New ticket' }),
    el('label', null, 'Category', el('select', { id: 'nt-category' }, state.config.ticketCategories.map((c) => el('option', { value: c, text: c })))),
    el('label', null, 'Subject', el('input', { id: 'nt-subject', maxlength: '120', required: true, placeholder: 'Someone griefed my farm at -240, 68' })),
    el('label', null, 'What happened?', el('textarea', { id: 'nt-text', maxlength: '4000', required: true, placeholder: 'Include coordinates, times and player names if you can.' })),
    el('div', { class: 'row' }, el('button', { class: 'btn primary', type: 'submit' }, 'Send ticket'), el('a', { class: 'btn ghost', href: '#/tickets' }, 'Cancel')),
  );
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      const { ticket } = await api('/api/tickets', {
        method: 'POST',
        body: { category: $('#nt-category').value, subject: $('#nt-subject').value, text: $('#nt-text').value },
      });
      toast(`Ticket #${ticket.num} sent. Staff will reply here.`);
      if (!state.tickets.some((t) => t.id === ticket.id)) state.tickets.unshift(ticket);
      state.ticketFilter = 'open';
      $$('#ticket-filter button').forEach((x) => x.classList.toggle('on', x.dataset.filter === 'open'));
      location.hash = '#/tickets/' + ticket.id;
    } catch (err) {
      toast(err.message, true);
      btn.disabled = false;
    }
  });
  $('#ticket-pane').replaceChildren(form);
  $('#nt-subject').focus();
}

async function openTicket(id, quiet) {
  state.ticketId = id;
  $('#tickets-app').classList.add('detail');
  renderTicketList();
  const draft = quiet && $('#reply-text') ? $('#reply-text').value : '';
  try {
    const { ticket } = await api('/api/tickets/' + id);
    state.ticket = ticket;
    renderTicket(ticket, draft);
  } catch (err) {
    $('#ticket-pane').replaceChildren(el('div', { class: 'pane-empty' }, el('div', { class: 'empty' }, backBtn(), el('strong', { text: err.message }))));
  }
}

function renderTicket(t, draft) {
  const mine = state.me && t.author && t.author.id === state.me.id;
  const statusBtn = el('button', {
    class: 'btn ghost sm', type: 'button',
    onclick: () => setTicketStatus(t, t.status === 'open' ? 'closed' : 'open'),
  }, t.status === 'open' ? 'Close ticket' : 'Reopen');

  const head = el('div', { class: 'ticket-head' },
    el('div', { style: 'min-width:0' },
      backBtn(),
      el('h2', { text: t.subject }),
      el('div', { class: 't-info' },
        el('span', { class: 'pill ' + t.status, text: t.status }),
        el('span', { text: `#${t.num} · ${t.category}` }),
        el('span', { text: (mine ? 'Opened by you' : `Opened by ${t.author ? t.author.name : 'a player'}`) + ' · ' + fullFmt.format(t.createdAt) }))),
    statusBtn);

  const thread = el('div', { class: 'thread' }, t.messages.map((m) => el('div', { class: 'post' + (m.author && m.author.role === 'staff' ? ' staff' : '') },
    avatar(m.author),
    el('div', { style: 'min-width:0' },
      el('div', { class: 'meta' }, nameLine(m.author), el('time', { text: fullFmt.format(m.ts) })),
      el('div', { class: 'body', text: m.text })))));

  const reply = el('form', { class: 'reply', autocomplete: 'off' },
    el('label', { for: 'reply-text', class: 'label' }, isStaff() && !mine ? 'Reply to player' : 'Add a reply'),
    el('textarea', { id: 'reply-text', maxlength: '4000', placeholder: t.status === 'closed' ? 'Replying reopens this ticket.' : 'Write a reply…' }),
    el('div', { class: 'row' },
      el('span', { class: 'sub', style: 'margin:0;font-size:12px', text: isStaff() ? 'The player sees replies right away.' : 'Staff are notified of every reply.' }),
      el('button', { class: 'btn primary', type: 'submit' }, 'Send reply')));
  reply.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = $('#reply-text').value.trim();
    if (!text) return toast('Write a reply first.', true);
    const btn = reply.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      const { ticket } = await api(`/api/tickets/${t.id}/reply`, { method: 'POST', body: { text } });
      state.ticket = ticket;
      renderTicket(ticket, '');
    } catch (err) {
      toast(err.message, true);
      btn.disabled = false;
    }
  });

  $('#ticket-pane').replaceChildren(head, thread, reply);
  if (draft) $('#reply-text').value = draft;
  thread.scrollTop = thread.scrollHeight;
}

async function setTicketStatus(t, status) {
  try {
    const { ticket } = await api(`/api/tickets/${t.id}/status`, { method: 'POST', body: { status } });
    renderTicket(ticket, $('#reply-text') ? $('#reply-text').value : '');
    toast(status === 'closed' ? `Ticket #${t.num} closed.` : `Ticket #${t.num} reopened.`);
  } catch (err) {
    toast(err.message, true);
  }
}

// ---------- admin panel ----------

async function enterAdmin() {
  let info = { admin: false, enabled: true };
  try { info = await api('/api/admin/me'); } catch { /* shown as locked below */ }
  state.admin = info.admin;
  $('#admin-login').hidden = info.admin;
  $('#admin-app').hidden = !info.admin;
  $('#admin-login-note').textContent = info.enabled
    ? 'Enter the admin password to edit the site.'
    : 'The admin panel is locked. Add an ADMIN_PASSWORD setting to the site in Render, then redeploy.';
  $('#admin-login').querySelector('[type=submit]').disabled = !info.enabled;
  if (!info.admin) {
    $('#admin-error').textContent = '';
    if (info.enabled) $('#admin-pass').focus();
    return;
  }
  try {
    renderAdmin(await api('/api/admin/overview'), true);
  } catch (err) {
    toast(err.message, true);
  }
}

// Runs an admin request and redraws the panel with the result.
async function adminDo(url, method, body, okText) {
  try {
    const data = await api(url, { method, body });
    renderAdmin(data, false);
    if (okText) toast(okText);
    return true;
  } catch (err) {
    toast(err.message, true);
    if (/admin panel first/.test(err.message)) enterAdmin();
    return false;
  }
}

function renderAdmin(data, fillForm) {
  state.adminData = data;
  const c = data.counts;
  $('#admin-counts').replaceChildren(
    el('span', null, el('strong', { text: String(c.accounts) }), ' accounts'),
    el('span', null, el('strong', { text: String(c.openTickets) }), ' open tickets'),
    el('span', null, el('strong', { text: String(c.players) }), ' players on the board'),
  );

  if (fillForm) {
    $('#set-address').value = data.settings.serverAddress || '';
    $('#set-eagler').value = data.settings.eaglerAddress || '';
    $('#set-version').value = data.settings.serverVersion || '';
  }

  const st = data.status;
  const box = $('#admin-status');
  if (!data.settings.serverAddress) {
    box.className = 'server-check';
    box.replaceChildren(el('div', null, el('strong', { text: 'No server IP yet.' }), ' The site shows "Launching soon" and the leaderboard waits.'));
  } else if (st && st.online) {
    box.className = 'server-check ok';
    box.replaceChildren(...[
      el('div', null, el('strong', { text: `Online · ${st.players}/${st.max} playing` }), st.version ? ` · ${st.version}` : ''),
      st.motd && el('div', { class: 'motd', text: st.motd }),
      st.namesHidden && el('div', { text: 'The server hides player names, so playtime is not counted. On Velocity, set ping-passthrough = "all" in velocity.toml. On Paper, set hide-online-players=false in server.properties.' }),
      el('div', { class: 'checked', text: 'Checked ' + ago(st.checkedAt) + '. The site checks every minute.' }),
    ].filter(Boolean));
  } else {
    box.className = 'server-check bad';
    box.replaceChildren(
      el('div', null, el('strong', { text: 'Cannot reach the server.' }), ' ' + ((st && st.error) || 'Not checked yet') + '.'),
      el('div', { text: 'If the server is not running yet, that is fine. It shows as online once it starts.' }),
    );
  }

  const list = $('#announce-list');
  list.replaceChildren(...(data.announcements.length ? data.announcements.map((m) => el('li', null,
    el('div', { style: 'min-width:0' },
      el('div', { class: 'meta' }, el('strong', { text: m.author ? m.author.name : 'Unknown' }), el('time', { text: fullFmt.format(m.ts) })),
      el('p', { text: m.text })),
    el('button', {
      class: 'icon-btn', type: 'button', 'aria-label': 'Delete announcement', title: 'Delete',
      onclick: () => adminDo(`/api/admin/messages/announcements/${m.id}`, 'DELETE', null, 'Announcement deleted.'),
    }, icon('trash')),
  )) : [el('li', { class: 'none', text: 'No announcements yet.' })]));

  $('#staff-list').replaceChildren(...(data.staff.length ? data.staff.map((s) => el('li', null,
    avatar({ name: s.name, color: '#33415f' }, 'sm'),
    el('span', { class: 'staff-name' }, s.name, el('small', { text: s.hasAccount ? 'Has a site account' : 'No site account yet' })),
    s.fromEnv
      ? el('span', { class: 'tag', text: 'Render' })
      : el('button', {
        class: 'icon-btn', type: 'button', 'aria-label': `Remove ${s.name} from staff`, title: 'Remove from staff',
        onclick: () => adminDo('/api/admin/staff/' + encodeURIComponent(s.key), 'DELETE', null, `${s.name} is no longer staff.`),
      }, icon('trash')),
  )) : [el('li', { class: 'none', text: 'No staff yet. Add your own Minecraft name so you can post from the chat.' })]));
}

$('#admin-login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = e.target.querySelector('[type=submit]');
  btn.disabled = true;
  try {
    await api('/api/admin/login', { method: 'POST', body: { password: $('#admin-pass').value } });
    $('#admin-pass').value = '';
    reconnectSocket();
    await enterAdmin();
  } catch (err) {
    $('#admin-error').textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});
$('#admin-logout').addEventListener('click', async () => {
  await api('/api/admin/logout', { method: 'POST' }).catch(() => {});
  state.admin = false;
  reconnectSocket();
  enterAdmin();
  toast('Admin panel locked.');
});
$('#admin-server').addEventListener('submit', (e) => {
  e.preventDefault();
  adminDo('/api/admin/settings', 'PUT', {
    serverAddress: $('#set-address').value,
    eaglerAddress: $('#set-eagler').value,
    serverVersion: $('#set-version').value,
  }, 'Server info saved.');
});
$('#admin-refresh').addEventListener('click', () => adminDo('/api/admin/refresh', 'POST', {}, 'Server checked.'));
$('#admin-announce').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (await adminDo('/api/admin/announce', 'POST', { text: $('#announce-text').value }, 'Announcement posted.')) {
    $('#announce-text').value = '';
  }
});
$('#admin-staff').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('#staff-name').value.trim();
  if (await adminDo('/api/admin/staff', 'POST', { name }, `${name} is now staff.`)) $('#staff-name').value = '';
});
let resetArmed = false;
$('#lb-reset').addEventListener('click', async () => {
  const btn = $('#lb-reset');
  if (!resetArmed) {
    resetArmed = true;
    btn.textContent = 'Click again to wipe every stat';
    setTimeout(() => { resetArmed = false; btn.textContent = 'Reset leaderboard'; }, 4000);
    return;
  }
  resetArmed = false;
  btn.textContent = 'Reset leaderboard';
  adminDo('/api/admin/leaderboard/reset', 'POST', {}, 'Leaderboard cleared.');
});

// ---------- boot ----------

(async function boot() {
  try {
    const [config, me] = await Promise.all([api('/api/config'), api('/api/me')]);
    state.config = config;
    state.me = me.user;
    state.admin = me.admin;
  } catch (err) {
    toast('Could not reach the server. Refresh to try again.', true);
  }
  renderConfig();
  renderAccount();
  route();
})();
