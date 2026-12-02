process.env.SQLITE_FILE = ':memory:';
delete process.env.DB_NAME;
const test = require('node:test');
const assert = require('node:assert');
const { app, db } = require('../server/index');

let base;
let server;
const jar = {};
async function call(user, method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(jar[user] ? { Cookie: jar[user] } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const sc = res.headers.get('set-cookie');
  if (sc) jar[user] = sc.split(';')[0];
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

test.before(async () => {
  await db.init();
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
test.after(() => server.close());

test('fluxo completo', async () => {
  assert.equal((await call('a', 'GET', '/me')).status, 401);
  assert.equal((await call('a', 'POST', '/login', { username: 'admin', password: 'errada' })).status, 401);
  assert.equal((await call('a', 'POST', '/login', { username: 'admin', password: 'Leiria@2026' })).status, 200);

  // senha provisória bloqueia o resto
  const blocked = await call('a', 'GET', '/products');
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.mustChangePassword, true);
  assert.equal((await call('a', 'POST', '/me/password', { current: 'Leiria@2026', next: 'NovaSenha123' })).status, 200);

  const products = (await call('a', 'GET', '/products')).data;
  const soja = products.find((p) => p.name === 'Soja');
  assert.ok(soja && products.find((p) => p.name === 'Milho'));

  // CSRF: sem JSON é recusado
  const form = await fetch(`${base}/products`, { method: 'POST', headers: { Cookie: jar.a, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'name=x' });
  assert.equal(form.status, 415);

  const created = await call('a', 'POST', '/products', { name: 'Glifosato 480', category: 'Defensivo', subtype: 'Herbicida', unit: 'L', min_stock: '50', active_ingredient: 'Glifosato' });
  assert.equal(created.status, 201);
  const gli = created.data.id;
  assert.equal((await call('a', 'POST', '/products', { name: 'glifosato 480', category: 'Defensivo', unit: 'L' })).status, 409);

  assert.equal((await call('a', 'POST', '/movements', { type: 'entrada', product_id: soja.id, quantity: '1.250,5', date: '2026-11-10' })).status, 201);
  assert.equal((await call('a', 'POST', '/movements', { type: 'entrada', product_id: gli, quantity: '100', date: '2026-11-10', unit_price: '32,90' })).status, 201);
  const tooMuch = await call('a', 'POST', '/movements', { type: 'saida', product_id: gli, quantity: '150', date: '2026-11-11' });
  assert.equal(tooMuch.status, 400);
  assert.match(tooMuch.data.error, /insuficiente/);
  const out = await call('a', 'POST', '/movements', { type: 'saida', product_id: gli, quantity: '60', date: '2026-11-11', field: 'Talhão 2' });
  assert.equal(out.status, 201);

  let list = (await call('a', 'GET', '/products')).data;
  assert.equal(list.find((p) => p.id === gli).stock, 40);
  assert.equal(list.find((p) => p.id === gli).low, true);
  assert.equal(list.find((p) => p.id === soja.id).stock, 1250.5);

  const dash = (await call('a', 'GET', '/dashboard')).data;
  assert.equal(dash.lowStock.length, 1);
  assert.equal(dash.series.length, 2);

  // operador
  assert.equal((await call('a', 'POST', '/users', { username: 'joao', name: 'João', password: 'temp12345' })).status, 201);
  await call('o', 'POST', '/login', { username: 'joao', password: 'temp12345' });
  await call('o', 'POST', '/me/password', { current: 'temp12345', next: 'joao-senha-1' });
  assert.equal((await call('o', 'GET', '/users')).status, 403);
  assert.equal((await call('o', 'POST', `/movements/${out.data.id}/cancel`, { reason: 'x' })).status, 403);
  assert.equal((await call('o', 'POST', '/movements', { type: 'saida', product_id: gli, quantity: '10', date: '2026-11-12' })).status, 201);

  // cancelar a entrada deixaria negativo
  const movs = (await call('a', 'GET', `/movements?product_id=${gli}`)).data;
  const entrada = movs.find((m) => m.type === 'entrada');
  assert.equal((await call('a', 'POST', `/movements/${entrada.id}/cancel`, { reason: 'erro' })).status, 400);
  assert.equal((await call('a', 'POST', `/movements/${out.data.id}/cancel`, { reason: 'lançado errado' })).status, 200);
  list = (await call('a', 'GET', '/products')).data;
  assert.equal(list.find((p) => p.id === gli).stock, 90);
  const withCanceled = (await call('a', 'GET', `/movements?product_id=${gli}&canceled=1`)).data;
  assert.equal(withCanceled.length, 3);

  const csv = await call('a', 'GET', '/movements.csv?canceled=1');
  assert.match(csv.data, /Glifosato 480/);
  assert.equal((await call('a', 'GET', '/backup')).status, 200);
  assert.equal((await call('o', 'GET', '/backup')).status, 403);

  // desativar usuário derruba a sessão
  const joao = (await call('a', 'GET', '/users')).data.find((u) => u.username === 'joao');
  await call('a', 'PUT', `/users/${joao.id}`, { active: false });
  assert.equal((await call('o', 'GET', '/me')).status, 401);
  assert.equal((await call('a', 'POST', '/logout', {})).status, 200);
});
