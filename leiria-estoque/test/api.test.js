// Por padrão roda com SQLite em memória. Com TEST_MYSQL=1 usa o MySQL das variáveis DB_* (banco vazio).
if (!process.env.TEST_MYSQL) {
  process.env.SQLITE_FILE = ':memory:';
  delete process.env.DB_NAME;
}
delete process.env.ANTHROPIC_API_KEY;
process.env.API_RATE_LIMIT = '100000';
const test = require('node:test');
const assert = require('node:assert');
process.env.ADMIN_PASSWORD = 'Leiria@2026'; // usuário admin provisório usado nos testes
const { app, db, setAssistantClient, parseNumber } = require('../server/index');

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
async function newUser(admin, username, roleName, extraRole) {
  const roles = (await call(admin, 'GET', '/roles')).data;
  const role = roles.find((r) => r.name === roleName) || extraRole;
  assert.equal((await call(admin, 'POST', '/users', { username, name: username, password: 'temp12345', role_id: role.id })).status, 201);
  await call(username, 'POST', '/login', { username, password: 'temp12345' });
  assert.equal((await call(username, 'POST', '/me/password', { current: 'temp12345', next: `${username}-senha-1` })).status, 200);
}

test.before(async () => {
  await db.init();
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
test.after(async () => { server.close(); await db.close(); });

test('números no padrão brasileiro', () => {
  assert.equal(parseNumber('12,5'), 12.5);
  assert.equal(parseNumber('1.250'), 1250);
  assert.equal(parseNumber('1.250,75'), 1250.75);
  assert.equal(parseNumber('12.5'), 12.5);
  assert.equal(parseNumber('1.5'), 1.5);
  assert.equal(parseNumber('0.250'), 0.25);
  assert.equal(parseNumber('0,250'), 0.25);
  assert.equal(parseNumber('12.345.678'), 12345678);
  assert.ok(Number.isNaN(parseNumber('abc')));
  assert.ok(Number.isNaN(parseNumber('1e5')));
  assert.ok(Number.isNaN(parseNumber('')));
});

test('fluxo completo', async () => {
  assert.equal((await call('a', 'GET', '/me')).status, 401);
  assert.equal((await call('a', 'POST', '/login', { username: 'admin', password: 'errada' })).status, 401);
  assert.equal((await call('a', 'POST', '/login', { username: 'ninguem', password: 'x' })).status, 401);
  assert.equal((await call('a', 'POST', '/login', { username: 'admin', password: 'Leiria@2026' })).status, 200);

  // senha provisória bloqueia o resto
  const blocked = await call('a', 'GET', '/products');
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.mustChangePassword, true);
  assert.equal((await call('a', 'POST', '/me/password', { current: 'Leiria@2026', next: 'NovaSenha123' })).status, 200);
  const me = (await call('a', 'GET', '/me')).data;
  assert.equal(me.roleName, 'Administrador');
  assert.ok(me.permissions.includes('usuarios.gerenciar'));
  assert.equal(me.ai, false); // sem chave da API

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
  assert.equal((await call('a', 'POST', '/movements', { type: 'entrada', product_id: soja.id, quantity: '1.000', date: '2026-11-11' })).status, 201);
  assert.equal((await call('a', 'POST', '/movements', { type: 'entrada', product_id: gli, quantity: '100', date: '2026-11-10', unit_price: '32,90' })).status, 201);
  assert.equal((await call('a', 'POST', '/movements', { type: 'entrada', product_id: gli, quantity: '1', date: '2099-01-01' })).status, 400);
  const tomorrow = new Date(Date.now() + 864e5).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
  assert.equal((await call('a', 'POST', '/movements', { type: 'entrada', product_id: gli, quantity: '1', date: tomorrow })).status, 400);
  const tooMuch = await call('a', 'POST', '/movements', { type: 'saida', product_id: gli, quantity: '150', date: '2026-11-11' });
  assert.equal(tooMuch.status, 400);
  assert.match(tooMuch.data.error, /insuficiente/);
  const out = await call('a', 'POST', '/movements', { type: 'saida', product_id: gli, quantity: '60', date: '2026-11-11', field: 'Talhão 2' });
  assert.equal(out.status, 201);

  let list = (await call('a', 'GET', '/products')).data;
  assert.equal(list.find((p) => p.id === gli).stock, 40);
  assert.equal(list.find((p) => p.id === gli).low, true);
  assert.equal(list.find((p) => p.id === soja.id).stock, 2250.5);

  const dash = (await call('a', 'GET', '/dashboard')).data;
  assert.equal(dash.lowStock.length, 1);
  assert.equal(dash.series.length, 2);
  assert.equal(dash.series[0].name, 'Soja');

  // operador: registra, mas não cancela nem administra
  await newUser('a', 'joao', 'Operador');
  assert.equal((await call('joao', 'GET', '/users')).status, 403);
  assert.equal((await call('joao', 'POST', `/movements/${out.data.id}/cancel`, { reason: 'x' })).status, 403);
  assert.equal((await call('joao', 'GET', '/movements.csv')).status, 403);
  assert.equal((await call('joao', 'POST', '/movements', { type: 'saida', product_id: gli, quantity: '10', date: '2026-11-12' })).status, 201);
  // operador não vê valores
  const joaoMovs = (await call('joao', 'GET', `/movements?product_id=${gli}`)).data;
  assert.ok(joaoMovs.every((m) => !('unit_price' in m)));

  // consulta: só olha
  await newUser('a', 'ana', 'Consulta');
  assert.equal((await call('ana', 'GET', '/dashboard')).status, 200);
  assert.equal((await call('ana', 'POST', '/movements', { type: 'entrada', product_id: gli, quantity: '1', date: '2026-11-12' })).status, 403);
  assert.equal((await call('ana', 'POST', '/products', { name: 'X', category: 'Outros', unit: 'un' })).status, 403);

  // cargo personalizado limitado a grãos e só a entradas
  const role = await call('a', 'POST', '/roles', {
    name: 'Armazém', description: 'Recebe grãos', permissions: ['estoque.ver', 'mov.entrada', 'historico.ver', 'hackear.tudo'], categories: ['Grão'],
  });
  assert.equal(role.status, 201);
  await newUser('a', 'pedro', 'Armazém');
  const pedroMe = (await call('pedro', 'GET', '/me')).data;
  assert.deepEqual(pedroMe.categories, ['Grão']);
  assert.ok(!pedroMe.permissions.includes('hackear.tudo'));
  const pedroProducts = (await call('pedro', 'GET', '/products')).data;
  assert.deepEqual(pedroProducts.map((p) => p.category), ['Grão', 'Grão']);
  assert.equal((await call('pedro', 'POST', '/movements', { type: 'entrada', product_id: gli, quantity: '1', date: '2026-11-12' })).status, 400);
  assert.equal((await call('pedro', 'POST', '/movements', { type: 'saida', product_id: soja.id, quantity: '1', date: '2026-11-12' })).status, 403);
  assert.equal((await call('pedro', 'POST', '/movements', { type: 'entrada', product_id: soja.id, quantity: '30', date: '2026-11-12' })).status, 201);
  const pedroMovs = (await call('pedro', 'GET', '/movements')).data;
  assert.ok(pedroMovs.length && pedroMovs.every((m) => m.category === 'Grão'));
  assert.equal((await call('pedro', 'GET', '/dashboard')).status, 403);

  // não pode excluir cargo em uso; Administrador é fixo
  const roles = (await call('a', 'GET', '/roles')).data;
  const adminRole = roles.find((r) => r.name === 'Administrador');
  assert.equal((await call('a', 'DELETE', `/roles/${role.data.id}`, {})).status, 400);
  assert.equal((await call('a', 'PUT', `/roles/${adminRole.id}`, { name: 'X', permissions: ['painel.ver'] })).status, 400);
  // não pode tirar o próprio acesso sendo o único administrador
  const meId = (await call('a', 'GET', '/me')).data.id;
  assert.equal((await call('a', 'PUT', `/users/${meId}`, { active: false })).status, 400);
  assert.equal((await call('a', 'PUT', `/users/${meId}`, { role_id: roles.find((r) => r.name === 'Operador').id })).status, 400);

  // cancelar a entrada deixaria negativo
  const movs = (await call('a', 'GET', `/movements?product_id=${gli}`)).data;
  const entrada = movs.find((m) => m.type === 'entrada');
  assert.equal(entrada.unit_price, 32.9);
  assert.equal((await call('a', 'POST', `/movements/${entrada.id}/cancel`, { reason: 'erro' })).status, 400);
  assert.equal((await call('a', 'POST', `/movements/${out.data.id}/cancel`, { reason: 'lançado errado' })).status, 200);
  list = (await call('a', 'GET', '/products')).data;
  assert.equal(list.find((p) => p.id === gli).stock, 90);
  const withCanceled = (await call('a', 'GET', `/movements?product_id=${gli}&canceled=1`)).data;
  assert.equal(withCanceled.length, 3);

  const csv = await call('a', 'GET', '/movements.csv?canceled=1');
  assert.match(csv.data, /Glifosato 480/);
  assert.match(csv.data, /Valor total/);
  assert.equal((await call('a', 'GET', '/backup')).status, 200);
  assert.equal((await call('joao', 'GET', '/backup')).status, 403);

  // registro de atividades
  const auditRows = (await call('a', 'GET', '/audit')).data;
  const actions = auditRows.map((r) => r.action);
  for (const a of ['login', 'login.falhou', 'produto.criado', 'entrada.registrada', 'saida.registrada', 'movimentacao.cancelada', 'cargo.criado', 'usuario.criado', 'backup.baixado']) {
    assert.ok(actions.includes(a), `faltou ${a}`);
  }
  assert.equal((await call('joao', 'GET', '/audit')).status, 403);

  // desativar usuário derruba a sessão
  const joao = (await call('a', 'GET', '/users')).data.find((u) => u.username === 'joao');
  await call('a', 'PUT', `/users/${joao.id}`, { active: false });
  assert.equal((await call('joao', 'GET', '/me')).status, 401);
});

test('assistente de IA (cliente simulado)', async () => {
  assert.equal((await call('a', 'POST', '/ai/chat', { messages: [{ role: 'user', content: 'oi' }] })).status, 503);

  const calls = [];
  const fake = {
    beta: {
      messages: {
        stream(params) {
          calls.push(JSON.parse(JSON.stringify(params)));
          const handlers = {};
          const first = calls.length === 1;
          const message = first
            ? { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'consultar_estoque', input: { busca: 'soja' } }] }
            : { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Você tem **2.250,5 sc** de soja.' }] };
          return {
            on(ev, cb) { handlers[ev] = cb; return this; },
            async finalMessage() {
              if (!first) for (const piece of ['Você tem ', '**2.250,5 sc** de soja.']) handlers.text?.(piece);
              return message;
            },
          };
        },
      },
    },
  };
  setAssistantClient(fake, { webSearch: false });
  assert.equal((await call('a', 'GET', '/me')).data.ai, true);
  const res = await call('a', 'POST', '/ai/chat', { messages: [{ role: 'user', content: 'Quanto tenho de soja?' }] });
  assert.equal(res.status, 200);
  const events = res.data.split('\n\n').filter(Boolean).map((l) => JSON.parse(l.slice(6)));
  const text = events.filter((e) => e.type === 'text').map((e) => e.text).join('');
  assert.equal(text, 'Você tem **2.250,5 sc** de soja.');
  assert.ok(events.some((e) => e.type === 'status'));
  assert.equal(events.at(-1).type, 'done');
  assert.equal(calls[0].model, 'claude-opus-5-5');
  assert.deepEqual(calls[0].output_config, { effort: 'low' });
  assert.equal(calls[0].fallbacks, 'default');
  // a ferramenta devolveu o saldo real para o modelo
  const toolResult = calls[1].messages.at(-1).content[0];
  assert.equal(toolResult.type, 'tool_result');
  const payload = JSON.parse(toolResult.content);
  assert.equal(payload.produtos[0].name, 'Soja');
  assert.equal(payload.produtos[0].stock, 2280.5);

  // cargo limitado a grãos: a IA não enxerga defensivos nem o histórico se não tiver permissão
  calls.length = 0;
  const roles = (await call('a', 'GET', '/roles')).data;
  const armazem = roles.find((r) => r.name === 'Armazém');
  await call('a', 'PUT', `/roles/${armazem.id}`, { name: 'Armazém', permissions: ['estoque.ver', 'mov.entrada', 'ia.usar'], categories: ['Grão'] });
  const r2 = await call('pedro', 'POST', '/ai/chat', { messages: [{ role: 'user', content: 'tudo' }] });
  assert.equal(r2.status, 200);
  assert.deepEqual(calls[0].tools.map((t) => t.name), ['consultar_estoque']);
  const p2 = JSON.parse(calls[1].messages.at(-1).content[0].content);
  assert.ok(p2.produtos.every((p) => p.category === 'Grão'));

  // totais da ferramenta de histórico vêm do banco inteiro, não só da lista
  const { runAiToolForTest } = require('../server/index');
  const adminUser = { permissions: ['historico.ver', 'valores.ver'], categories: null };
  const t = await runAiToolForTest('consultar_movimentacoes', { produto: 'soja', limite: 1 }, adminUser);
  assert.equal(t.lancamentos.length, 1);
  assert.equal(t.total_lancamentos, 3);
  assert.equal(t.totais_por_produto.Soja.entradas, 2280.5);

  // sem permissão de IA
  assert.equal((await call('ana', 'POST', '/ai/chat', { messages: [{ role: 'user', content: 'oi' }] })).status, 200);
  await call('a', 'PUT', `/roles/${roles.find((r) => r.name === 'Consulta').id}`, { name: 'Consulta', permissions: ['painel.ver'] });
  assert.equal((await call('ana', 'POST', '/ai/chat', { messages: [{ role: 'user', content: 'oi' }] })).status, 403);
  // excluir/renomear cargo padrão não volta ao reiniciar
  const consulta = (await call('a', 'GET', '/roles')).data.find((r) => r.name === 'Consulta');
  await call('a', 'PUT', `/roles/${consulta.id}`, { name: 'Somente leitura', permissions: ['painel.ver'] });
  await db.init();
  const names = (await call('a', 'GET', '/roles')).data.map((r) => r.name);
  assert.ok(names.includes('Somente leitura') && !names.includes('Consulta'));
  // pedido mal formado
  assert.equal((await call('a', 'POST', '/ai/chat', { messages: [{ role: 'assistant', content: 'oi' }] })).status, 400);
});

test('código de barras', async () => {
  const r = await call('a', 'POST', '/products', { name: 'Fungicida X', category: 'Defensivo', unit: 'L', barcode: ' 7891234567895 ' });
  assert.equal(r.status, 201);
  assert.equal((await call('a', 'POST', '/products', { name: 'Outro', category: 'Defensivo', unit: 'L', barcode: '7891234567895' })).status, 409);
  assert.equal((await call('a', 'POST', '/products', { name: 'Ruim', category: 'Defensivo', unit: 'L', barcode: '<script>' })).status, 400);
  const found = await call('a', 'GET', '/products/by-barcode/7891234567895');
  assert.equal(found.status, 200);
  assert.equal(found.data.name, 'Fungicida X');
  assert.equal(found.data.barcode, '7891234567895');
  assert.equal((await call('a', 'GET', '/products/by-barcode/0000000000000')).status, 404);
  // cargo limitado a Grão não encontra o defensivo pelo código
  assert.equal((await call('pedro', 'GET', '/products/by-barcode/7891234567895')).status, 404);
  // editar mantendo o mesmo código é permitido; desativar libera o código
  assert.equal((await call('a', 'PUT', `/products/${r.data.id}`, { name: 'Fungicida X', category: 'Defensivo', unit: 'L', barcode: '7891234567895', active: false })).status, 200);
  assert.equal((await call('a', 'POST', '/products', { name: 'Fungicida X2', category: 'Defensivo', unit: 'L', barcode: '7891234567895' })).status, 201);
  // UPC-A (12 dígitos) e o EAN-13 equivalente (0 na frente) são o mesmo produto
  const upc = await call('a', 'POST', '/products', { name: 'Adjuvante importado', category: 'Defensivo', unit: 'L', barcode: '042100005264' });
  assert.equal(upc.status, 201);
  assert.equal((await call('a', 'GET', '/products/by-barcode/042100005264')).data.barcode, '0042100005264');
  assert.equal((await call('a', 'GET', '/products/by-barcode/0042100005264')).data.name, 'Adjuvante importado');
  assert.equal((await call('a', 'POST', '/products', { name: 'Cópia', category: 'Defensivo', unit: 'L', barcode: '0042100005264' })).status, 409);
  // 12 dígitos que não são UPC (dígito verificador não bate) ficam como estão
  const other = await call('a', 'POST', '/products', { name: 'Código interno', category: 'Defensivo', unit: 'L', barcode: '123456789010' });
  assert.equal((await call('a', 'GET', '/products/by-barcode/123456789010')).data.barcode, '123456789010');
  assert.equal(other.status, 201);
});

test('ler embalagem com IA (cliente simulado)', async () => {
  const seen = [];
  let reply = {
    encontrado: true, nome_comercial: 'Fungicida X2', categoria: 'Defensivo', classe: 'Fungicida', principio_ativo: 'Azoxistrobina 200 g/L',
    fabricante: 'Agro SA', unidade: 'L', conteudo_embalagem: '5 L', registro_mapa: '12345', codigo_barras: '7890000000017', observacao: null,
  };
  setAssistantClient({ beta: { messages: { async create(params) { seen.push(params); return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(reply) }] }; } } } }, { webSearch: false });
  const img = `data:image/jpeg;base64,${Buffer.alloc(3000, 7).toString('base64')}`;
  const ok = await call('a', 'POST', '/ai/label', { image: img });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.nome_comercial, 'Fungicida X2');
  assert.equal(ok.data.unidade, 'L');
  assert.equal(ok.data.ja_cadastrado.name, 'Fungicida X2'); // avisa que já existe
  const params = seen[0];
  assert.equal(params.messages[0].content[0].type, 'image');
  assert.equal(params.messages[0].content[0].source.media_type, 'image/jpeg');
  assert.equal(params.output_config.format.type, 'json_schema');
  assert.equal(params.output_config.format.schema.additionalProperties, false);
  // foto inválida, sem permissão, embalagem não reconhecida
  assert.equal((await call('a', 'POST', '/ai/label', { image: 'data:text/html;base64,AAAA' })).status, 400);
  assert.equal((await call('pedro', 'POST', '/ai/label', { image: img })).status, 403);
  reply = { ...Object.fromEntries(Object.keys(reply).map((k) => [k, null])), encontrado: false, observacao: 'Foto de um trator.' };
  const bad = await call('a', 'POST', '/ai/label', { image: img });
  assert.equal(bad.status, 422);
  assert.match(bad.data.error, /trator/);
  // foto grande passa pelo limite de 8 MB desta rota (e não pelo de 200 KB das outras)
  const big = `data:image/jpeg;base64,${Buffer.alloc(1_500_000, 1).toString('base64')}`;
  reply.encontrado = true; reply.nome_comercial = 'Y';
  assert.equal((await call('a', 'POST', '/ai/label', { image: big })).status, 200);
  assert.equal((await call('a', 'POST', '/products', { name: 'x'.repeat(300_000), category: 'Outros', unit: 'un' })).status, 413);
});

test('envio repetido não duplica lançamento', async () => {
  const p = (await call('a', 'POST', '/products', { name: 'Adubo Repetido', category: 'Fertilizante', unit: 'kg' })).data.id;
  const body = { type: 'entrada', product_id: p, quantity: '100', date: '2026-01-10', client_ref: 'ref-teste-0001' };
  const first = await call('a', 'POST', '/movements', body);
  assert.equal(first.status, 201);
  const again = await call('a', 'POST', '/movements', body);
  assert.equal(again.status, 200);
  assert.equal(again.data.duplicate, true);
  assert.equal(again.data.id, first.data.id);
  // vários reenvios simultâneos: só um lançamento
  const burst = await Promise.all(Array.from({ length: 6 }, () => call('a', 'POST', '/movements', { ...body, client_ref: 'ref-teste-0002' })));
  assert.equal(new Set(burst.map((r) => r.data.id)).size, 1);
  assert.equal(burst.filter((r) => r.status === 201).length, 1);
  const stock = (await call('a', 'GET', '/products')).data.find((x) => x.id === p).stock;
  assert.equal(stock, 200);
  // referência inválida é ignorada (lança normalmente, sem deduplicar)
  assert.equal((await call('a', 'POST', '/movements', { ...body, client_ref: 'x' })).status, 201);
  assert.equal((await call('a', 'POST', '/movements', { ...body, client_ref: 'x' })).status, 201);
});

test('consistência: estoque sempre bate com a soma e nunca fica negativo', async () => {
  const ids = [];
  for (const [name, unit] of [['Teste Litros', 'L'], ['Teste Sacas', 'sc'], ['Teste Gramas', 'g']]) {
    ids.push((await call('a', 'POST', '/products', { name, category: 'Outros', unit })).data.id);
  }
  // gerador determinístico, para o teste ser repetível
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const expected = new Map(ids.map((id) => [id, 0]));
  const live = []; // movimentações ativas: { id, product, type, qty }
  const fmtBR = (n) => n.toFixed(3).replace('.', ',');
  let rejected = 0;
  for (let i = 0; i < 400; i++) {
    const product = ids[Math.floor(rnd() * ids.length)];
    const action = rnd();
    if (action < 0.15 && live.length) {
      const k = Math.floor(rnd() * live.length);
      const m = live[k];
      const r = await call('a', 'POST', `/movements/${m.id}/cancel`, { reason: 'teste' });
      const delta = m.type === 'entrada' ? -m.qty : m.qty;
      const ok = Math.round((expected.get(m.product) + delta) * 1000) >= 0;
      assert.equal(r.status, ok ? 200 : 400, `cancelamento ${m.id}`);
      if (ok) { expected.set(m.product, Math.round((expected.get(m.product) + delta) * 1000) / 1000); live.splice(k, 1); } else rejected++;
    } else {
      const type = action < 0.55 ? 'entrada' : 'saida';
      const qty = Math.round(rnd() * 50000) / 1000 + 0.001; // até 50 com 3 casas
      const r = await call('a', 'POST', '/movements', { type, product_id: product, quantity: fmtBR(qty), date: '2026-06-15' });
      const after = Math.round((expected.get(product) + (type === 'entrada' ? qty : -qty)) * 1000) / 1000;
      assert.equal(r.status, after >= 0 ? 201 : 400, `${type} ${qty}`);
      if (after >= 0) { expected.set(product, after); live.push({ id: r.data.id, product, type, qty: Math.round(qty * 1000) / 1000 }); } else rejected++;
    }
  }
  assert.ok(rejected > 0, 'o teste deve exercitar recusas');
  const list = (await call('a', 'GET', '/products')).data;
  for (const id of ids) {
    const p = list.find((x) => x.id === id);
    assert.equal(p.stock, expected.get(id), `estoque de ${p.name}`);
    assert.ok(p.stock >= 0);
    assert.equal(Math.round((p.entradas - p.saidas) * 1000) / 1000, p.stock);
  }
});

test('rastreio: quem alterou estoque e produtos', async () => {
  const created = await call('a', 'POST', '/products', { name: 'Inseticida Rastreio', category: 'Defensivo', subtype: 'Inseticida', unit: 'L', manufacturer: 'Fab A' });
  const id = created.data.id;
  assert.equal((await call('a', 'PUT', `/products/${id}`, { name: 'Inseticida Rastreio', category: 'Defensivo', subtype: 'Acaricida', unit: 'L', manufacturer: 'Fab B', min_stock: '12,5' })).status, 200);
  const mov = await call('a', 'POST', '/movements', { type: 'entrada', product_id: id, quantity: '40', date: '2026-02-01', invoice: 'NF-778', counterpart: 'Revenda Z' });
  assert.equal((await call('a', 'POST', `/movements/${mov.data.id}/cancel`, { reason: 'lançado em duplicidade' })).status, 200);

  const rows = (await call('a', 'GET', `/audit?product_id=${id}`)).data;
  assert.deepEqual(rows.map((r) => r.action), ['movimentacao.cancelada', 'entrada.registrada', 'produto.editado', 'produto.criado']);
  assert.ok(rows.every((r) => r.user_name && r.product_name === 'Inseticida Rastreio'));
  const edit = rows.find((r) => r.action === 'produto.editado').details;
  assert.match(edit, /tipo\/classe: "Inseticida" → "Acaricida"/);
  assert.match(edit, /fabricante: "Fab A" → "Fab B"/);
  assert.match(edit, /estoque mínimo: 0 → 12,5/);
  assert.match(rows.find((r) => r.action === 'entrada.registrada').details, /, NF-778\)/); // sem repetir "NF"
  assert.match(rows[0].details, /Motivo: lançado em duplicidade/);

  // grupos e busca
  const estoque = (await call('a', 'GET', `/audit?action=estoque&product_id=${id}`)).data;
  assert.deepEqual(estoque.map((r) => r.action), ['movimentacao.cancelada', 'entrada.registrada']);
  assert.equal((await call('a', 'GET', '/audit?q=NF-778')).data.length, 1);
  // planilha
  const csv = await fetch(`${base}/audit.csv?product_id=${id}`, { headers: { Cookie: jar.a } });
  assert.equal(csv.status, 200);
  const text = await csv.text();
  assert.match(text, /Inseticida Rastreio/);
  assert.equal(text.trim().split('\r\n').length, 5);
  // sem permissão de auditoria: bloqueado
  assert.equal((await call('pedro', 'GET', '/audit')).status, 403);
  assert.equal((await call('pedro', 'GET', '/audit.csv')).status, 403);
});


test('admin master e correções da revisão', async () => {
  // Admin master entra com "Leiria" (maiúscula ou não), sem troca obrigatória de senha.
  const login = await call('m', 'POST', '/login', { username: 'Leiria', password: 'leiria123' });
  assert.equal(login.status, 200);
  const me = (await call('m', 'GET', '/me')).data;
  assert.equal(me.mustChangePassword, false);
  assert.ok(me.permissions.includes('usuarios.gerenciar'));
  const users = (await call('a', 'GET', '/users')).data;
  const master = users.find((u) => u.username === 'leiria');
  assert.equal(master.is_master, true);
  // Outro administrador não mexe no master; o master não pode ser bloqueado nem rebaixado.
  assert.equal((await call('a', 'PUT', `/users/${master.id}`, { active: false })).status, 403);
  assert.equal((await call('a', 'PUT', `/users/${master.id}`, { password: 'trocada123' })).status, 403);
  assert.equal((await call('m', 'PUT', `/users/${master.id}`, { active: false })).status, 400);
  const oper = (await call('m', 'GET', '/roles')).data.find((r) => r.name === 'Operador');
  assert.equal((await call('m', 'PUT', `/users/${master.id}`, { role_id: oper.id })).status, 400);
  assert.equal((await call('m', 'PUT', `/users/${master.id}`, { name: 'Dono Leiria' })).status, 200);
  // Datas que não existem são recusadas.
  const prod = (await call('m', 'POST', '/products', { name: 'Teste revisão', category: 'Defensivo', unit: 'L' })).data.id;
  for (const date of ['2026-02-30', '2026-04-31', '2026-13-01', '1999-12-31']) {
    assert.equal((await call('m', 'POST', '/movements', { type: 'entrada', product_id: prod, quantity: '1', date })).status, 400, date);
  }
  // Quantidade que vira zero ao arredondar é recusada.
  assert.equal((await call('m', 'POST', '/movements', { type: 'entrada', product_id: prod, quantity: '0,0004', date: '2026-02-28' })).status, 400);
  // Totais do período calculados no servidor sobre tudo (mesmo além do limite da lista).
  for (let i = 0; i < 5; i++) await call('m', 'POST', '/movements', { type: 'entrada', product_id: prod, quantity: '10', date: '2026-03-02' });
  await call('m', 'POST', '/movements', { type: 'saida', product_id: prod, quantity: '7,5', date: '2026-03-03' });
  const sum = (await call('m', 'GET', `/movements/summary?product_id=${prod}&from=2026-03-01&to=2026-03-31`)).data;
  assert.deepEqual([sum.total, sum.entradas, sum.saidas, sum.products[0].entradas, sum.products[0].saidas], [6, 5, 1, 50, 7.5]);
  assert.equal((await call('m', 'GET', `/movements?limit=2&product_id=${prod}`)).data.length, 2);
});
