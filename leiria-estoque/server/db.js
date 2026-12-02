// Camada de banco de dados.
// - Produção: MySQL (defina DB_HOST, DB_USER, DB_PASSWORD, DB_NAME). O banco fica fora
//   do código, então nada se perde quando o app é reimplantado.
// - Desenvolvimento: se DB_NAME não estiver definido, usa SQLite em data/leiria.db.
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');

const useMysql = !!process.env.DB_NAME;
let driver;

if (useMysql) {
  const mysql = require('mysql2/promise');
  const pool = mysql.createPool({
    host: process.env.DB_HOST || 'localhost',
    port: process.env.DB_PORT ? Number(process.env.DB_PORT) : 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    charset: 'utf8mb4',
    dateStrings: true,
    decimalNumbers: true,
    waitForConnections: true,
    connectionLimit: 10,
  });
  driver = {
    kind: 'mysql',
    async all(sql, params = []) { const [rows] = await pool.query(sql, params); return rows; },
    async run(sql, params = []) {
      const [r] = await pool.query(sql, params);
      return { lastInsertRowid: r.insertId, changes: r.affectedRows };
    },
    async exec(sql) { await pool.query(sql); },
    async transaction(fn) {
      const conn = await pool.getConnection();
      const tx = {
        async all(sql, params = []) { const [rows] = await conn.query(sql, params); return rows; },
        async get(sql, params = []) { return (await tx.all(sql, params))[0]; },
        async run(sql, params = []) {
          const [r] = await conn.query(sql, params);
          return { lastInsertRowid: r.insertId, changes: r.affectedRows };
        },
      };
      try {
        await conn.beginTransaction();
        const out = await fn(tx);
        await conn.commit();
        return out;
      } catch (e) {
        await conn.rollback();
        throw e;
      } finally {
        conn.release();
      }
    },
  };
} else {
  const { DatabaseSync } = require('node:sqlite');
  const file = process.env.SQLITE_FILE || path.join(__dirname, '..', 'data', 'leiria.db');
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const sdb = new DatabaseSync(file);
  sdb.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  const conv = (p) => p.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));
  const s = {
    async all(sql, params = []) { return sdb.prepare(sql).all(...conv(params)).map((r) => ({ ...r })); },
    async get(sql, params = []) { const r = sdb.prepare(sql).get(...conv(params)); return r ? { ...r } : undefined; },
    async run(sql, params = []) {
      const r = sdb.prepare(sql).run(...conv(params));
      return { lastInsertRowid: Number(r.lastInsertRowid), changes: r.changes };
    },
  };
  // SQLite é síncrono e de processo único: uma fila garante que transações não se misturem.
  let queue = Promise.resolve();
  driver = {
    kind: 'sqlite',
    all: s.all,
    run: s.run,
    async exec(sql) { sdb.exec(sql); },
    transaction(fn) {
      const job = queue.then(async () => {
        sdb.exec('BEGIN IMMEDIATE');
        try {
          const out = await fn({ ...s });
          sdb.exec('COMMIT');
          return out;
        } catch (e) {
          sdb.exec('ROLLBACK');
          throw e;
        }
      });
      queue = job.catch(() => {});
      return job;
    },
  };
}

const all = (sql, params) => driver.all(sql, params);
const get = async (sql, params) => (await driver.all(sql, params))[0];
const run = (sql, params) => driver.run(sql, params);
const transaction = (fn) => driver.transaction(fn);

function schema() {
  const my = driver.kind === 'mysql';
  const id = my ? 'INT AUTO_INCREMENT PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT';
  const str = (n) => (my ? `VARCHAR(${n})` : 'TEXT');
  const num = my ? 'DECIMAL(16,3)' : 'REAL';
  const money = my ? 'DECIMAL(16,2)' : 'REAL';
  const intT = my ? 'INT' : 'INTEGER';
  const tail = my ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4' : '';
  return [
    `CREATE TABLE IF NOT EXISTS users (
      id ${id},
      username ${str(60)} NOT NULL UNIQUE,
      name ${str(120)} NOT NULL,
      password_hash ${str(100)} NOT NULL,
      role ${str(20)} NOT NULL DEFAULT 'operador',
      active ${intT} NOT NULL DEFAULT 1,
      must_change_password ${intT} NOT NULL DEFAULT 0,
      created_at ${str(30)} NOT NULL
    )${tail}`,
    `CREATE TABLE IF NOT EXISTS sessions (
      token_hash ${str(64)} NOT NULL PRIMARY KEY,
      user_id ${intT} NOT NULL,
      expires_at ${str(30)} NOT NULL
    )${tail}`,
    `CREATE TABLE IF NOT EXISTS products (
      id ${id},
      name ${str(150)} NOT NULL,
      category ${str(40)} NOT NULL,
      subtype ${str(60)},
      unit ${str(20)} NOT NULL,
      active_ingredient ${str(200)},
      manufacturer ${str(150)},
      min_stock ${num} NOT NULL DEFAULT 0,
      notes TEXT,
      active ${intT} NOT NULL DEFAULT 1,
      created_at ${str(30)} NOT NULL
    )${tail}`,
    `CREATE TABLE IF NOT EXISTS movements (
      id ${id},
      product_id ${intT} NOT NULL,
      type ${str(10)} NOT NULL,
      quantity ${num} NOT NULL,
      unit_price ${money},
      date ${str(10)} NOT NULL,
      counterpart ${str(150)},
      field ${str(100)},
      lot ${str(80)},
      invoice ${str(80)},
      notes TEXT,
      user_id ${intT} NOT NULL,
      canceled ${intT} NOT NULL DEFAULT 0,
      canceled_by ${intT},
      canceled_at ${str(30)},
      cancel_reason TEXT,
      created_at ${str(30)} NOT NULL
    )${tail}`,
  ];
}

async function init() {
  for (const sql of schema()) await driver.exec(sql);
  try {
    await driver.exec('CREATE INDEX idx_mov_product ON movements (product_id)');
  } catch { /* já existe */ }
  try {
    await driver.exec('CREATE INDEX idx_mov_date ON movements (date)');
  } catch { /* já existe */ }

  const now = new Date().toISOString();
  const admin = await get('SELECT id FROM users LIMIT 1');
  if (!admin) {
    const pwd = process.env.ADMIN_PASSWORD || 'Leiria@2026';
    await run(
      'INSERT INTO users (username, name, password_hash, role, active, must_change_password, created_at) VALUES (?, ?, ?, ?, 1, 1, ?)',
      ['admin', 'Administrador', bcrypt.hashSync(pwd, 10), 'admin', now]
    );
  }
  const anyProduct = await get('SELECT id FROM products LIMIT 1');
  if (!anyProduct) {
    const seed = [
      ['Soja', 'Grão', 'Soja em grão', 'sc', 0],
      ['Milho', 'Grão', 'Milho em grão', 'sc', 0],
    ];
    for (const [name, cat, sub, unit, min] of seed) {
      await run(
        'INSERT INTO products (name, category, subtype, unit, min_stock, active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)',
        [name, cat, sub, unit, min, now]
      );
    }
  }
}

module.exports = { init, all, get, run, transaction, kind: () => driver.kind };
