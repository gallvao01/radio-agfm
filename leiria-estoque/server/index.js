const path = require('path');
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const db = require('./db');
const { PERMISSIONS, cleanPermissions } = require('./permissions');
const ai = require('./ai');
const { Report } = require('./xlsx');

const CATEGORIES = ['Defensivo', 'Grão', 'Fertilizante', 'Semente', 'Combustível', 'Outros'];
const UNITS = ['L', 'mL', 'kg', 'g', 'sc', 't', 'un'];
const SESSION_DAYS = 30;
const COOKIE = 'leiria_sess';
const DUMMY_HASH = bcrypt.hashSync('senha-inexistente', 10);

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
// JSON pequeno em todas as rotas, exceto a leitura de embalagem (recebe uma foto).
const jsonSmall = express.json({ limit: '200kb' });
app.use((req, res, next) => (req.path === '/api/ai/label' ? next() : jsonSmall(req, res, next)));
// Leitor de código de barras (ZXing) servido pelo próprio app, para celulares sem leitor nativo.
app.get('/vendor/zxing.min.js', (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=604800');
  res.sendFile(require.resolve('@zxing/library/umd/index.min.js'));
});
app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html' }));

// ---------- utilidades ----------
const nowIso = () => new Date().toISOString();
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const fmtNum = (n) => Number(n || 0).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
const PRODUCT_FIELDS = [
  ['name', 'nome'], ['category', 'categoria'], ['subtype', 'tipo/classe'], ['unit', 'unidade'],
  ['active_ingredient', 'princípio ativo'], ['manufacturer', 'fabricante'], ['barcode', 'código de barras'],
  ['min_stock', 'estoque mínimo'], ['notes', 'observações'],
];
const round3 = (n) => Math.round(Number(n || 0) * 1000) / 1000;
const str = (v, max = 200) => (v == null ? '' : String(v).trim().slice(0, max));
const optStr = (v, max) => { const s = str(v, max); return s || null; };
const brDate = (iso) => iso.split('-').reverse().join('/');
const permLabels = (keys) => keys.map((k) => PERMISSIONS.find((p) => p.key === k)?.label || k).join(', ');
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const localDate = (offsetDays = 0) => new Date(Date.now() + offsetDays * 864e5).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Aceita "12,5", "1.250,75", "1.250" (mil duzentos e cinquenta, padrão brasileiro) e "12.5".
function parseNumber(v) {
  if (typeof v === 'number') return v;
  if (typeof v !== 'string') return NaN;
  const s = v.trim().replace(/\s/g, '');
  if (s === '') return NaN;
  let normalized;
  if (s.includes(',')) normalized = s.replace(/\./g, '').replace(',', '.');
  else if (/^-?[1-9]\d{0,2}(\.\d{3})+$/.test(s)) normalized = s.replace(/\./g, ''); // "0.250" continua 0,25
  else normalized = s;
  return /^-?\d+(\.\d+)?$/.test(normalized) ? Number(normalized) : NaN;
}

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) {
      try { out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); } catch { /* cookie inválido */ }
    }
  });
  return out;
}

function setSessionCookie(req, res, token, maxAgeSec) {
  const parts = [`${COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
  if (req.secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

// Aparelho de onde veio a ação, para o rastreio (sem guardar o texto completo do navegador).
function deviceOf(req) {
  const ua = String(req.get('user-agent') || '');
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iPhone/iPad';
  if (/Android/i.test(ua)) return 'Celular Android';
  if (/Windows|Macintosh|Linux|CrOS/i.test(ua)) return 'Computador';
  return ua ? 'Outro' : null;
}

async function audit(req, action, details, productId = null) {
  try {
    await db.run('INSERT INTO audit_log (user_id, user_name, action, details, ip, created_at, product_id, device) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
      req.user?.id ?? null, req.user?.name ?? null, action, details ? str(details, 2000) : null, str(req.ip, 60), nowIso(),
      productId ? Number(productId) : null, deviceOf(req),
    ]);
  } catch (e) {
    console.error('Falha ao registrar atividade:', e.message);
  }
}

// Proteção CSRF: toda requisição que altera dados precisa vir como JSON do próprio app.
app.use('/api', (req, res, next) => {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !req.is('application/json')) {
    return res.status(415).json({ error: 'Envie os dados como JSON.' });
  }
  next();
});

// Limite geral por endereço de internet. Na fazenda vários celulares saem pelo mesmo Wi-Fi (mesmo endereço),
// por isso o padrão é folgado; API_RATE_LIMIT ajusta se preciso.
app.use('/api', rateLimit({
  windowMs: 60 * 1000,
  limit: Number(process.env.API_RATE_LIMIT) || 1200,
  message: { error: 'Muitas requisições seguidas. Aguarde um minuto.' },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
}));
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  message: { error: 'Muitas tentativas de login. Aguarde 15 minutos.' },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
});

// ---------- autenticação e permissões ----------
function parseRole(r) {
  let permissions = [];
  let categories = null;
  try { permissions = cleanPermissions(JSON.parse(r.permissions)); } catch { /* vazio */ }
  try {
    const c = r.categories ? JSON.parse(r.categories) : null;
    categories = Array.isArray(c) && c.length ? c.filter((x) => CATEGORIES.includes(x)) : null;
  } catch { /* todas */ }
  return { id: r.id, name: r.name, description: r.description, permissions, categories, system: !!r.is_system };
}

async function loadUser(req) {
  const token = parseCookies(req)[COOKIE];
  if (!token) return null;
  const s = await db.get('SELECT user_id, expires_at FROM sessions WHERE token_hash = ?', [sha(token)]);
  if (!s || s.expires_at < nowIso()) return null;
  const u = await db.get(
    `SELECT u.id, u.username, u.name, u.active, u.must_change_password, r.id AS rid, r.name AS rname,
            r.description AS rdesc, r.permissions, r.categories, r.is_system
       FROM users u LEFT JOIN roles r ON r.id = u.role_id WHERE u.id = ?`,
    [s.user_id]
  );
  if (!u || !u.active) return null;
  const role = u.rid ? parseRole({ id: u.rid, name: u.rname, description: u.rdesc, permissions: u.permissions, categories: u.categories, is_system: u.is_system })
    : { id: null, name: 'Sem cargo', permissions: [], categories: null, system: false };
  return {
    id: u.id, username: u.username, name: u.name, mustChangePassword: !!u.must_change_password,
    roleId: role.id, roleName: role.name, permissions: role.permissions, categories: role.categories,
  };
}

const can = (user, perm) => user.permissions.includes(perm);
const require_ = (...perms) => (req, res, next) => (perms.some((p) => can(req.user, p))
  ? next()
  : res.status(403).json({ error: 'Seu cargo não tem permissão para isso.' }));
const catAllowed = (user, category) => !user.categories || user.categories.includes(category);
function catClause(user, column = 'p.category') {
  if (!user.categories) return { sql: '', params: [] };
  return { sql: `${column} IN (${user.categories.map(() => '?').join(', ')})`, params: [...user.categories] };
}

const requireAuth = wrap(async (req, res, next) => {
  const user = await loadUser(req);
  if (!user) return res.status(401).json({ error: 'Faça login para continuar.' });
  req.user = user;
  // Usuário com senha provisória só pode trocar a senha.
  if (user.mustChangePassword && !['/me', '/me/password', '/logout'].includes(req.path)) {
    return res.status(403).json({ error: 'Troque sua senha provisória para continuar.', mustChangePassword: true });
  }
  next();
});

app.post('/api/login', loginLimiter, wrap(async (req, res) => {
  const username = str(req.body.username, 60).toLowerCase();
  const password = String(req.body.password || '');
  const u = await db.get('SELECT * FROM users WHERE username = ?', [username]);
  // Compara mesmo quando o usuário não existe, para não revelar quais usuários existem pelo tempo de resposta.
  const ok = bcrypt.compareSync(password, u ? u.password_hash : DUMMY_HASH);
  if (!u || !ok || !u.active) {
    await audit(req, 'login.falhou', `usuário "${username}"${u && !u.active ? ' (bloqueado)' : ''}`);
    throw new HttpError(401, 'Usuário ou senha incorretos.');
  }
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  await db.run('DELETE FROM sessions WHERE expires_at < ?', [nowIso()]);
  await db.run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', [sha(token), u.id, expires]);
  setSessionCookie(req, res, token, SESSION_DAYS * 86400);
  req.user = { id: u.id, name: u.name };
  await audit(req, 'login', null);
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
  const u = req.user;
  res.json({
    id: u.id, username: u.username, name: u.name, roleName: u.roleName, permissions: u.permissions,
    allowedCategories: u.categories, mustChangePassword: u.mustChangePassword,
    categories: CATEGORIES.filter((c) => catAllowed(u, c)), units: UNITS, ai: assistant.enabled && can(u, 'ia.usar'),
    aiLabel: assistant.enabled && can(u, 'produtos.gerenciar'),
  });
});

app.post('/api/me/password', wrap(async (req, res) => {
  const current = String(req.body.current || '');
  const next = String(req.body.next || '');
  if (next.length < 8) throw new HttpError(400, 'A nova senha precisa ter pelo menos 8 caracteres.');
  if (next.length > 72) throw new HttpError(400, 'A nova senha pode ter no máximo 72 caracteres.');
  const u = await db.get('SELECT password_hash FROM users WHERE id = ?', [req.user.id]);
  if (!bcrypt.compareSync(current, u.password_hash)) throw new HttpError(400, 'Senha atual incorreta.');
  if (bcrypt.compareSync(next, u.password_hash)) throw new HttpError(400, 'A nova senha precisa ser diferente da atual.');
  await db.run('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?', [bcrypt.hashSync(next, 10), req.user.id]);
  // Encerra as outras sessões deste usuário.
  const token = parseCookies(req)[COOKIE];
  await db.run('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', [req.user.id, sha(token || '')]);
  await audit(req, 'senha.trocada', null);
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

async function productsWithStock(user, { includeInactive = false } = {}) {
  const where = [];
  const params = [];
  if (!includeInactive) where.push('p.active = 1');
  const c = catClause(user);
  if (c.sql) { where.push(c.sql); params.push(...c.params); }
  const products = await db.all(
    `SELECT p.* FROM products p ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY p.category, p.name`, params
  );
  const sm = await stockMap();
  return products.map((p) => {
    const s = sm.get(Number(p.id)) || { entradas: 0, saidas: 0, stock: 0, lastDate: null };
    const min = Number(p.min_stock || 0);
    return { ...p, min_stock: min, active: !!p.active, ...s, low: min > 0 && s.stock <= min };
  });
}

// Código de barras: só letras, números e hífen. Retorna null se vazio e false se inválido.
function normalizeBarcode(v) {
  const s = str(v, 100).replace(/\s/g, '');
  if (!s) return null;
  return /^[A-Za-z0-9-]{1,64}$/.test(s) ? s : false;
}

async function assertBarcodeFree(barcode, exceptId) {
  if (!barcode) return;
  const other = await db.get('SELECT id, name FROM products WHERE barcode = ? AND active = 1 AND id <> ?', [barcode, exceptId || 0]);
  if (other) throw new HttpError(409, `Esse código de barras já está no produto "${other.name}".`);
}

function validateProduct(body, user) {
  const p = {
    name: str(body.name, 150),
    category: str(body.category, 40),
    subtype: optStr(body.subtype, 60),
    unit: str(body.unit, 20),
    active_ingredient: optStr(body.active_ingredient, 200),
    manufacturer: optStr(body.manufacturer, 150),
    min_stock: body.min_stock === '' || body.min_stock == null ? 0 : parseNumber(String(body.min_stock)),
    notes: optStr(body.notes, 2000),
    barcode: normalizeBarcode(body.barcode),
  };
  if (!p.name) throw new HttpError(400, 'Informe o nome do produto.');
  if (p.barcode === false) throw new HttpError(400, 'Código de barras inválido: use só letras, números e hífen (até 64).');
  if (!CATEGORIES.includes(p.category)) throw new HttpError(400, 'Categoria inválida.');
  if (!catAllowed(user, p.category)) throw new HttpError(403, 'Seu cargo não tem acesso a essa categoria.');
  if (!UNITS.includes(p.unit)) throw new HttpError(400, 'Unidade inválida.');
  if (!Number.isFinite(p.min_stock) || p.min_stock < 0) throw new HttpError(400, 'Estoque mínimo inválido.');
  return p;
}

app.get('/api/products', require_('estoque.ver', 'mov.entrada', 'mov.saida', 'historico.ver', 'produtos.gerenciar'), wrap(async (req, res) => {
  res.json(await productsWithStock(req.user, { includeInactive: req.query.all === '1' }));
}));

// Busca pelo código de barras lido na câmera.
app.get('/api/products/by-barcode/:code', require_('estoque.ver', 'mov.entrada', 'mov.saida', 'produtos.gerenciar'), wrap(async (req, res) => {
  const code = normalizeBarcode(req.params.code);
  if (!code) throw new HttpError(400, 'Código de barras inválido.');
  const found = (await productsWithStock(req.user, { includeInactive: true })).filter((p) => p.barcode === code);
  const product = found.find((p) => p.active) || found[0];
  if (!product) throw new HttpError(404, 'Nenhum produto com esse código de barras.');
  res.json(product);
}));

app.post('/api/products', require_('produtos.gerenciar'), wrap(async (req, res) => {
  const p = validateProduct(req.body, req.user);
  const dup = await db.get('SELECT id FROM products WHERE LOWER(name) = LOWER(?) AND active = 1', [p.name]);
  if (dup) throw new HttpError(409, 'Já existe um produto ativo com esse nome.');
  await assertBarcodeFree(p.barcode);
  const r = await db.run(
    `INSERT INTO products (name, category, subtype, unit, active_ingredient, manufacturer, barcode, min_stock, notes, active, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    [p.name, p.category, p.subtype, p.unit, p.active_ingredient, p.manufacturer, p.barcode, p.min_stock, p.notes, nowIso()]
  );
  const extras = [p.subtype, p.active_ingredient, p.manufacturer, p.barcode && `código ${p.barcode}`, p.min_stock && `mínimo ${fmtNum(p.min_stock)}`].filter(Boolean);
  await audit(req, 'produto.criado', `${p.name} (${p.category}, ${p.unit})${extras.length ? ` — ${extras.join(' · ')}` : ''}${req.body.from_ai ? ' — dados lidos da embalagem pela IA' : ''}`, r.lastInsertRowid);
  res.status(201).json({ id: r.lastInsertRowid });
}));

app.put('/api/products/:id', require_('produtos.gerenciar'), wrap(async (req, res) => {
  const id = Number(req.params.id);
  const existing = await db.get('SELECT * FROM products WHERE id = ?', [id]);
  if (!existing || !catAllowed(req.user, existing.category)) throw new HttpError(404, 'Produto não encontrado.');
  const p = validateProduct(req.body, req.user);
  const active = req.body.active === undefined ? existing.active : (req.body.active ? 1 : 0);
  if (p.unit !== existing.unit) {
    const used = await db.get('SELECT id FROM movements WHERE product_id = ? LIMIT 1', [id]);
    if (used) throw new HttpError(400, 'Não é possível mudar a unidade de um produto que já tem movimentações.');
  }
  if (active) {
    const dup = await db.get('SELECT id FROM products WHERE LOWER(name) = LOWER(?) AND active = 1 AND id <> ?', [p.name, id]);
    if (dup) throw new HttpError(409, 'Já existe outro produto ativo com esse nome.');
    await assertBarcodeFree(p.barcode, id);
  }
  await db.run(
    `UPDATE products SET name = ?, category = ?, subtype = ?, unit = ?, active_ingredient = ?, manufacturer = ?,
            barcode = ?, min_stock = ?, notes = ?, active = ? WHERE id = ?`,
    [p.name, p.category, p.subtype, p.unit, p.active_ingredient, p.manufacturer, p.barcode, p.min_stock, p.notes, active, id]
  );
  // Registra cada campo alterado com o valor antigo e o novo.
  const changes = [];
  const show = (v) => (v == null || v === '' ? '(vazio)' : `"${v}"`);
  for (const [field, label] of PRODUCT_FIELDS) {
    const before = existing[field] == null || existing[field] === '' ? null : existing[field];
    const after = p[field] == null || p[field] === '' ? null : p[field];
    if (field === 'min_stock') {
      if (Number(before || 0) !== Number(after || 0)) changes.push(`${label}: ${fmtNum(before || 0)} → ${fmtNum(after || 0)}`);
    } else if (String(before ?? '') !== String(after ?? '')) {
      changes.push(`${label}: ${show(before)} → ${show(after)}`);
    }
  }
  if (!!existing.active !== !!active) changes.push(active ? 'produto reativado' : 'produto desativado');
  await audit(req, 'produto.editado', `${p.name}: ${changes.length ? changes.join('; ') : 'salvo sem alterações'}`, id);
  res.json({ ok: true });
}));

// ---------- movimentações ----------
function movementFilters(q, user) {
  const where = [];
  const params = [];
  if (q.product_id) { where.push('m.product_id = ?'); params.push(Number(q.product_id)); }
  if (q.type === 'entrada' || q.type === 'saida') { where.push('m.type = ?'); params.push(q.type); }
  if (q.category && CATEGORIES.includes(q.category)) { where.push('p.category = ?'); params.push(q.category); }
  if (isDate(q.from)) { where.push('m.date >= ?'); params.push(q.from); }
  if (isDate(q.to)) { where.push('m.date <= ?'); params.push(q.to); }
  if (q.product_name) { where.push('LOWER(p.name) LIKE ?'); params.push(`%${String(q.product_name).toLowerCase()}%`); }
  if (q.text) {
    where.push('(LOWER(m.field) LIKE ? OR LOWER(m.counterpart) LIKE ? OR LOWER(m.invoice) LIKE ? OR LOWER(m.lot) LIKE ? OR LOWER(m.notes) LIKE ?)');
    const t = `%${String(q.text).toLowerCase()}%`;
    params.push(t, t, t, t, t);
  }
  if (q.canceled !== '1') where.push('m.canceled = 0');
  const c = catClause(user);
  if (c.sql) { where.push(c.sql); params.push(...c.params); }
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

const MOVEMENT_SELECT = `
  SELECT m.*, p.name AS product_name, p.unit, p.category, u.name AS user_name, c.name AS canceled_by_name
    FROM movements m
    JOIN products p ON p.id = m.product_id
    LEFT JOIN users u ON u.id = m.user_id
    LEFT JOIN users c ON c.id = m.canceled_by`;

function shapeMovement(r, user) {
  const out = { ...r, canceled: !!r.canceled, quantity: Number(r.quantity) };
  if (!can(user, 'valores.ver')) delete out.unit_price;
  else out.unit_price = r.unit_price == null ? null : Number(r.unit_price);
  return out;
}

app.get('/api/movements', require_('historico.ver'), wrap(async (req, res) => {
  const f = movementFilters(req.query, req.user);
  const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 2000);
  const rows = await db.all(`${MOVEMENT_SELECT} ${f.sql} ORDER BY m.date DESC, m.id DESC LIMIT ${limit}`, f.params);
  res.json(rows.map((r) => shapeMovement(r, req.user)));
}));

app.get('/api/movements.csv', require_('historico.exportar'), wrap(async (req, res) => {
  const f = movementFilters(req.query, req.user);
  const rows = await db.all(`${MOVEMENT_SELECT} ${f.sql} ORDER BY m.date DESC, m.id DESC`, f.params);
  const showValues = can(req.user, 'valores.ver');
  const cell = (v) => {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // evita fórmulas ao abrir no Excel
    return `"${s.replace(/"/g, '""')}"`;
  };
  const num = (v) => (v == null ? '' : String(Number(v)).replace('.', ','));
  const header = ['ID', 'Data', 'Tipo', 'Produto', 'Categoria', 'Quantidade', 'Unidade', ...(showValues ? ['Valor unitário', 'Valor total'] : []),
    'Fornecedor/Destino', 'Talhão', 'Lote', 'Nota fiscal', 'Observações', 'Registrado por', 'Cancelada', 'Motivo cancelamento'];
  const lines = rows.map((r) => [
    r.id, r.date, r.type === 'entrada' ? 'Entrada' : 'Saída', cell(r.product_name), cell(r.category), num(r.quantity), r.unit,
    ...(showValues ? [num(r.unit_price), r.unit_price == null ? '' : num(Math.round(r.unit_price * r.quantity * 100) / 100)] : []),
    cell(r.counterpart), cell(r.field), cell(r.lot), cell(r.invoice), cell(r.notes), cell(r.user_name),
    r.canceled ? 'Sim' : 'Não', cell(r.cancel_reason),
  ].join(';'));
  await audit(req, 'historico.exportado', `${rows.length} linhas`);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="movimentacoes-leiria-${localDate()}.csv"`);
  res.send(`﻿${header.join(';')}\n${lines.join('\n')}\n`);
}));

// ---------- planilhas Excel (impressão em A4 e leitura no celular) ----------
const fileDate = () => localDate().split('-').reverse().join('-');
const brDateTime = () => new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' });

function movementColumns(showValues) {
  return [
    { header: 'Data', key: 'date', type: 'date', width: 11.5, align: 'center' },
    { header: 'Tipo', key: 'tipo', width: 9, toneKey: 'tipoTone', align: 'center' },
    { header: 'Produto', key: 'product_name', width: 26, bold: true },
    { header: 'Categoria', key: 'category', width: 12 },
    { header: 'Quantidade', key: 'qty', type: 'qty', width: 12 },
    { header: 'Un.', key: 'unit', width: 5, align: 'center' },
    { header: 'Origem / destino', key: 'counterpart', width: 20 },
    { header: 'Talhão', key: 'field', width: 13 },
    { header: 'Nota fiscal', key: 'invoice', width: 12 },
    { header: 'Lote', key: 'lot', width: 11 },
    ...(showValues ? [
      { header: 'Valor unit.', key: 'unit_price', type: 'money', width: 12 },
      { header: 'Valor total', key: 'total', type: 'money', width: 13 },
    ] : []),
    { header: 'Lançado por', key: 'user_name', width: 15 },
    { header: 'Situação', key: 'situacao', width: 18, toneKey: 'situacaoTone' },
    { header: 'Observações', key: 'notes', width: 24 },
  ];
}
function movementRow(r) {
  const q = Number(r.quantity);
  return {
    ...r,
    tipo: r.type === 'entrada' ? 'Entrada' : 'Saída',
    tipoTone: r.canceled ? null : r.type,
    qty: r.type === 'saida' ? -q : q,
    total: r.unit_price == null ? null : Math.round(Number(r.unit_price) * q * 100) / 100,
    situacao: r.canceled ? `Cancelada${r.cancel_reason ? `: ${r.cancel_reason}` : ''}${r.canceled_by_name ? ` (por ${r.canceled_by_name})` : ''}` : 'Válida',
    situacaoTone: r.canceled ? 'danger' : null,
    _strike: !!r.canceled,
  };
}
// Totais por produto no período (só lançamentos válidos).
function periodTotals(rows) {
  const m = new Map();
  for (const r of rows) {
    if (r.canceled) continue;
    const k = r.product_id;
    const t = m.get(k) || { product_name: r.product_name, category: r.category, unit: r.unit, entradas: 0, saidas: 0, n: 0 };
    t[r.type === 'entrada' ? 'entradas' : 'saidas'] += Number(r.quantity);
    t.n++;
    m.set(k, t);
  }
  return [...m.values()].map((t) => ({ ...t, entradas: round3(t.entradas), saidas: round3(t.saidas), saldo: round3(t.entradas - t.saidas) }))
    .sort((a, b) => a.category.localeCompare(b.category) || a.product_name.localeCompare(b.product_name));
}
const TOTALS_COLUMNS = [
  { header: 'Produto', key: 'product_name', width: 30, bold: true },
  { header: 'Categoria', key: 'category', width: 14 },
  { header: 'Un.', key: 'unit', width: 6, align: 'center' },
  { header: 'Lançamentos', key: 'n', type: 'int', width: 12 },
  { header: 'Entradas', key: 'entradas', type: 'qty', width: 14 },
  { header: 'Saídas', key: 'saidas', type: 'qty', width: 14 },
  { header: 'Entradas − saídas', key: 'saldo', type: 'qty', width: 16 },
];

function describeMovementFilters(q, products) {
  const parts = [];
  const prod = q.product_id && products.find((p) => String(p.id) === String(q.product_id));
  if (prod) parts.push(`produto ${prod.name}`);
  if (q.category) parts.push(`categoria ${q.category}`);
  if (q.type === 'entrada') parts.push('só entradas');
  if (q.type === 'saida') parts.push('só saídas');
  if (isDate(q.from) || isDate(q.to)) parts.push(`período ${isDate(q.from) ? brDate(q.from) : 'início'} a ${isDate(q.to) ? brDate(q.to) : 'hoje'}`);
  if (q.canceled === '1') parts.push('inclui canceladas');
  return parts.length ? `Filtros: ${parts.join(', ')}` : 'Todos os lançamentos';
}

// Relatório completo de estoque: resumo, posição por produto e movimentações dos últimos 90 dias.
app.get('/api/relatorios/estoque.xlsx', require_('estoque.ver'), wrap(async (req, res) => {
  const products = await productsWithStock(req.user);
  const rep = new Report({ generatedBy: req.user.name });
  const situacao = (p) => (p.stock <= 0 ? ['Zerado', 'danger'] : p.low ? ['Abaixo do mínimo', 'warn'] : ['OK', 'ok']);
  const grains = products.filter((p) => p.category === 'Grão');
  const low = products.filter((p) => p.low || p.stock <= 0);
  const since30 = localDate(-30);
  const c = catClause(req.user);
  const counts = await db.get(
    `SELECT SUM(CASE WHEN m.type = 'entrada' THEN 1 ELSE 0 END) AS entradas, SUM(CASE WHEN m.type = 'saida' THEN 1 ELSE 0 END) AS saidas
       FROM movements m JOIN products p ON p.id = m.product_id WHERE m.canceled = 0 AND m.date >= ?${c.sql ? ` AND ${c.sql}` : ''}`,
    [since30, ...c.params],
  );
  rep.summary('Resumo', {
    title: `Relatório de estoque — posição em ${brDate(localDate())}`,
    items: [
      ...grains.map((g) => ({ label: `${g.name} em estoque`, value: g.stock, unit: g.unit })),
      { label: 'Produtos ativos', value: products.length },
      { label: 'Abaixo do mínimo', value: products.filter((p) => p.low && p.stock > 0).length, tone: products.some((p) => p.low && p.stock > 0) ? 'warn' : null },
      { label: 'Zerados', value: products.filter((p) => p.stock <= 0).length, tone: products.some((p) => p.stock <= 0) ? 'danger' : null },
      { label: 'Entradas nos últimos 30 dias', value: Number(counts?.entradas || 0) },
      { label: 'Saídas nos últimos 30 dias', value: Number(counts?.saidas || 0) },
    ],
    tables: [{
      title: 'Precisam de atenção (zerados ou abaixo do mínimo)',
      empty: 'Todos os produtos estão acima do mínimo.',
      columns: [{ header: 'Produto', key: 'name' }, { header: 'Estoque', key: 'stock', type: 'qty' }, { header: 'Mínimo', key: 'min_stock', type: 'qty' }, { header: 'Unidade', key: 'unit' }],
      rows: low.map((p) => ({ ...p, _tone: p.stock <= 0 ? 'danger' : 'warn' })),
    }],
  });
  rep.sheet('Estoque', {
    title: `Posição do estoque em ${brDate(localDate())}`,
    subtitle: `${products.length} produtos ativos`,
    note: 'Estoque = entradas − saídas válidas (lançamentos cancelados não contam). Linhas em amarelo estão abaixo do mínimo; em vermelho, zeradas.',
    columns: [
      { header: 'Produto', key: 'name', width: 28, bold: true },
      { header: 'Categoria', key: 'category', width: 12 },
      { header: 'Tipo / classe', key: 'subtype', width: 15 },
      { header: 'Princípio ativo', key: 'active_ingredient', width: 20 },
      { header: 'Fabricante', key: 'manufacturer', width: 16 },
      { header: 'Estoque', key: 'stock', type: 'qty', width: 12, bold: true },
      { header: 'Un.', key: 'unit', width: 5, align: 'center' },
      { header: 'Mínimo', key: 'min_stock', type: 'qty', width: 10 },
      { header: 'Situação', key: 'situacao', width: 15, toneKey: 'situacaoTone' },
      { header: 'Total entradas', key: 'entradas', type: 'qty', width: 12 },
      { header: 'Total saídas', key: 'saidas', type: 'qty', width: 12 },
      { header: 'Última mov.', key: 'lastDate', type: 'date', width: 11.5, align: 'center' },
      { header: 'Código de barras', key: 'barcode', width: 15 },
    ],
    rows: products.map((p) => { const [t, tone] = situacao(p); return { ...p, situacao: t, situacaoTone: tone }; }),
  });
  if (can(req.user, 'historico.ver')) {
    const f = movementFilters({ from: localDate(-90) }, req.user);
    const rows = await db.all(`${MOVEMENT_SELECT} ${f.sql} ORDER BY m.date DESC, m.id DESC`, f.params);
    rep.sheet('Movimentações 90 dias', {
      title: `Movimentações de ${brDate(localDate(-90))} a ${brDate(localDate())}`,
      subtitle: `${rows.length} lançamentos válidos`,
      columns: movementColumns(can(req.user, 'valores.ver')),
      rows: rows.map(movementRow),
    });
    rep.sheet('Totais 90 dias', {
      title: `Totais por produto — ${brDate(localDate(-90))} a ${brDate(localDate())}`,
      columns: TOTALS_COLUMNS,
      rows: periodTotals(rows),
      landscape: false,
    });
  }
  await audit(req, 'relatorio.estoque', `${products.length} produtos`);
  await rep.send(res, `estoque-fazenda-leiria-${fileDate()}.xlsx`);
}));

// Histórico com os mesmos filtros da tela.
app.get('/api/movements.xlsx', require_('historico.exportar'), wrap(async (req, res) => {
  const f = movementFilters(req.query, req.user);
  const rows = await db.all(`${MOVEMENT_SELECT} ${f.sql} ORDER BY m.date DESC, m.id DESC LIMIT 50000`, f.params);
  const products = await productsWithStock(req.user, { includeInactive: true });
  const showValues = can(req.user, 'valores.ver');
  const rep = new Report({ generatedBy: req.user.name });
  const desc = describeMovementFilters(req.query, products);
  const valid = rows.filter((r) => !r.canceled);
  rep.sheet('Movimentações', {
    title: 'Histórico de movimentações',
    subtitle: `${desc} · ${rows.length} lançamentos`,
    note: 'Saídas aparecem com quantidade negativa. Lançamentos cancelados aparecem riscados e não contam no estoque.',
    columns: movementColumns(showValues),
    rows: rows.map(movementRow),
    totals: showValues ? { label: 'Total (válidos)', values: { total: valid.reduce((a, r) => a + (r.unit_price == null ? 0 : Number(r.unit_price) * Number(r.quantity)), 0) } } : null,
  });
  rep.sheet('Totais por produto', {
    title: 'Totais por produto no período',
    subtitle: desc,
    columns: TOTALS_COLUMNS,
    rows: periodTotals(rows),
    landscape: false,
  });
  await audit(req, 'historico.exportado', `${rows.length} linhas (planilha Excel)`);
  await rep.send(res, `movimentacoes-fazenda-leiria-${fileDate()}.xlsx`);
}));

// No MySQL, leituras com FOR UPDATE travam as linhas e sempre veem a versão mais recente
// (leituras comuns usariam a "foto" do início da transação). No SQLite tudo já é serializado.
const lockSuffix = () => (db.kind() === 'mysql' ? ' FOR UPDATE' : '');
async function lockedStock(tx, productId) {
  const s = await tx.get(
    `SELECT COALESCE(SUM(CASE WHEN type = 'entrada' THEN quantity ELSE -quantity END), 0) AS stock
       FROM movements WHERE product_id = ? AND canceled = 0${lockSuffix()}`,
    [productId]
  );
  return round3(s.stock);
}

app.post('/api/movements', wrap(async (req, res) => {
  const b = req.body;
  const type = b.type === 'entrada' || b.type === 'saida' ? b.type : null;
  if (!type) throw new HttpError(400, 'Escolha entrada ou saída.');
  if (!can(req.user, type === 'entrada' ? 'mov.entrada' : 'mov.saida')) {
    throw new HttpError(403, `Seu cargo não pode registrar ${type === 'entrada' ? 'entradas' : 'saídas'}.`);
  }
  const productId = Number(b.product_id);
  const quantity = parseNumber(String(b.quantity ?? ''));
  const unitPrice = !can(req.user, 'valores.ver') || b.unit_price === '' || b.unit_price == null ? null : parseNumber(String(b.unit_price));
  const date = str(b.date, 10);
  if (!productId) throw new HttpError(400, 'Escolha o produto.');
  if (!Number.isFinite(quantity) || quantity <= 0) throw new HttpError(400, 'Quantidade precisa ser um número maior que zero.');
  if (quantity > 1e9) throw new HttpError(400, 'Quantidade grande demais. Confira o valor.');
  if (unitPrice !== null && (!Number.isFinite(unitPrice) || unitPrice < 0)) throw new HttpError(400, 'Valor unitário inválido.');
  if (!isDate(date)) throw new HttpError(400, 'Data inválida.');
  if (date > localDate()) throw new HttpError(400, 'A data não pode ser no futuro.');
  const clientRef = typeof b.client_ref === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(b.client_ref) ? b.client_ref : null;
  const findSent = async (q) => (clientRef
    ? q.get('SELECT id FROM movements WHERE user_id = ? AND client_ref = ?', [req.user.id, clientRef]) : null);

  // Reenvio do mesmo lançamento (internet caiu antes da resposta): devolve o que já foi gravado.
  const already = await findSent(db);
  if (already) { res.json({ id: already.id, duplicate: true }); return; }

  let result;
  try {
    result = await db.transaction(async (tx) => {
      const product = await tx.get(`SELECT id, name, unit, category, active FROM products WHERE id = ?${lockSuffix()}`, [productId]);
      if (!product || !product.active || !catAllowed(req.user, product.category)) throw new HttpError(400, 'Produto não encontrado ou inativo.');
      if (type === 'saida') {
        const stock = await lockedStock(tx, productId);
        if (quantity > stock + 1e-9) {
          throw new HttpError(400, `Estoque insuficiente de ${product.name}: há ${stock.toLocaleString('pt-BR')} ${product.unit}.`);
        }
      }
      const r = await tx.run(
        `INSERT INTO movements (product_id, type, quantity, unit_price, date, counterpart, field, lot, invoice, notes, user_id, canceled, created_at, client_ref)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        [productId, type, round3(quantity), unitPrice, date, optStr(b.counterpart, 150), type === 'saida' ? optStr(b.field, 100) : null,
          optStr(b.lot, 80), optStr(b.invoice, 80), optStr(b.notes, 2000), req.user.id, nowIso(), clientRef]
      );
      return { id: r.lastInsertRowid, product };
    });
  } catch (err) {
    // Dois envios iguais ao mesmo tempo: o segundo bate no índice único e devolve o primeiro.
    const dup = err && (err.code === 'ER_DUP_ENTRY' || /UNIQUE constraint failed/i.test(err.message || ''));
    const first = dup ? await findSent(db) : null;
    if (first) { res.json({ id: first.id, duplicate: true }); return; }
    throw err;
  }
  const info = [b.counterpart && `${type === 'entrada' ? 'origem' : 'destino'} ${optStr(b.counterpart, 150)}`,
    type === 'saida' && b.field && `talhão ${optStr(b.field, 100)}`, b.invoice && `NF ${optStr(b.invoice, 80)}`, b.lot && `lote ${optStr(b.lot, 80)}`].filter(Boolean);
  await audit(req, type === 'entrada' ? 'entrada.registrada' : 'saida.registrada',
    `#${result.id} ${fmtNum(round3(quantity))} ${result.product.unit} de ${result.product.name} em ${brDate(date)}${info.length ? ` (${info.join(', ')})` : ''}`, productId);
  res.status(201).json({ id: result.id });
}));

// Movimentações nunca são apagadas: quem tem permissão cancela (estorna) e o registro fica no histórico.
app.post('/api/movements/:id/cancel', require_('mov.cancelar'), wrap(async (req, res) => {
  const id = Number(req.params.id);
  const reason = str(req.body.reason, 500);
  if (!reason) throw new HttpError(400, 'Informe o motivo do cancelamento.');
  const m = await db.transaction(async (tx) => {
    // Trava primeiro o produto (mesma ordem do registro de movimentações, para não haver impasse)
    // e só depois lê a movimentação e o saldo com leituras travadas, que enxergam o dado mais recente.
    // O produto de uma movimentação nunca muda, então esta primeira leitura pode ser simples.
    const head = await tx.get('SELECT product_id FROM movements WHERE id = ?', [id]);
    if (!head) throw new HttpError(404, 'Movimentação não encontrada.');
    await tx.get(`SELECT id FROM products WHERE id = ?${lockSuffix()}`, [head.product_id]);
    const mov = await tx.get(`SELECT m.*, p.name AS product_name, p.unit, p.category FROM movements m JOIN products p ON p.id = m.product_id WHERE m.id = ?${lockSuffix()}`, [id]);
    if (!mov || !catAllowed(req.user, mov.category)) throw new HttpError(404, 'Movimentação não encontrada.');
    if (mov.canceled) throw new HttpError(400, 'Esta movimentação já foi cancelada.');
    if (mov.type === 'entrada') {
      const stock = await lockedStock(tx, mov.product_id);
      if (stock - Number(mov.quantity) < -1e-9) {
        throw new HttpError(400, 'Cancelar esta entrada deixaria o estoque negativo. Cancele antes as saídas que dependem dela.');
      }
    }
    await tx.run('UPDATE movements SET canceled = 1, canceled_by = ?, canceled_at = ?, cancel_reason = ? WHERE id = ?',
      [req.user.id, nowIso(), reason, id]);
    return mov;
  });
  await audit(req, 'movimentacao.cancelada',
    `#${id} ${m.type === 'entrada' ? 'entrada' : 'saída'} de ${fmtNum(m.quantity)} ${m.unit} de ${m.product_name} (${brDate(m.date)}). Motivo: ${reason}`, m.product_id);
  res.json({ ok: true });
}));

// ---------- dashboard ----------
const grainOrder = (p) => ({ soja: 0, milho: 1 }[p.name.toLowerCase()] ?? 2);

async function dashboardData(user) {
  const products = await productsWithStock(user);
  const [yy, mm] = localDate().split('-').map(Number); // mês atual no horário de Brasília
  const monthKeys = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(Date.UTC(yy, mm - 1 - i, 1));
    monthKeys.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  const grainsSc = products.filter((p) => p.category === 'Grão' && p.unit === 'sc').sort((a, b) => grainOrder(a) - grainOrder(b));
  let series = [];
  if (grainsSc.length) {
    const ids = grainsSc.map((p) => p.id);
    const rows = await db.all(
      `SELECT product_id, type, date, quantity FROM movements
        WHERE canceled = 0 AND date >= ? AND product_id IN (${ids.map(() => '?').join(', ')})`,
      [`${monthKeys[0]}-01`, ...ids]
    );
    series = grainsSc.map((g) => ({
      name: g.name,
      months: monthKeys.map((k) => {
        const mine = rows.filter((r) => Number(r.product_id) === Number(g.id) && r.date.startsWith(k));
        const sum = (t) => round3(mine.filter((r) => r.type === t).reduce((a, r) => a + Number(r.quantity), 0));
        return { month: k, entradas: sum('entrada'), saidas: sum('saida') };
      }),
    }));
  }
  const c = catClause(user);
  const last30 = await db.get(
    `SELECT SUM(CASE WHEN m.type = 'entrada' THEN 1 ELSE 0 END) AS entradas,
            SUM(CASE WHEN m.type = 'saida' THEN 1 ELSE 0 END) AS saidas
       FROM movements m JOIN products p ON p.id = m.product_id
      WHERE m.canceled = 0 AND m.date >= ?${c.sql ? ` AND ${c.sql}` : ''}`,
    [localDate(-30), ...c.params]
  );
  const recent = can(user, 'historico.ver')
    ? (await db.all(`${MOVEMENT_SELECT} WHERE m.canceled = 0${c.sql ? ` AND ${c.sql}` : ''} ORDER BY m.date DESC, m.id DESC LIMIT 8`, c.params))
      .map((r) => shapeMovement(r, user))
    : [];
  return {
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
  };
}

app.get('/api/dashboard', require_('painel.ver'), wrap(async (req, res) => {
  res.json(await dashboardData(req.user));
}));

// ---------- assistente de IA ----------
const PUBLIC_PRODUCT_FIELDS = ['name', 'category', 'subtype', 'unit', 'active_ingredient', 'manufacturer', 'min_stock', 'stock', 'entradas', 'saidas', 'lastDate', 'low'];

async function runAiTool(name, input, user) {
  if (name === 'consultar_estoque') {
    let list = await productsWithStock(user);
    if (input.categoria) list = list.filter((p) => p.category === input.categoria);
    if (input.apenas_estoque_baixo) list = list.filter((p) => p.low);
    if (input.busca) {
      const q = input.busca.toLowerCase();
      list = list.filter((p) => [p.name, p.subtype, p.active_ingredient, p.manufacturer].some((v) => (v || '').toLowerCase().includes(q)));
    }
    return {
      total_produtos: list.length,
      produtos: list.slice(0, 80).map((p) => Object.fromEntries(PUBLIC_PRODUCT_FIELDS.map((k) => [k === 'lastDate' ? 'ultima_movimentacao' : k, p[k]]))),
    };
  }
  if (name === 'consultar_movimentacoes') {
    const f = movementFilters({
      product_name: input.produto, type: input.tipo, category: input.categoria, from: input.de, to: input.ate, text: input.texto,
    }, user);
    // Totais calculados no banco sobre TODAS as movimentações do filtro; a lista traz só as mais recentes.
    const agg = await db.all(
      `SELECT p.name AS product_name, p.unit,
              SUM(CASE WHEN m.type = 'entrada' THEN m.quantity ELSE 0 END) AS entradas,
              SUM(CASE WHEN m.type = 'saida' THEN m.quantity ELSE 0 END) AS saidas,
              COUNT(*) AS n
         FROM movements m JOIN products p ON p.id = m.product_id ${f.sql}
        GROUP BY p.id, p.name, p.unit ORDER BY p.name`,
      f.params
    );
    const totals = {};
    let total = 0;
    for (const a of agg) {
      totals[a.product_name] = { unidade: a.unit, entradas: round3(a.entradas), saidas: round3(a.saidas), lancamentos: Number(a.n) };
      total += Number(a.n);
    }
    const limit = Math.min(Math.max(input.limite || 30, 1), 100);
    const rows = (await db.all(`${MOVEMENT_SELECT} ${f.sql} ORDER BY m.date DESC, m.id DESC LIMIT ${limit}`, f.params)).map((r) => shapeMovement(r, user));
    return {
      total_lancamentos: total,
      totais_por_produto: totals,
      lancamentos: rows.slice(0, limit).map((r) => ({
        data: r.date, tipo: r.type, produto: r.product_name, quantidade: r.quantity, unidade: r.unit,
        ...(r.unit_price !== undefined ? { valor_unitario: r.unit_price } : {}),
        origem_destino: r.counterpart, talhao: r.field, nota_fiscal: r.invoice, lote: r.lot, obs: r.notes, registrado_por: r.user_name,
      })),
      mostrando: Math.min(limit, rows.length),
    };
  }
  if (name === 'resumo_geral') {
    const d = await dashboardData(user);
    return {
      graos: d.grains.map((g) => ({ nome: g.name, saldo: g.stock, unidade: g.unit })),
      produtos_cadastrados: d.counts.products,
      defensivos_cadastrados: d.counts.defensivos,
      estoque_baixo: d.lowStock.map((p) => ({ nome: p.name, saldo: p.stock, minimo: p.min_stock, unidade: p.unit })),
      ultimos_30_dias: { entradas: d.counts.entradas30, saidas: d.counts.saidas30 },
    };
  }
  throw new Error('Ferramenta desconhecida.');
}

let assistant = ai.createAssistant({ client: ai.defaultClient(), runTool: runAiTool, webSearch: process.env.AI_WEB_SEARCH !== '0' });
// Usado pelos testes para trocar o cliente da IA por um simulado.
function setAssistantClient(client, opts = {}) {
  assistant = ai.createAssistant({ client, runTool: runAiTool, ...opts });
}

const aiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 15,
  keyGenerator: (req) => `u${req.user.id}`,
  message: { error: 'Muitas perguntas seguidas. Aguarde um minuto.' },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
});

app.post('/api/ai/chat', require_('ia.usar'), aiLimiter, wrap(async (req, res) => {
  if (!assistant.enabled) throw new HttpError(503, 'O assistente de IA ainda não foi configurado (falta a chave ANTHROPIC_API_KEY no servidor).');
  const raw = Array.isArray(req.body.messages) ? req.body.messages.slice(-12) : [];
  const history = raw
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .map((m) => ({ role: m.role, content: m.content.slice(0, m.role === 'user' ? 2000 : 6000) }));
  while (history.length && history[0].role !== 'user') history.shift();
  if (!history.length || history[history.length - 1].role !== 'user') throw new HttpError(400, 'Envie uma pergunta.');

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  const controller = new AbortController();
  res.on('close', () => { if (!res.writableFinished) controller.abort(); });
  const send = (obj) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(obj)}\n\n`); };

  try {
    await assistant.chat({ user: req.user, history, send, signal: controller.signal });
    send({ type: 'done' });
  } catch (e) {
    if (controller.signal.aborted) return;
    let msg = 'O assistente não conseguiu responder agora. Tente de novo em instantes.';
    if (e instanceof ai.Anthropic.AuthenticationError) msg = 'A chave da IA (ANTHROPIC_API_KEY) é inválida. Avise o administrador.';
    else if (e instanceof ai.Anthropic.RateLimitError) msg = 'A IA está com muitas solicitações agora. Tente de novo em um minuto.';
    else console.error('Erro na IA:', e);
    send({ type: 'error', message: msg });
  }
  res.end();
  audit(req, 'ia.pergunta', history[history.length - 1].content.slice(0, 300));
}));

// Leitura da embalagem por foto: a IA extrai nome, classe, princípio ativo etc. para pré-preencher o cadastro.
const labelLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  keyGenerator: (req) => `u${req.user.id}`,
  message: { error: 'Muitas fotos seguidas. Aguarde um minuto.' },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
});
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

app.post('/api/ai/label', require_('produtos.gerenciar'), labelLimiter, express.json({ limit: '8mb' }), wrap(async (req, res) => {
  if (!assistant.enabled) throw new HttpError(503, 'A leitura por IA ainda não foi configurada (falta a chave ANTHROPIC_API_KEY no servidor).');
  const m = /^data:(image\/[a-z]+);base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body.image || ''));
  if (!m || !IMAGE_TYPES.includes(m[1])) throw new HttpError(400, 'Envie uma foto em JPEG, PNG ou WebP.');
  if (m[2].length > 7 * 1024 * 1024) throw new HttpError(413, 'Foto grande demais.');
  let data;
  try {
    // Esquema sempre igual (fica em cache na API); a categoria é conferida contra o cargo depois.
    data = await assistant.readLabel({ mediaType: m[1], base64: m[2], categories: CATEGORIES, allowedCategories: CATEGORIES.filter((c) => catAllowed(req.user, c)), units: UNITS });
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if (e instanceof ai.LabelError) throw new HttpError(422, e.message);
    if (e instanceof ai.Anthropic.AuthenticationError) throw new HttpError(503, 'A chave da IA (ANTHROPIC_API_KEY) é inválida. Avise o administrador.');
    if (e instanceof ai.Anthropic.RateLimitError) throw new HttpError(503, 'A IA está com muitas solicitações agora. Tente de novo em um minuto.');
    console.error('Erro na leitura de embalagem:', e);
    throw new HttpError(502, 'A IA não conseguiu ler a foto agora. Tente de novo.');
  }
  if (data.codigo_barras) {
    const code = normalizeBarcode(data.codigo_barras);
    data.codigo_barras = code || null;
    if (code) {
      const existing = await db.get('SELECT id, name FROM products WHERE barcode = ? AND active = 1', [code]);
      if (existing) data.ja_cadastrado = existing;
    }
  }
  if (!data.ja_cadastrado && data.nome_comercial) {
    const existing = await db.get('SELECT id, name FROM products WHERE LOWER(name) = LOWER(?) AND active = 1', [data.nome_comercial]);
    if (existing) data.ja_cadastrado = existing;
  }
  await audit(req, 'ia.embalagem', data.nome_comercial ? `Leu "${data.nome_comercial}"` : 'Não reconheceu a embalagem');
  res.json(data);
}));

// ---------- administração: cargos ----------
app.get('/api/permissions', require_('usuarios.gerenciar'), (req, res) => res.json({ permissions: PERMISSIONS, categories: CATEGORIES }));

app.get('/api/roles', require_('usuarios.gerenciar'), wrap(async (req, res) => {
  const roles = (await db.all('SELECT * FROM roles ORDER BY is_system DESC, name')).map(parseRole);
  const counts = await db.all('SELECT role_id, COUNT(*) AS n FROM users GROUP BY role_id');
  res.json(roles.map((r) => ({ ...r, users: Number(counts.find((c) => Number(c.role_id) === r.id)?.n || 0) })));
}));

function validateRole(body) {
  const name = str(body.name, 60);
  if (!name) throw new HttpError(400, 'Informe o nome do cargo.');
  const permissions = cleanPermissions(body.permissions);
  if (!permissions.length) throw new HttpError(400, 'Escolha pelo menos uma permissão.');
  let categories = Array.isArray(body.categories) ? [...new Set(body.categories.filter((c) => CATEGORIES.includes(c)))] : [];
  if (categories.length === CATEGORIES.length) categories = [];
  return { name, description: optStr(body.description, 300), permissions, categories: categories.length ? categories : null };
}

async function assertAnotherAdminRemains(exceptUserId, roleOverride) {
  // Garante que sempre sobra pelo menos um usuário ativo capaz de gerenciar usuários.
  const users = await db.all('SELECT u.id, r.id AS rid, r.permissions FROM users u JOIN roles r ON r.id = u.role_id WHERE u.active = 1');
  const ok = users.some((u) => {
    if (u.id === exceptUserId) return false;
    const perms = roleOverride && roleOverride.id === u.rid ? roleOverride.permissions : cleanPermissions(JSON.parse(u.permissions));
    return perms.includes('usuarios.gerenciar');
  });
  if (!ok) throw new HttpError(400, 'Precisa sobrar pelo menos um usuário ativo que gerencie usuários.');
}

app.post('/api/roles', require_('usuarios.gerenciar'), wrap(async (req, res) => {
  const r = validateRole(req.body);
  if (await db.get('SELECT id FROM roles WHERE LOWER(name) = LOWER(?)', [r.name])) throw new HttpError(409, 'Já existe um cargo com esse nome.');
  const ins = await db.run('INSERT INTO roles (name, description, permissions, categories, is_system, created_at) VALUES (?, ?, ?, ?, 0, ?)',
    [r.name, r.description, JSON.stringify(r.permissions), r.categories ? JSON.stringify(r.categories) : null, nowIso()]);
  await audit(req, 'cargo.criado', `${r.name} — ${permLabels(r.permissions)}${r.categories ? ` | só categorias: ${r.categories.join(', ')}` : ''}`);
  res.status(201).json({ id: ins.lastInsertRowid });
}));

app.put('/api/roles/:id', require_('usuarios.gerenciar'), wrap(async (req, res) => {
  const id = Number(req.params.id);
  const existing = await db.get('SELECT * FROM roles WHERE id = ?', [id]);
  if (!existing) throw new HttpError(404, 'Cargo não encontrado.');
  if (existing.is_system) throw new HttpError(400, 'O cargo Administrador não pode ser alterado.');
  const r = validateRole(req.body);
  if (await db.get('SELECT id FROM roles WHERE LOWER(name) = LOWER(?) AND id <> ?', [r.name, id])) throw new HttpError(409, 'Já existe um cargo com esse nome.');
  if (!r.permissions.includes('usuarios.gerenciar')) await assertAnotherAdminRemains(null, { id, permissions: r.permissions });
  await db.run('UPDATE roles SET name = ?, description = ?, permissions = ?, categories = ? WHERE id = ?',
    [r.name, r.description, JSON.stringify(r.permissions), r.categories ? JSON.stringify(r.categories) : null, id]);
  await audit(req, 'cargo.editado', `${r.name} — ${permLabels(r.permissions)}${r.categories ? ` | só categorias: ${r.categories.join(', ')}` : ''}`);
  res.json({ ok: true });
}));

app.delete('/api/roles/:id', require_('usuarios.gerenciar'), wrap(async (req, res) => {
  const id = Number(req.params.id);
  const existing = await db.get('SELECT * FROM roles WHERE id = ?', [id]);
  if (!existing) throw new HttpError(404, 'Cargo não encontrado.');
  if (existing.is_system) throw new HttpError(400, 'O cargo Administrador não pode ser excluído.');
  const inUse = await db.get('SELECT COUNT(*) AS n FROM users WHERE role_id = ?', [id]);
  if (Number(inUse.n)) throw new HttpError(400, `Há ${inUse.n} usuário(s) com esse cargo. Mude o cargo deles antes de excluir.`);
  await db.run('DELETE FROM roles WHERE id = ?', [id]);
  await audit(req, 'cargo.excluido', existing.name);
  res.json({ ok: true });
}));

// ---------- administração: usuários ----------
app.get('/api/users', require_('usuarios.gerenciar'), wrap(async (req, res) => {
  const rows = await db.all(
    `SELECT u.id, u.username, u.name, u.role_id, r.name AS role_name, u.active, u.must_change_password, u.created_at
       FROM users u LEFT JOIN roles r ON r.id = u.role_id ORDER BY u.name`
  );
  const last = await db.all("SELECT user_id, MAX(created_at) AS at FROM audit_log WHERE action = 'login' GROUP BY user_id");
  res.json(rows.map((r) => ({
    ...r, active: !!r.active, must_change_password: !!r.must_change_password,
    last_login: last.find((l) => Number(l.user_id) === r.id)?.at || null,
  })));
}));

async function roleById(id) {
  const r = await db.get('SELECT * FROM roles WHERE id = ?', [Number(id)]);
  if (!r) throw new HttpError(400, 'Escolha um cargo válido.');
  return parseRole(r);
}

app.post('/api/users', require_('usuarios.gerenciar'), wrap(async (req, res) => {
  const username = str(req.body.username, 60).toLowerCase();
  const name = str(req.body.name, 120);
  const password = String(req.body.password || '');
  if (!/^[a-z0-9._-]{3,60}$/.test(username)) throw new HttpError(400, 'Usuário deve ter 3+ caracteres (letras minúsculas, números, ponto, hífen).');
  if (!name) throw new HttpError(400, 'Informe o nome.');
  if (password.length < 8 || password.length > 72) throw new HttpError(400, 'A senha provisória precisa ter de 8 a 72 caracteres.');
  const role = await roleById(req.body.role_id);
  if (await db.get('SELECT id FROM users WHERE username = ?', [username])) throw new HttpError(409, 'Esse usuário já existe.');
  const r = await db.run(
    'INSERT INTO users (username, name, password_hash, role, role_id, active, must_change_password, created_at) VALUES (?, ?, ?, ?, ?, 1, 1, ?)',
    [username, name, bcrypt.hashSync(password, 10), 'cargo', role.id, nowIso()]
  );
  await audit(req, 'usuario.criado', `${name} (${username}) — cargo ${role.name}`);
  res.status(201).json({ id: r.lastInsertRowid });
}));

app.put('/api/users/:id', require_('usuarios.gerenciar'), wrap(async (req, res) => {
  const id = Number(req.params.id);
  const u = await db.get('SELECT u.*, r.name AS role_name FROM users u LEFT JOIN roles r ON r.id = u.role_id WHERE u.id = ?', [id]);
  if (!u) throw new HttpError(404, 'Usuário não encontrado.');
  const name = req.body.name !== undefined ? str(req.body.name, 120) : u.name;
  const role = req.body.role_id !== undefined ? await roleById(req.body.role_id) : null;
  const roleId = role ? role.id : u.role_id;
  const active = req.body.active !== undefined ? (req.body.active ? 1 : 0) : u.active;
  if (!name) throw new HttpError(400, 'Informe o nome.');
  const losesAdmin = !active || (role && !role.permissions.includes('usuarios.gerenciar'));
  if (losesAdmin) await assertAnotherAdminRemains(id);
  let pwdHash = null;
  if (req.body.password) {
    const pwd = String(req.body.password);
    if (pwd.length < 8 || pwd.length > 72) throw new HttpError(400, 'A senha provisória precisa ter de 8 a 72 caracteres.');
    pwdHash = bcrypt.hashSync(pwd, 10);
  }
  await db.run('UPDATE users SET name = ?, role_id = ?, active = ? WHERE id = ?', [name, roleId, active, id]);
  if (pwdHash) await db.run('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?', [pwdHash, id]);
  if (!active || pwdHash) await db.run('DELETE FROM sessions WHERE user_id = ?', [id]);
  const changes = [];
  if (name !== u.name) changes.push(`nome → ${name}`);
  if (role && role.id !== u.role_id) changes.push(`cargo ${u.role_name || '—'} → ${role.name}`);
  if (!!active !== !!u.active) changes.push(active ? 'acesso liberado' : 'acesso bloqueado');
  if (pwdHash) changes.push('senha redefinida');
  await audit(req, 'usuario.editado', `${u.username}${changes.length ? `: ${changes.join(', ')}` : ''}`);
  res.json({ ok: true });
}));

// ---------- administração: atividades e backup ----------
app.get('/api/audit', require_('auditoria.ver'), wrap(async (req, res) => {
  res.json(await auditRows(req.query, 500));
}));

// Planilha do registro de atividades (até 20 mil linhas, com os mesmos filtros da tela).
app.get('/api/audit.csv', require_('auditoria.ver'), wrap(async (req, res) => {
  const rows = await auditRows(req.query, 20000);
  const cell = (v) => {
    let t = v == null ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`; // evita fórmulas ao abrir no Excel
    return `"${t.replace(/"/g, '""')}"`;
  };
  const when = (iso) => new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const lines = [['Quando', 'Quem', 'Ação', 'Produto', 'Detalhes', 'Aparelho', 'IP'].map(cell).join(';')];
  for (const r of rows) lines.push([when(r.created_at), r.user_name, AUDIT_LABELS[r.action] || r.action, r.product_name, r.details, r.device, r.ip].map(cell).join(';'));
  await audit(req, 'atividades.exportadas', `${rows.length} linhas`);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="atividades-leiria-${localDate()}.csv"`);
  res.send(`\ufeff${lines.join('\r\n')}`);
}));

// Rastreio em planilha Excel formatada.
app.get('/api/audit.xlsx', require_('auditoria.ver'), wrap(async (req, res) => {
  const rows = await auditRows(req.query, 20000);
  const rep = new Report({ generatedBy: req.user.name });
  const parts = [];
  const groupNames = { alteracoes: 'alterações (estoque e cadastros)', estoque: 'estoque', produtos: 'produtos', usuarios: 'usuários e cargos', acessos: 'acessos', ia: 'uso da IA' };
  if (req.query.action) parts.push(groupNames[req.query.action] || req.query.action);
  if (req.query.product_id) { const p = await db.get('SELECT name FROM products WHERE id = ?', [Number(req.query.product_id)]); if (p) parts.push(`produto ${p.name}`); }
  if (req.query.user_id) { const u = await db.get('SELECT name FROM users WHERE id = ?', [Number(req.query.user_id)]); if (u) parts.push(`pessoa ${u.name}`); }
  if (req.query.q) parts.push(`busca "${str(req.query.q, 80)}"`);
  if (isDate(req.query.from) || isDate(req.query.to)) parts.push(`período ${isDate(req.query.from) ? brDate(req.query.from) : 'início'} a ${isDate(req.query.to) ? brDate(req.query.to) : 'hoje'}`);
  const tones = { entrada: 'entrada', saida: 'saida', movimentacao: 'warn', login: null };
  rep.sheet('Rastreio', {
    title: 'Rastreio de atividades',
    subtitle: `${parts.length ? `Filtros: ${parts.join(', ')}` : 'Todas as atividades'} · ${rows.length} registros`,
    note: 'Registro de quem fez cada ação no sistema. Estes registros não podem ser apagados nem editados pelo app.',
    columns: [
      { header: 'Quando', key: 'created_at', type: 'datetime', width: 16, align: 'center' },
      { header: 'Quem', key: 'user_name', width: 18, bold: true },
      { header: 'Ação', key: 'acao', width: 20, toneKey: 'tone' },
      { header: 'Produto', key: 'product_name', width: 24 },
      { header: 'Detalhes', key: 'details', width: 60 },
      { header: 'Aparelho', key: 'device', width: 14 },
    ],
    rows: rows.map((r) => ({
      ...r,
      acao: AUDIT_LABELS[r.action] || r.action,
      tone: r.action === 'login.falhou' ? 'danger' : (tones[r.action.split('.')[0]] || null),
    })),
  });
  await audit(req, 'atividades.exportadas', `${rows.length} linhas (planilha Excel)`);
  await rep.send(res, `rastreio-fazenda-leiria-${fileDate()}.xlsx`);
}));

// Grupos de ações para o filtro do rastreio.
const AUDIT_GROUPS = {
  alteracoes: ['entrada.registrada', 'saida.registrada', 'movimentacao.cancelada', 'produto.criado', 'produto.editado',
    'usuario.criado', 'usuario.editado', 'cargo.criado', 'cargo.editado', 'cargo.excluido'],
  estoque: ['entrada.registrada', 'saida.registrada', 'movimentacao.cancelada'],
  produtos: ['produto.criado', 'produto.editado', 'ia.embalagem'],
  acessos: ['login', 'login.falhou', 'senha.trocada'],
  usuarios: ['usuario.criado', 'usuario.editado', 'cargo.criado', 'cargo.editado', 'cargo.excluido'],
};
const AUDIT_LABELS = {
  login: 'Entrou no sistema', 'login.falhou': 'Tentativa de login falhou', 'senha.trocada': 'Trocou a senha',
  'produto.criado': 'Cadastrou produto', 'produto.editado': 'Editou produto',
  'entrada.registrada': 'Registrou entrada', 'saida.registrada': 'Registrou saída', 'movimentacao.cancelada': 'Cancelou movimentação',
  'usuario.criado': 'Criou usuário', 'usuario.editado': 'Editou usuário',
  'cargo.criado': 'Criou cargo', 'cargo.editado': 'Editou cargo', 'cargo.excluido': 'Excluiu cargo',
  'historico.exportado': 'Exportou histórico', 'atividades.exportadas': 'Exportou atividades', 'relatorio.estoque': 'Baixou relatório de estoque', 'backup.baixado': 'Baixou backup',
  'ia.pergunta': 'Perguntou à IA', 'ia.embalagem': 'Leu embalagem com IA',
};

async function auditRows(q, limit) {
  const where = [];
  const params = [];
  if (q.user_id) { where.push('a.user_id = ?'); params.push(Number(q.user_id)); }
  if (q.product_id) { where.push('a.product_id = ?'); params.push(Number(q.product_id)); }
  const group = AUDIT_GROUPS[q.action];
  if (group) { where.push(`a.action IN (${group.map(() => '?').join(', ')})`); params.push(...group); }
  else if (q.action) { where.push('a.action LIKE ?'); params.push(`${str(q.action, 40)}%`); }
  if (q.q) { where.push('(a.details LIKE ? OR a.user_name LIKE ?)'); const t = `%${str(q.q, 80)}%`; params.push(t, t); }
  // Datas do filtro são do horário de Brasília (UTC-3); o registro guarda UTC.
  if (isDate(q.from)) { where.push('a.created_at >= ?'); params.push(new Date(`${q.from}T00:00:00-03:00`).toISOString()); }
  if (isDate(q.to)) { where.push('a.created_at <= ?'); params.push(new Date(`${q.to}T23:59:59.999-03:00`).toISOString()); }
  return db.all(
    `SELECT a.*, p.name AS product_name FROM audit_log a LEFT JOIN products p ON p.id = a.product_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY a.id DESC LIMIT ${Number(limit)}`,
    params,
  );
}

app.get('/api/backup', require_('backup.baixar'), wrap(async (req, res) => {
  const data = {
    generated_at: nowIso(),
    products: await db.all('SELECT * FROM products ORDER BY id'),
    movements: await db.all('SELECT * FROM movements ORDER BY id'),
    roles: await db.all('SELECT * FROM roles ORDER BY id'),
    users: await db.all('SELECT id, username, name, role_id, active, created_at FROM users ORDER BY id'),
    audit_log: await db.all('SELECT * FROM audit_log ORDER BY id'),
  };
  await audit(req, 'backup.baixado', null);
  res.setHeader('Content-Disposition', `attachment; filename="backup-leiria-${localDate()}.json"`);
  res.json(data);
}));

app.use('/api', (req, res) => res.status(404).json({ error: 'Rota não encontrada.' }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (res.headersSent) return res.end();
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON inválido.' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Dados grandes demais para enviar.' });
  console.error(err);
  res.status(500).json({ error: 'Erro interno. Tente novamente.' });
});

const PORT = Number(process.env.PORT) || 5180;
if (require.main === module) {
  db.init().then(() => {
    app.listen(PORT, () => console.log(`Fazenda Leiria — estoque em http://localhost:${PORT} (banco: ${db.kind()}, IA: ${assistant.enabled ? assistant.model : 'desligada'})`));
  }).catch((e) => {
    console.error('Falha ao iniciar o banco de dados:', e);
    process.exit(1);
  });
}

module.exports = { app, db, setAssistantClient, parseNumber, runAiToolForTest: runAiTool };
