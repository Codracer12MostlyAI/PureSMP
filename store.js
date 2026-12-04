'use strict';
// All site state lives in one JSON object. With DATABASE_URL it is kept in a
// single Postgres row (Render Postgres); otherwise in data/state.json.
const fs = require('fs');
const path = require('path');

const empty = () => ({ users: {}, messages: {}, leaderboard: {}, tickets: {}, ticketSeq: 0, settings: {} });

let data = empty();
let backend = null;
let timer = null;
let writing = Promise.resolve();

async function init() {
  const url = process.env.DATABASE_URL;
  if (url) {
    const { Pool } = require('pg');
    // Render's internal URLs have no SSL; external ones (*.render.com) need it.
    const ssl = /render\.com/.test(url) ? { rejectUnauthorized: false } : false;
    const pool = new Pool({ connectionString: url, ssl });
    await pool.query('create table if not exists smp_state (id int primary key, data jsonb not null)');
    const res = await pool.query('select data from smp_state where id = 1');
    data = Object.assign(empty(), res.rows[0] && res.rows[0].data);
    backend = {
      name: 'postgres',
      write: (json) => pool.query(
        'insert into smp_state (id, data) values (1, $1) on conflict (id) do update set data = excluded.data',
        [json]
      ),
    };
  } else {
    const dir = process.env.DATA_DIR || path.join(__dirname, 'data');
    const file = path.join(dir, 'state.json');
    fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(file)) data = Object.assign(empty(), JSON.parse(fs.readFileSync(file, 'utf8')));
    backend = {
      name: file,
      write: async (json) => {
        await fs.promises.writeFile(file + '.tmp', json);
        await fs.promises.rename(file + '.tmp', file);
      },
    };
  }
  return backend.name;
}

// Coalesce bursts of changes into one write every half second.
function save() {
  clearTimeout(timer);
  timer = setTimeout(flush, 500);
}

function flush() {
  clearTimeout(timer);
  const json = JSON.stringify(data);
  writing = writing
    .then(() => backend.write(json))
    .catch((err) => console.error('Saving state failed:', err.message));
  return writing;
}

module.exports = {
  init,
  save,
  flush,
  get data() {
    return data;
  },
};
