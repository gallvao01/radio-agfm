// Camada de banco de dados.
// - Produção: MySQL (defina DB_HOST, DB_USER, DB_PASSWORD, DB_NAME). O banco fica fora
//   do código, então nada se perde quando o app é reimplantado.
// - Desenvolvimento: se DB_NAME não estiver definido, usa SQLite em data/leiria.db.
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const { DEFAULT_ROLES } = require('./permissions');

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
    async close() { await pool.end(); },
    // Em caso de impasse entre transações (deadlock) o MySQL desfaz uma delas; tentamos de novo.
    async transaction(fn) {
      for (let attempt = 1; ; attempt++) {
        try {
          return await this.transactionOnce(fn);
        } catch (e) {
          if (attempt >= 3 || !['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'].includes(e.code)) throw e;
          await new Promise((r) => setTimeout(r, 20 * attempt + Math.random() * 30));
        }
      }
    },
    async transactionOnce(fn) {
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
  // SQLite usa uma conexão só. Tudo passa por uma fila: assim uma transação nunca
  // "engole" comandos de outra requisição que chegaram durante um await.
  let queue = Promise.resolve();
  const enqueue = (fn) => {
    const job = queue.then(fn);
    queue = job.catch(() => {});
    return job;
  };
  driver = {
    kind: 'sqlite',
    all: (sql, params) => enqueue(() => s.all(sql, params)),
    run: (sql, params) => enqueue(() => s.run(sql, params)),
    exec: (sql) => enqueue(() => { sdb.exec(sql); }),
    transaction(fn) {
      return enqueue(async () => {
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
      role_id ${intT},
      active ${intT} NOT NULL DEFAULT 1,
      must_change_password ${intT} NOT NULL DEFAULT 0,
      created_at ${str(30)} NOT NULL
    )${tail}`,
    `CREATE TABLE IF NOT EXISTS roles (
      id ${id},
      name ${str(60)} NOT NULL UNIQUE,
      description ${str(300)},
      permissions TEXT NOT NULL,
      categories TEXT,
      is_system ${intT} NOT NULL DEFAULT 0,
      created_at ${str(30)} NOT NULL
    )${tail}`,
    `CREATE TABLE IF NOT EXISTS audit_log (
      id ${id},
      user_id ${intT},
      user_name ${str(120)},
      action ${str(60)} NOT NULL,
      details TEXT,
      ip ${str(60)},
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
      barcode ${str(64)},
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

async function addColumn(table, def) {
  try {
    await driver.exec(`ALTER TABLE ${table} ADD COLUMN ${def}`);
  } catch { /* coluna já existe */ }
}

async function init() {
  for (const sql of schema()) await driver.exec(sql);
  await addColumn('users', `role_id ${driver.kind === 'mysql' ? 'INT' : 'INTEGER'}`);
  await addColumn('users', `is_master ${driver.kind === 'mysql' ? 'INT' : 'INTEGER'} NOT NULL DEFAULT 0`);
  await addColumn('products', `barcode ${driver.kind === 'mysql' ? 'VARCHAR(64)' : 'TEXT'}`);
  // Identificador do envio gerado no aparelho: evita lançamento em dobro quando a internet cai e a pessoa reenvia.
  await addColumn('movements', `client_ref ${driver.kind === 'mysql' ? 'VARCHAR(64)' : 'TEXT'}`);
  // Rastreio: produto afetado e aparelho usado em cada atividade.
  await addColumn('audit_log', `product_id ${driver.kind === 'mysql' ? 'INT' : 'INTEGER'}`);
  await addColumn('audit_log', `device ${driver.kind === 'mysql' ? 'VARCHAR(40)' : 'TEXT'}`);
  for (const idx of [
    'CREATE INDEX idx_mov_product ON movements (product_id)',
    'CREATE INDEX idx_mov_date ON movements (date)',
    'CREATE INDEX idx_audit_date ON audit_log (created_at)',
    'CREATE INDEX idx_audit_product ON audit_log (product_id)',
    'CREATE INDEX idx_products_barcode ON products (barcode)',
    'CREATE UNIQUE INDEX idx_mov_client_ref ON movements (user_id, client_ref)',
  ]) {
    try { await driver.exec(idx); } catch { /* já existe */ }
  }

  const now = new Date().toISOString();
  // Cargos padrão: criados só quando ainda não há nenhum cargo. Depois o administrador pode
  // renomear ou excluir os que não usa, e eles não voltam ao reiniciar.
  const anyRole = await get('SELECT id FROM roles LIMIT 1');
  if (!anyRole) {
    for (const r of DEFAULT_ROLES) {
      await run('INSERT INTO roles (name, description, permissions, categories, is_system, created_at) VALUES (?, ?, ?, NULL, ?, ?)',
        [r.name, r.description, JSON.stringify(r.permissions), r.system, now]);
    }
  }
  // O cargo fixo (Administrador) sempre existe e sempre tem todas as permissões, inclusive as de versões novas.
  const adminDef = DEFAULT_ROLES.find((r) => r.system);
  let adminRole = await get('SELECT id FROM roles WHERE is_system = 1 ORDER BY id LIMIT 1');
  if (!adminRole) {
    const taken = await get('SELECT id FROM roles WHERE name = ?', [adminDef.name]);
    const ins = await run('INSERT INTO roles (name, description, permissions, categories, is_system, created_at) VALUES (?, ?, ?, NULL, 1, ?)',
      [taken ? `${adminDef.name} (sistema)` : adminDef.name, adminDef.description, JSON.stringify(adminDef.permissions), now]);
    adminRole = { id: ins.lastInsertRowid };
  }
  await run('UPDATE roles SET permissions = ?, categories = NULL WHERE id = ?', [JSON.stringify(adminDef.permissions), adminRole.id]);

  // Migração da versão anterior (coluna role = 'admin' | 'operador'; ainda sem cargo).
  const pending = await get('SELECT id FROM users WHERE role_id IS NULL LIMIT 1');
  if (pending) {
    const operRole = (await get("SELECT id FROM roles WHERE name = 'Operador'"))
      || (await get('SELECT id FROM roles WHERE is_system = 0 ORDER BY id LIMIT 1'))
      || adminRole;
    await run("UPDATE users SET role_id = ? WHERE role_id IS NULL AND role = 'admin'", [adminRole.id]);
    await run('UPDATE users SET role_id = ? WHERE role_id IS NULL', [operRole.id]);
  }

  // Usuário "admin" provisório: só é criado se ADMIN_PASSWORD for definida (o acesso padrão agora é o
  // Admin master, abaixo). Uma senha padrão publicada no código seria uma porta aberta.
  const anyUser = await get('SELECT id FROM users LIMIT 1');
  if (!anyUser && process.env.ADMIN_PASSWORD) {
    const pwd = process.env.ADMIN_PASSWORD;
    await run(
      'INSERT INTO users (username, name, password_hash, role, role_id, active, must_change_password, created_at) VALUES (?, ?, ?, ?, ?, 1, 1, ?)',
      ['admin', 'Administrador', bcrypt.hashSync(pwd, 10), 'admin', adminRole.id, now]
    );
  }
  // Admin master (login "Leiria"): conta do dono, com acesso total, que não pode ser bloqueada nem
  // rebaixada. Só é criada se não existir; depois disso a senha é a que o próprio dono definir.
  // A senha inicial vem de MASTER_PASSWORD ou, sem ela, da senha combinada com o dono (aqui só o
  // hash bcrypt: o texto da senha não fica no código).
  const master = await get('SELECT id FROM users WHERE is_master = 1 LIMIT 1');
  if (!master) {
    const existing = await get("SELECT id FROM users WHERE username = 'leiria'");
    if (existing) {
      await run('UPDATE users SET is_master = 1, role_id = ?, active = 1 WHERE id = ?', [adminRole.id, existing.id]);
    } else {
      const hash = process.env.MASTER_PASSWORD
        ? bcrypt.hashSync(process.env.MASTER_PASSWORD, 12)
        : '$2a$12$PVdh1fPU/oUrAJ3fMAJxOea5eaRb2w8gGHgdkasrX9rJfkryvcGra';
      await run(
        'INSERT INTO users (username, name, password_hash, role, role_id, active, must_change_password, created_at, is_master) VALUES (?, ?, ?, ?, ?, 1, 0, ?, 1)',
        ['leiria', 'Admin Master', hash, 'admin', adminRole.id, now]
      );
    }
  }

  // Instalações antigas: "admin" que nunca trocou a senha padrão pública fica bloqueado.
  const oldAdmin = await get("SELECT id, password_hash FROM users WHERE username = 'admin' AND active = 1 AND must_change_password = 1 AND is_master = 0");
  if (oldAdmin && !process.env.ADMIN_PASSWORD && bcrypt.compareSync('Leiria@2026', oldAdmin.password_hash)) {
    await run('UPDATE users SET active = 0 WHERE id = ?', [oldAdmin.id]);
    await run('DELETE FROM sessions WHERE user_id = ?', [oldAdmin.id]);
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

module.exports = { init, all, get, run, transaction, kind: () => driver.kind, close: async () => { if (driver.close) await driver.close(); } };
