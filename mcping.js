'use strict';
// Minecraft Java "Server List Ping": the same request the multiplayer menu sends.
// Returns the server's status JSON (version, players.online/max/sample, description).
const net = require('net');
const dns = require('dns').promises;

function varint(n) {
  const out = [];
  n >>>= 0;
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n) b |= 0x80;
    out.push(b);
  } while (n);
  return Buffer.from(out);
}

function readVarint(buf, off) {
  let n = 0, shift = 0, b;
  do {
    if (off >= buf.length) return null;
    b = buf[off++];
    n |= (b & 0x7f) << shift;
    shift += 7;
    if (shift > 35) throw new Error('Bad response from server');
  } while (b & 0x80);
  return [n, off];
}

// "host", "host:port" or an SRV record (_minecraft._tcp.host) like the game uses.
async function resolveAddress(address) {
  const m = String(address).trim().match(/^([^:]+)(?::(\d{1,5}))?$/);
  if (!m) throw new Error('Address looks wrong');
  if (m[2]) return { host: m[1], port: Number(m[2]) };
  try {
    const [srv] = await dns.resolveSrv('_minecraft._tcp.' + m[1]);
    if (srv) return { host: srv.name, port: srv.port };
  } catch {
    // No SRV record: use the default port.
  }
  return { host: m[1], port: 25565 };
}

function statusRequest(host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host, port });
    let buf = Buffer.alloc(0);
    const done = (err, value) => {
      clearTimeout(timer);
      sock.destroy();
      if (err) reject(err);
      else resolve(value);
    };
    const timer = setTimeout(() => done(new Error('No answer from the server (timed out)')), timeoutMs);

    sock.on('connect', () => {
      const hostBuf = Buffer.from(host, 'utf8');
      const portBuf = Buffer.alloc(2);
      portBuf.writeUInt16BE(port);
      // Handshake: packet 0x00, protocol version, address, port, next state 1 (status)
      const hs = Buffer.concat([varint(0), varint(767), varint(hostBuf.length), hostBuf, portBuf, varint(1)]);
      sock.write(Buffer.concat([varint(hs.length), hs, Buffer.from([1, 0])]));
    });
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length > 1 << 20) return done(new Error('Server answer was too large'));
      try {
        const len = readVarint(buf, 0);
        if (!len || buf.length < len[1] + len[0]) return;
        const id = readVarint(buf, len[1]);
        const strLen = readVarint(buf, id[1]);
        const json = buf.subarray(strLen[1], strLen[1] + strLen[0]).toString('utf8');
        done(null, JSON.parse(json));
      } catch (err) {
        done(err);
      }
    });
    sock.on('error', (err) => {
      const friendly = { ENOTFOUND: 'That address does not exist', ECONNREFUSED: 'The server refused the connection', EHOSTUNREACH: 'The server cannot be reached' }[err.code];
      done(new Error(friendly || err.message));
    });
  });
}

// Flatten a chat component (or plain string) MOTD to text without § colour codes.
function motdText(desc) {
  const walk = (d) => (typeof d === 'string' ? d : !d ? '' : (d.text || '') + (Array.isArray(d.extra) ? d.extra.map(walk).join('') : ''));
  return walk(desc).replace(/§./g, '').trim();
}

async function ping(address, timeoutMs = 6000) {
  const { host, port } = await resolveAddress(address);
  const res = await statusRequest(host, port, timeoutMs);
  return {
    version: (res.version && res.version.name) || '',
    online: (res.players && res.players.online) || 0,
    max: (res.players && res.players.max) || 0,
    sample: ((res.players && res.players.sample) || []).map((p) => p.name),
    motd: motdText(res.description),
  };
}

module.exports = { ping };
