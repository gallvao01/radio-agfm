const path = require('path');
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const db = require('./db');

const CATEGORIES = ['Defensivo', 'Grão', 'Fertilizante', 'Semente', 'Combustível', 'Outros'];
const UNITS = ['L', 'mL', 'kg', 'g', 'sc', 't', 'un'];
const SESSION_DAYS = 30;
const COOKIE = 'leiria_sess';

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      imgSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
    },
  },
}));
app.use(express.json({ limit: '200kb' }));
app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html' }));

// ---------- utilidades ----------
const nowIso = () => new Date().toISOString();
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const round3 = (n) => Math.round(Number(n || 0) * 1000) / 1000;
const str = (v, max = 200) => (v == null ? '' : String(v).trim().slice(0, max));
const optStr = (v, max) => { const s = str(v, max); return s || null; };
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function parseNumber(v) {
  if (typeof v === 'number') return v;
  if (typeof v !== 'string') return NaN;
  const s = v.trim().replace(/\s/g, '');
  // aceita "1.234,5" (pt-BR) e "1234.5"
  const normalized = s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s;
  return normalized === '' ? NaN : Number(normalized);
}

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

function setSessionCookie(req, res, token, maxAgeSec) {
  const parts = [`${COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
  if (req.secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

// Proteção CSRF: toda requisição que altera dados precisa vir como JSON do próprio app.
app.use('/api', (req, res, next) => {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !req.is('application/json')) {
    return res.status(415).json({ error: 'Envie os dados como JSON.' });
  }
  next();
});

app.use('/api', rateLimit({ windowMs: 60 * 1000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false }));
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  message: { error: 'Muitas tentativas de login. Aguarde 15 minutos.' },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
});

// ---------- autenticação ----------
async function loadUser(req) {
  const token = parseCookies(req)[COOKIE];
  if (!token) return null;
  const s = await db.get('SELECT user_id, expires_at FROM sessions WHERE token_hash = ?', [sha(token)]);
  if (!s || s.expires_at < nowIso()) return null;
  const u = await db.get(
    'SELECT id, username, name, role, active, must_change_password FROM users WHERE id = ?',
    [s.user_id]
  );
  return u && u.active ? u : null;
}

const requireAuth = wrap(async (req, res, next) => {
  const user = await loadUser(req);
  if (!user) return res.status(401).json({ error: 'Faça login para continuar.' });
  req.user = user;
  // Usuário com senha provisória só pode trocar a senha.
  if (user.must_change_password && !['/me', '/me/password', '/logout'].includes(req.path)) {
    return res.status(403).json({ error: 'Troque sua senha provisória para continuar.', mustChangePassword: true });
  }
  next();
});
const requireAdmin = (req, res, next) =>
  req.user.role === 'admin' ? next() : res.status(403).json({ error: 'Apenas administradores.' });

app.post('/api/login', loginLimiter, wrap(async (req, res) => {
  const username = str(req.body.username, 60).toLowerCase();
  const password = String(req.body.password || '');
  const u = await db.get('SELECT * FROM users WHERE username = ?', [username]);
  if (!u || !u.active || !bcrypt.compareSync(password, u.password_hash)) {
    throw new HttpError(401, 'Usuário ou senha incorretos.');
  }
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  await db.run('DELETE FROM sessions WHERE expires_at < ?', [nowIso()]);
  await db.run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', [sha(token), u.id, expires]);
  setSessionCookie(req, res, token, SESSION_DAYS * 86400);
  res.json({ ok: true });
}));

app.use('/api', (req, res, next) => (req.path === '/login' ? next() : requireAuth(req, res, next)));

app.post('/api/logout', wrap(async (req, res) => {
  const token = parseCookies(req)[COOKIE];
  if (token) await db.run('DELETE FROM sessions WHERE token_hash = ?', [sha(token)]);
  setSessionCookie(req, res, '', 0);
  res.json({ ok: true });
}));

app.get('/api/me', (req, res) => {
  const { id, username, name, role, must_change_password } = req.user;
  res.json({ id, username, name, role, mustChangePassword: !!must_change_password, categories: CATEGORIES, units: UNITS });
});

app.post('/api/me/password', wrap(async (req, res) => {
  const current = String(req.body.current || '');
  const next = String(req.body.next || '');
  if (next.length < 8) throw new HttpError(400, 'A nova senha precisa ter pelo menos 8 caracteres.');
  const u = await db.get('SELECT password_hash FROM users WHERE id = ?', [req.user.id]);
  if (!bcrypt.compareSync(current, u.password_hash)) throw new HttpError(400, 'Senha atual incorreta.');
  if (bcrypt.compareSync(next, u.password_hash)) throw new HttpError(400, 'A nova senha precisa ser diferente da atual.');
  await db.run('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?', [bcrypt.hashSync(next, 10), req.user.id]);
  // Encerra as outras sessões deste usuário.
  const token = parseCookies(req)[COOKIE];
  await db.run('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', [req.user.id, sha(token || '')]);
  res.json({ ok: true });
}));

// ---------- produtos ----------
async function stockMap() {
  const rows = await db.all(
    `SELECT product_id,
            SUM(CASE WHEN type = 'entrada' THEN quantity ELSE 0 END) AS entradas,
            SUM(CASE WHEN type = 'saida' THEN quantity ELSE 0 END) AS saidas,
            MAX(date) AS last_date
       FROM movements WHERE canceled = 0 GROUP BY product_id`
  );
  const m = new Map();
  rows.forEach((r) => m.set(Number(r.product_id), {
    entradas: round3(r.entradas), saidas: round3(r.saidas), stock: round3(Number(r.entradas) - Number(r.saidas)), lastDate: r.last_date,
  }));
  return m;
}

async function productsWithStock({ includeInactive = false } = {}) {
  const products = await db.all(
    `SELECT * FROM products ${includeInactive ? '' : 'WHERE active = 1'} ORDER BY category, name`
  );
  const sm = await stockMap();
  return products.map((p) => {
    const s = sm.get(Number(p.id)) || { entradas: 0, saidas: 0, stock: 0, lastDate: null };
    const min = Number(p.min_stock || 0);
    return { ...p, min_stock: min, active: !!p.active, ...s, low: min > 0 && s.stock <= min };
  });
}

function validateProduct(body) {
  const p = {
    name: str(body.name, 150),
    category: str(body.category, 40),
    subtype: optStr(body.subtype, 60),
    unit: str(body.unit, 20),
    active_ingredient: optStr(body.active_ingredient, 200),
    manufacturer: optStr(body.manufacturer, 150),
    min_stock: body.min_stock === '' || body.min_stock == null ? 0 : parseNumber(body.min_stock),
    notes: optStr(body.notes, 2000),
  };
  if (!p.name) throw new HttpError(400, 'Informe o nome do produto.');
  if (!CATEGORIES.includes(p.category)) throw new HttpError(400, 'Categoria inválida.');
  if (!UNITS.includes(p.unit)) throw new HttpError(400, 'Unidade inválida.');
  if (!Number.isFinite(p.min_stock) || p.min_stock < 0) throw new HttpError(400, 'Estoque mínimo inválido.');
  return p;
}

app.get('/api/products', wrap(async (req, res) => {
  res.json(await productsWithStock({ includeInactive: req.query.all === '1' }));
}));

app.post('/api/products', wrap(async (req, res) => {
  const p = validateProduct(req.body);
  const dup = await db.get('SELECT id FROM products WHERE LOWER(name) = LOWER(?) AND active = 1', [p.name]);
  if (dup) throw new HttpError(409, 'Já existe um produto ativo com esse nome.');
  const r = await db.run(
    `INSERT INTO products (name, category, subtype, unit, active_ingredient, manufacturer, min_stock, notes, active, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    [p.name, p.category, p.subtype, p.unit, p.active_ingredient, p.manufacturer, p.min_stock, p.notes, nowIso()]
  );
  res.status(201).json({ id: r.lastInsertRowid });
}));

app.put('/api/products/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const existing = await db.get('SELECT * FROM products WHERE id = ?', [id]);
  if (!existing) throw new HttpError(404, 'Produto não encontrado.');
  const p = validateProduct(req.body);
  if (p.unit !== existing.unit) {
    const used = await db.get('SELECT id FROM movements WHERE product_id = ? LIMIT 1', [id]);
    if (used) throw new HttpError(400, 'Não é possível mudar a unidade de um produto que já tem movimentações.');
  }
  const active = req.body.active === undefined ? existing.active : (req.body.active ? 1 : 0);
  await db.run(
    `UPDATE products SET name = ?, category = ?, subtype = ?, unit = ?, active_ingredient = ?, manufacturer = ?,
            min_stock = ?, notes = ?, active = ? WHERE id = ?`,
    [p.name, p.category, p.subtype, p.unit, p.active_ingredient, p.manufacturer, p.min_stock, p.notes, active, id]
  );
  res.json({ ok: true });
}));

// ---------- movimentações ----------
function movementFilters(q) {
  const where = [];
  const params = [];
  if (q.product_id) { where.push('m.product_id = ?'); params.push(Number(q.product_id)); }
  if (q.type === 'entrada' || q.type === 'saida') { where.push('m.type = ?'); params.push(q.type); }
  if (q.category && CATEGORIES.includes(q.category)) { where.push('p.category = ?'); params.push(q.category); }
  if (q.from && isDate(q.from)) { where.push('m.date >= ?'); params.push(q.from); }
  if (q.to && isDate(q.to)) { where.push('m.date <= ?'); params.push(q.to); }
  if (q.canceled !== '1') where.push('m.canceled = 0');
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

const MOVEMENT_SELECT = `
  SELECT m.*, p.name AS product_name, p.unit, p.category, u.name AS user_name, c.name AS canceled_by_name
    FROM movements m
    JOIN products p ON p.id = m.product_id
    JOIN users u ON u.id = m.user_id
    LEFT JOIN users c ON c.id = m.canceled_by`;

app.get('/api/movements', wrap(async (req, res) => {
  const f = movementFilters(req.query);
  const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 2000);
  const rows = await db.all(`${MOVEMENT_SELECT} ${f.sql} ORDER BY m.date DESC, m.id DESC LIMIT ${limit}`, f.params);
  res.json(rows.map((r) => ({ ...r, canceled: !!r.canceled })));
}));

app.get('/api/movements.csv', wrap(async (req, res) => {
  const f = movementFilters(req.query);
  const rows = await db.all(`${MOVEMENT_SELECT} ${f.sql} ORDER BY m.date DESC, m.id DESC`, f.params);
  const cell = (v) => {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = `'${s}`; // evita fórmulas ao abrir no Excel
    return `"${s.replace(/"/g, '""')}"`;
  };
  const num = (v) => (v == null ? '' : String(v).replace('.', ','));
  const header = ['ID', 'Data', 'Tipo', 'Produto', 'Categoria', 'Quantidade', 'Unidade', 'Valor unitário', 'Fornecedor/Destino', 'Talhão', 'Lote', 'Nota fiscal', 'Observações', 'Registrado por', 'Cancelada', 'Motivo cancelamento'];
  const lines = rows.map((r) => [
    r.id, r.date, r.type === 'entrada' ? 'Entrada' : 'Saída', cell(r.product_name), r.category, num(r.quantity), r.unit,
    num(r.unit_price), cell(r.counterpart), cell(r.field), cell(r.lot), cell(r.invoice), cell(r.notes), cell(r.user_name),
    r.canceled ? 'Sim' : 'Não', cell(r.cancel_reason),
  ].join(';'));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="movimentacoes-leiria-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(`﻿${header.join(';')}\n${lines.join('\n')}\n`);
}));

app.post('/api/movements', wrap(async (req, res) => {
  const b = req.body;
  const type = b.type === 'entrada' || b.type === 'saida' ? b.type : null;
  const productId = Number(b.product_id);
  const quantity = parseNumber(b.quantity);
  const unitPrice = b.unit_price === '' || b.unit_price == null ? null : parseNumber(b.unit_price);
  const date = str(b.date, 10);
  if (!type) throw new HttpError(400, 'Escolha entrada ou saída.');
  if (!productId) throw new HttpError(400, 'Escolha o produto.');
  if (!Number.isFinite(quantity) || quantity <= 0) throw new HttpError(400, 'Quantidade precisa ser maior que zero.');
  if (unitPrice !== null && (!Number.isFinite(unitPrice) || unitPrice < 0)) throw new HttpError(400, 'Valor unitário inválido.');
  if (!isDate(date)) throw new HttpError(400, 'Data inválida.');

  const id = await db.transaction(async (tx) => {
    const lock = db.kind() === 'mysql' ? ' FOR UPDATE' : '';
    const product = await tx.get(`SELECT id, name, unit, active FROM products WHERE id = ?${lock}`, [productId]);
    if (!product || !product.active) throw new HttpError(400, 'Produto não encontrado ou inativo.');
    if (type === 'saida') {
      const s = await tx.get(
        `SELECT COALESCE(SUM(CASE WHEN type = 'entrada' THEN quantity ELSE -quantity END), 0) AS stock
           FROM movements WHERE product_id = ? AND canceled = 0`,
        [productId]
      );
      const stock = round3(s.stock);
      if (quantity > stock + 1e-9) {
        throw new HttpError(400, `Estoque insuficiente de ${product.name}: há ${stock.toLocaleString('pt-BR')} ${product.unit}.`);
      }
    }
    const r = await tx.run(
      `INSERT INTO movements (product_id, type, quantity, unit_price, date, counterpart, field, lot, invoice, notes, user_id, canceled, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      [productId, type, round3(quantity), unitPrice, date, optStr(b.counterpart, 150), optStr(b.field, 100),
        optStr(b.lot, 80), optStr(b.invoice, 80), optStr(b.notes, 2000), req.user.id, nowIso()]
    );
    return r.lastInsertRowid;
  });
  res.status(201).json({ id });
}));

// Movimentações nunca são apagadas: o administrador pode cancelar (estornar), e o registro fica no histórico.
app.post('/api/movements/:id/cancel', requireAdmin, wrap(async (req, res) => {
  const id = Number(req.params.id);
  const reason = str(req.body.reason, 500);
  if (!reason) throw new HttpError(400, 'Informe o motivo do cancelamento.');
  await db.transaction(async (tx) => {
    const m = await tx.get('SELECT * FROM movements WHERE id = ?', [id]);
    if (!m) throw new HttpError(404, 'Movimentação não encontrada.');
    if (m.canceled) throw new HttpError(400, 'Esta movimentação já foi cancelada.');
    if (m.type === 'entrada') {
      const s = await tx.get(
        `SELECT COALESCE(SUM(CASE WHEN type = 'entrada' THEN quantity ELSE -quantity END), 0) AS stock
           FROM movements WHERE product_id = ? AND canceled = 0`,
        [m.product_id]
      );
      if (round3(s.stock) - Number(m.quantity) < -1e-9) {
        throw new HttpError(400, 'Cancelar esta entrada deixaria o estoque negativo. Cancele antes as saídas que dependem dela.');
      }
    }
    await tx.run('UPDATE movements SET canceled = 1, canceled_by = ?, canceled_at = ?, cancel_reason = ? WHERE id = ?',
      [req.user.id, nowIso(), reason, id]);
  });
  res.json({ ok: true });
}));

// ---------- dashboard ----------
app.get('/api/dashboard', wrap(async (req, res) => {
  const products = await productsWithStock();
  const today = new Date();
  const monthKeys = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth() - i, 1);
    monthKeys.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }
  const from = `${monthKeys[0]}-01`;
  const grainRows = await db.all(
    `SELECT p.name, m.type, m.date, m.quantity FROM movements m JOIN products p ON p.id = m.product_id
      WHERE m.canceled = 0 AND p.category = 'Grão' AND p.unit = 'sc' AND m.date >= ?`,
    [from]
  );
  const grainOrder = (p) => ({ soja: 0, milho: 1 }[p.name.toLowerCase()] ?? 2);
  const grainNames = products.filter((p) => p.category === 'Grão' && p.unit === 'sc')
    .sort((a, b) => grainOrder(a) - grainOrder(b)).map((p) => p.name);
  const series = grainNames.map((name) => ({
    name,
    months: monthKeys.map((k) => {
      const rows = grainRows.filter((r) => r.name === name && r.date.startsWith(k));
      const sum = (t) => round3(rows.filter((r) => r.type === t).reduce((a, r) => a + Number(r.quantity), 0));
      return { month: k, entradas: sum('entrada'), saidas: sum('saida') };
    }),
  }));

  const d30 = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const last30 = await db.get(
    `SELECT SUM(CASE WHEN type = 'entrada' THEN 1 ELSE 0 END) AS entradas,
            SUM(CASE WHEN type = 'saida' THEN 1 ELSE 0 END) AS saidas
       FROM movements WHERE canceled = 0 AND date >= ?`,
    [d30]
  );
  const recent = await db.all(`${MOVEMENT_SELECT} WHERE m.canceled = 0 ORDER BY m.date DESC, m.id DESC LIMIT 8`);

  res.json({
    products,
    grains: products.filter((p) => p.category === 'Grão').sort((a, b) => grainOrder(a) - grainOrder(b)),
    lowStock: products.filter((p) => p.low),
    counts: {
      products: products.length,
      defensivos: products.filter((p) => p.category === 'Defensivo').length,
      entradas30: Number(last30?.entradas || 0),
      saidas30: Number(last30?.saidas || 0),
    },
    series,
    recent,
  });
}));

// ---------- usuários (admin) ----------
app.get('/api/users', requireAdmin, wrap(async (req, res) => {
  const rows = await db.all('SELECT id, username, name, role, active, must_change_password, created_at FROM users ORDER BY name');
  res.json(rows.map((r) => ({ ...r, active: !!r.active, must_change_password: !!r.must_change_password })));
}));

app.post('/api/users', requireAdmin, wrap(async (req, res) => {
  const username = str(req.body.username, 60).toLowerCase();
  const name = str(req.body.name, 120);
  const role = req.body.role === 'admin' ? 'admin' : 'operador';
  const password = String(req.body.password || '');
  if (!/^[a-z0-9._-]{3,60}$/.test(username)) throw new HttpError(400, 'Usuário deve ter 3+ caracteres (letras minúsculas, números, ponto, hífen).');
  if (!name) throw new HttpError(400, 'Informe o nome.');
  if (password.length < 8) throw new HttpError(400, 'A senha provisória precisa ter pelo menos 8 caracteres.');
  if (await db.get('SELECT id FROM users WHERE username = ?', [username])) throw new HttpError(409, 'Esse usuário já existe.');
  const r = await db.run(
    'INSERT INTO users (username, name, password_hash, role, active, must_change_password, created_at) VALUES (?, ?, ?, ?, 1, 1, ?)',
    [username, name, bcrypt.hashSync(password, 10), role, nowIso()]
  );
  res.status(201).json({ id: r.lastInsertRowid });
}));

app.put('/api/users/:id', requireAdmin, wrap(async (req, res) => {
  const id = Number(req.params.id);
  const u = await db.get('SELECT * FROM users WHERE id = ?', [id]);
  if (!u) throw new HttpError(404, 'Usuário não encontrado.');
  const name = req.body.name !== undefined ? str(req.body.name, 120) : u.name;
  const role = req.body.role !== undefined ? (req.body.role === 'admin' ? 'admin' : 'operador') : u.role;
  const active = req.body.active !== undefined ? (req.body.active ? 1 : 0) : u.active;
  if (!name) throw new HttpError(400, 'Informe o nome.');
  if (id === req.user.id && (role !== 'admin' || !active)) throw new HttpError(400, 'Você não pode remover seu próprio acesso de administrador.');
  await db.run('UPDATE users SET name = ?, role = ?, active = ? WHERE id = ?', [name, role, active, id]);
  if (req.body.password) {
    const pwd = String(req.body.password);
    if (pwd.length < 8) throw new HttpError(400, 'A senha provisória precisa ter pelo menos 8 caracteres.');
    await db.run('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?', [bcrypt.hashSync(pwd, 10), id]);
  }
  if (!active || req.body.password) await db.run('DELETE FROM sessions WHERE user_id = ?', [id]);
  res.json({ ok: true });
}));

// ---------- backup (admin) ----------
app.get('/api/backup', requireAdmin, wrap(async (req, res) => {
  const data = {
    generated_at: nowIso(),
    products: await db.all('SELECT * FROM products ORDER BY id'),
    movements: await db.all('SELECT * FROM movements ORDER BY id'),
    users: await db.all('SELECT id, username, name, role, active, created_at FROM users ORDER BY id'),
  };
  res.setHeader('Content-Disposition', `attachment; filename="backup-leiria-${data.generated_at.slice(0, 10)}.json"`);
  res.json(data);
}));

app.use('/api', (req, res) => res.status(404).json({ error: 'Rota não encontrada.' }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON inválido.' });
  console.error(err);
  res.status(500).json({ error: 'Erro interno. Tente novamente.' });
});

const PORT = Number(process.env.PORT) || 5180;
if (require.main === module) {
  db.init().then(() => {
    app.listen(PORT, () => console.log(`Fazenda Leiria — estoque em http://localhost:${PORT} (banco: ${db.kind()})`));
  }).catch((e) => {
    console.error('Falha ao iniciar o banco de dados:', e);
    process.exit(1);
  });
}

module.exports = { app, db };
