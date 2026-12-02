'use strict';

// ---------- utilidades ----------
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n, max = 3) => Number(n || 0).toLocaleString('pt-BR', { maximumFractionDigits: max });
const money = (n) => (n == null ? '—' : Number(n).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
const fmtDate = (s) => (s ? s.slice(0, 10).split('-').reverse().join('/') : '—');
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const UNIT_LABEL = { L: 'L', mL: 'mL', kg: 'kg', g: 'g', sc: 'sc', t: 't', un: 'un' };
const UNIT_NAME = { L: 'Litros (L)', mL: 'Mililitros (mL)', kg: 'Quilos (kg)', g: 'Gramas (g)', sc: 'Sacas de 60 kg (sc)', t: 'Toneladas (t)', un: 'Unidades (un)' };
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

const state = { me: null, products: [] };

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  let data = null;
  try { data = await res.json(); } catch { /* sem corpo */ }
  if (res.status === 401 && path !== '/login') { showLogin(); throw new Error('Sessão expirada. Entre novamente.'); }
  if (res.status === 403 && data?.mustChangePassword) { openPassword(true); throw new Error(data.error); }
  if (!res.ok) throw new Error(data?.error || 'Erro de comunicação com o servidor.');
  return data;
}

let toastTimer;
function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = isError ? 'error' : '';
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, isError ? 5000 : 2800);
}

function formError(form, msg) {
  const el = form.querySelector('.form-error');
  el.textContent = msg || '';
  el.hidden = !msg;
}

async function submitting(form, fn) {
  const btn = form.querySelector('button[type=submit]');
  btn.disabled = true;
  formError(form, '');
  try { await fn(); } catch (e) { formError(form, e.message); } finally { btn.disabled = false; }
}

// ---------- login / sessão ----------
function showLogin() {
  $('#app-view').hidden = true;
  $('#login-view').hidden = false;
  state.me = null;
  setTimeout(() => $('#login-form [name=username]').focus(), 0);
}

async function boot() {
  try {
    state.me = await api('/me');
  } catch { return; }
  $('#login-view').hidden = true;
  $('#app-view').hidden = false;
  $('#user-name').textContent = state.me.name;
  document.body.classList.toggle('is-admin', state.me.role === 'admin');
  if (state.me.mustChangePassword) { openPassword(true); return; }
  route();
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const err = $('#login-error');
  err.hidden = true;
  const btn = f.querySelector('button');
  btn.disabled = true;
  try {
    await api('/login', { method: 'POST', body: { username: f.username.value, password: f.password.value } });
    f.reset();
    await boot();
  } catch (ex) {
    err.textContent = ex.message;
    err.hidden = false;
  } finally { btn.disabled = false; }
});

async function logout() {
  try { await api('/logout', { method: 'POST', body: {} }); } catch { /* ignora */ }
  location.hash = '';
  showLogin();
}
$('#btn-logout').addEventListener('click', logout);
$('#btn-password').addEventListener('click', () => openPassword(false));

// ---------- trocar senha ----------
function openPassword(forced) {
  const d = $('#dlg-password');
  const f = $('#password-form');
  f.reset();
  formError(f, '');
  $('#password-forced').hidden = !forced;
  $('#password-cancel').hidden = forced;
  d.dataset.forced = forced ? '1' : '';
  if (!d.open) d.showModal();
}
$('#dlg-password').addEventListener('cancel', (e) => { if (e.target.dataset.forced) e.preventDefault(); });
$('#password-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target;
  if (e.submitter && e.submitter.value === 'cancel') { $('#dlg-password').close(); return; }
  if (f.next.value !== f.confirm.value) { formError(f, 'As senhas novas não conferem.'); return; }
  submitting(f, async () => {
    await api('/me/password', { method: 'POST', body: { current: f.current.value, next: f.next.value } });
    const d = $('#dlg-password');
    const wasForced = d.dataset.forced;
    d.dataset.forced = '';
    d.close();
    toast('Senha alterada.');
    if (wasForced) boot();
  });
});

// ---------- roteamento ----------
const routes = { painel: renderDashboard, movimentar: renderMovement, estoque: renderStock, historico: renderHistory, usuarios: renderUsers };
function route() {
  if (!state.me) return;
  const [name, query] = (location.hash.replace(/^#\/?/, '') || 'painel').split('?');
  const key = routes[name] && (name !== 'usuarios' || state.me.role === 'admin') ? name : 'painel';
  document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === key));
  const params = new URLSearchParams(query || '');
  const main = $('#main');
  main.innerHTML = '<p class="muted">Carregando…</p>';
  routes[key](main, params).catch((e) => { main.innerHTML = `<div class="card"><p class="form-error">${esc(e.message)}</p></div>`; });
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);

function mobileUserBar() {
  return `<div class="mobile-user"><span>${esc(state.me.name)}</span><button class="link" data-act="pwd">Trocar senha</button><button class="link" data-act="logout">Sair</button></div>`;
}
document.addEventListener('click', (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'pwd') openPassword(false);
  if (act === 'logout') logout();
});

async function loadProducts(all = false) {
  const list = await api(`/products${all ? '?all=1' : ''}`);
  if (!all) state.products = list;
  return list;
}

// ---------- painel ----------
async function renderDashboard(main) {
  const d = await api('/dashboard');
  state.products = d.products;
  const grains = d.grains.map((g) => `
    <div class="kpi">
      <div class="label">${esc(g.name)} em estoque</div>
      <div class="value">${fmt(g.stock, 1)}<small>${esc(UNIT_LABEL[g.unit] || g.unit)}</small></div>
      <div class="sub">${g.unit === 'sc' ? `≈ ${fmt(g.stock * 0.06, 1)} t · ` : ''}últ. mov. ${fmtDate(g.lastDate)}</div>
    </div>`).join('');

  const defensivos = d.products.filter((p) => p.category === 'Defensivo');
  const others = d.products.filter((p) => !['Defensivo', 'Grão'].includes(p.category));

  main.innerHTML = `
    ${mobileUserBar()}
    <div class="page-head">
      <div><h1>Painel</h1><p class="muted">Situação do estoque em ${fmtDate(today())}</p></div>
      <div><a class="btn primary" href="#/movimentar?tipo=entrada">+ Entrada</a> <a class="btn" href="#/movimentar?tipo=saida">− Saída</a></div>
    </div>
    <div class="kpis">
      ${grains}
      <div class="kpi"><div class="label">Defensivos cadastrados</div><div class="value">${d.counts.defensivos}</div><div class="sub">${d.counts.products} produtos no total</div></div>
      <div class="kpi ${d.lowStock.length ? 'warn' : ''}"><div class="label">Estoque baixo</div><div class="value">${d.lowStock.length}</div><div class="sub">${d.lowStock.length ? 'precisam de reposição' : 'tudo acima do mínimo'}</div></div>
      <div class="kpi"><div class="label">Últimos 30 dias</div><div class="value">${d.counts.entradas30 + d.counts.saidas30}</div><div class="sub">${d.counts.entradas30} entradas · ${d.counts.saidas30} saídas</div></div>
    </div>

    <div class="cards">
      <div class="card">
        <div class="card-head"><h2>Grãos — entradas × saídas (sacas)</h2></div>
        <div class="legend"><span><i class="in"></i>Entradas</span><span><i class="out"></i>Saídas</span></div>
        ${d.series.length ? d.series.map((s) => `<div class="chart"><div class="chart-title">${esc(s.name)}</div>${barChart(s.months)}</div>`).join('') : '<p class="empty">Nenhum grão em sacas cadastrado.</p>'}
      </div>
      <div class="card">
        <div class="card-head"><h2>Alertas de estoque baixo</h2></div>
        ${d.lowStock.length ? `<div class="table-wrap"><table><thead><tr><th>Produto</th><th class="num">Estoque</th><th class="num">Mínimo</th></tr></thead><tbody>
          ${d.lowStock.map((p) => `<tr><td>${esc(p.name)}<div class="small muted">${esc(p.category)}</div></td><td class="num"><span class="tag low">${fmt(p.stock)} ${esc(p.unit)}</span></td><td class="num">${fmt(p.min_stock)} ${esc(p.unit)}</td></tr>`).join('')}
        </tbody></table></div>` : '<p class="empty">Nenhum produto abaixo do mínimo. ✓</p>'}
      </div>
    </div>

    <div class="card">
      <div class="card-head"><h2>Defensivos em estoque</h2><a href="#/estoque?cat=Defensivo" class="small">Ver todos</a></div>
      ${stockTable(defensivos, 'Nenhum defensivo cadastrado ainda. Cadastre em Estoque → Novo produto.')}
    </div>
    ${others.length ? `<div class="card"><div class="card-head"><h2>Outros insumos</h2></div>${stockTable(others)}</div>` : ''}

    <div class="card">
      <div class="card-head"><h2>Últimas movimentações</h2><a href="#/historico" class="small">Ver histórico</a></div>
      ${movementTable(d.recent, { compact: true })}
    </div>`;
}

function stockTable(list, emptyMsg = 'Nenhum produto.') {
  if (!list.length) return `<p class="empty">${esc(emptyMsg)}</p>`;
  return `<div class="table-wrap"><table><thead><tr><th>Produto</th><th>Tipo</th><th class="num">Estoque</th><th class="num">Mínimo</th></tr></thead><tbody>
    ${list.map((p) => `<tr>
      <td><a href="#/historico?produto=${p.id}">${esc(p.name)}</a>${p.active_ingredient ? `<div class="small muted">${esc(p.active_ingredient)}</div>` : ''}</td>
      <td>${esc(p.subtype || '—')}</td>
      <td class="num">${p.low ? `<span class="tag low">${fmt(p.stock)} ${esc(p.unit)}</span>` : `<strong>${fmt(p.stock)}</strong> ${esc(p.unit)}`}</td>
      <td class="num muted">${p.min_stock ? `${fmt(p.min_stock)} ${esc(p.unit)}` : '—'}</td>
    </tr>`).join('')}
  </tbody></table></div>`;
}

function barChart(months) {
  const W = 520; const H = 170; const padL = 44; const padB = 22; const padT = 8;
  const max = Math.max(1, ...months.flatMap((m) => [m.entradas, m.saidas]));
  const nice = niceMax(max);
  const plotH = H - padB - padT;
  const groupW = (W - padL) / months.length;
  const barW = Math.min(22, groupW / 3);
  const y = (v) => padT + plotH - (v / nice) * plotH;
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Gráfico de entradas e saídas por mês">`;
  for (let i = 0; i <= 4; i++) {
    const v = (nice / 4) * i;
    svg += `<line class="axis" x1="${padL}" x2="${W}" y1="${y(v)}" y2="${y(v)}" stroke-width="1"/>`;
    svg += `<text x="${padL - 6}" y="${y(v) + 4}" text-anchor="end">${fmt(v, 0)}</text>`;
  }
  months.forEach((m, i) => {
    const cx = padL + groupW * i + groupW / 2;
    const [yy, mm] = m.month.split('-');
    const hIn = plotH - (y(m.entradas) - padT);
    const hOut = plotH - (y(m.saidas) - padT);
    svg += `<rect class="bar-in" x="${cx - barW - 1}" y="${y(m.entradas)}" width="${barW}" height="${Math.max(0, hIn)}" rx="2"><title>Entradas ${MONTHS[mm - 1]}/${yy}: ${fmt(m.entradas)} sc</title></rect>`;
    svg += `<rect class="bar-out" x="${cx + 1}" y="${y(m.saidas)}" width="${barW}" height="${Math.max(0, hOut)}" rx="2"><title>Saídas ${MONTHS[mm - 1]}/${yy}: ${fmt(m.saidas)} sc</title></rect>`;
    svg += `<text x="${cx}" y="${H - 6}" text-anchor="middle">${MONTHS[mm - 1]}/${yy.slice(2)}</text>`;
  });
  return `${svg}</svg>`;
}
function niceMax(v) {
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

// ---------- movimentar ----------
async function renderMovement(main, params) {
  await loadProducts();
  let type = params.get('tipo') === 'saida' ? 'saida' : 'entrada';
  const preselect = params.get('produto');
  const cats = [...new Set(state.products.map((p) => p.category))];
  const options = cats.map((c) => `<optgroup label="${esc(c)}">${state.products.filter((p) => p.category === c)
    .map((p) => `<option value="${p.id}">${esc(p.name)}${p.subtype ? ` — ${esc(p.subtype)}` : ''}</option>`).join('')}</optgroup>`).join('');

  main.innerHTML = `
    ${mobileUserBar()}
    <div class="page-head"><div><h1>Registrar movimentação</h1><p class="muted">Entrada (compra, colheita) ou saída (aplicação, venda, consumo).</p></div></div>
    <form id="mov-form" class="card form-max" autocomplete="off">
      <div class="type-switch">
        <button type="button" data-type="entrada" class="entrada">↓ Entrada</button>
        <button type="button" data-type="saida" class="saida">↑ Saída</button>
      </div>
      <label>Produto *
        <select name="product_id" required><option value="">Selecione…</option>${options}</select>
      </label>
      <div id="stock-hint" class="stock-hint" hidden></div>
      <div class="grid2">
        <label>Quantidade *<div class="qty-wrap"><input name="quantity" inputmode="decimal" required placeholder="0"><span class="unit" id="qty-unit"></span></div></label>
        <label>Data *<input name="date" type="date" required value="${today()}" max="${today()}"></label>
        <label><span id="cp-label">Fornecedor</span><input name="counterpart" maxlength="150"></label>
        <label id="field-wrap">Talhão / área<input name="field" maxlength="100" placeholder="Ex.: Talhão 3"></label>
        <label>Nota fiscal<input name="invoice" maxlength="80"></label>
        <label>Lote<input name="lot" maxlength="80"></label>
        <label>Valor unitário (R$)<input name="unit_price" inputmode="decimal" placeholder="opcional"></label>
        <label class="span2">Observações<textarea name="notes" rows="2" maxlength="2000"></textarea></label>
      </div>
      <p class="form-error" hidden></p>
      <div class="actions"><a class="btn" href="#/estoque">Cadastrar novo produto</a><button class="btn primary" type="submit">Registrar</button></div>
    </form>`;

  const form = $('#mov-form');
  const setType = (t) => {
    type = t;
    form.querySelectorAll('.type-switch button').forEach((b) => b.classList.toggle('on', b.dataset.type === t));
    $('#cp-label').textContent = t === 'entrada' ? 'Fornecedor / origem' : 'Destino / comprador';
    form.counterpart.placeholder = t === 'entrada' ? 'Ex.: Revenda X, Colheita própria' : 'Ex.: Trading Y, Aplicação';
    $('#field-wrap').hidden = t === 'entrada';
    form.querySelector('button[type=submit]').textContent = t === 'entrada' ? 'Registrar entrada' : 'Registrar saída';
    updateHint();
  };
  const updateHint = () => {
    const p = state.products.find((x) => String(x.id) === form.product_id.value);
    $('#qty-unit').textContent = p ? UNIT_LABEL[p.unit] || p.unit : '';
    const h = $('#stock-hint');
    if (!p) { h.hidden = true; return; }
    h.hidden = false;
    h.innerHTML = `Estoque atual: <strong>${fmt(p.stock)} ${esc(p.unit)}</strong>${p.low ? ' <span class="tag low">abaixo do mínimo</span>' : ''}`;
  };
  form.querySelectorAll('.type-switch button').forEach((b) => b.addEventListener('click', () => setType(b.dataset.type)));
  form.product_id.addEventListener('change', updateHint);
  if (preselect) form.product_id.value = preselect;
  setType(type);

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(form));
    body.type = type;
    if (type === 'entrada') body.field = '';
    submitting(form, async () => {
      await api('/movements', { method: 'POST', body });
      const p = state.products.find((x) => String(x.id) === body.product_id);
      toast(`${type === 'entrada' ? 'Entrada' : 'Saída'} de ${body.quantity} ${p?.unit || ''} de ${p?.name || 'produto'} registrada.`);
      await loadProducts();
      const keepDate = form.date.value;
      const keepProduct = form.product_id.value;
      form.reset();
      form.date.value = keepDate;
      form.product_id.value = keepProduct;
      updateHint();
      form.quantity.focus();
    });
  });
}

// ---------- estoque / produtos ----------
async function renderStock(main, params) {
  const all = await loadProducts(true);
  state.products = all.filter((p) => p.active);
  const catFilter = params.get('cat') || '';
  main.innerHTML = `
    ${mobileUserBar()}
    <div class="page-head">
      <div><h1>Estoque</h1><p class="muted">Produtos cadastrados e saldo atual.</p></div>
      <button class="btn primary" id="btn-new-product">+ Novo produto</button>
    </div>
    <div class="card">
      <div class="filters">
        <label>Buscar<input id="f-search" type="search" placeholder="Nome, princípio ativo, fabricante…"></label>
        <label>Categoria<select id="f-cat"><option value="">Todas</option>${state.me.categories.map((c) => `<option ${c === catFilter ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
        <label class="check"><input type="checkbox" id="f-low"> Só estoque baixo</label>
        <label class="check"><input type="checkbox" id="f-inactive"> Mostrar inativos</label>
      </div>
      <div id="stock-list"></div>
    </div>`;

  const draw = () => {
    const q = $('#f-search').value.trim().toLowerCase();
    const cat = $('#f-cat').value;
    const low = $('#f-low').checked;
    const inactive = $('#f-inactive').checked;
    const list = all.filter((p) => (inactive || p.active)
      && (!cat || p.category === cat)
      && (!low || p.low)
      && (!q || [p.name, p.subtype, p.active_ingredient, p.manufacturer].some((v) => (v || '').toLowerCase().includes(q))));
    $('#stock-list').innerHTML = list.length ? `<div class="table-wrap"><table>
      <thead><tr><th>Produto</th><th>Categoria</th><th class="num">Estoque</th><th class="num">Mínimo</th><th class="num">Entradas</th><th class="num">Saídas</th><th></th></tr></thead>
      <tbody>${list.map((p) => `<tr>
        <td><strong>${esc(p.name)}</strong>${!p.active ? ' <span class="tag off">inativo</span>' : ''}
          <div class="small muted">${esc([p.subtype, p.active_ingredient, p.manufacturer].filter(Boolean).join(' · '))}</div></td>
        <td><span class="tag cat">${esc(p.category)}</span></td>
        <td class="num">${p.low ? `<span class="tag low">${fmt(p.stock)} ${esc(p.unit)}</span>` : `<strong>${fmt(p.stock)}</strong> ${esc(p.unit)}`}</td>
        <td class="num muted">${p.min_stock ? fmt(p.min_stock) : '—'}</td>
        <td class="num muted">${fmt(p.entradas)}</td>
        <td class="num muted">${fmt(p.saidas)}</td>
        <td class="num">
          ${p.active ? `<a class="btn small" href="#/movimentar?produto=${p.id}">Movimentar</a>` : ''}
          <a class="btn small" href="#/historico?produto=${p.id}">Histórico</a>
          <button class="btn small" data-edit="${p.id}">Editar</button>
        </td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">Nenhum produto encontrado.</p>';
  };
  ['#f-search', '#f-cat', '#f-low', '#f-inactive'].forEach((s) => $(s).addEventListener('input', draw));
  draw();
  $('#btn-new-product').addEventListener('click', () => openProduct(null));
  $('#stock-list').addEventListener('click', (e) => {
    const id = e.target.closest('[data-edit]')?.dataset.edit;
    if (id) openProduct(all.find((p) => String(p.id) === id));
  });
}

function openProduct(p) {
  const d = $('#dlg-product');
  const f = $('#product-form');
  f.reset();
  formError(f, '');
  f.category.innerHTML = state.me.categories.map((c) => `<option>${esc(c)}</option>`).join('');
  f.unit.innerHTML = state.me.units.map((u) => `<option value="${u}">${esc(UNIT_NAME[u] || u)}</option>`).join('');
  $('#product-title').textContent = p ? 'Editar produto' : 'Novo produto';
  $('#product-active-wrap').hidden = !p;
  f.dataset.id = p ? p.id : '';
  if (p) {
    ['name', 'category', 'subtype', 'unit', 'active_ingredient', 'manufacturer', 'notes'].forEach((k) => { f[k].value = p[k] || ''; });
    f.min_stock.value = p.min_stock ? String(p.min_stock).replace('.', ',') : '';
    f.active.checked = p.active;
  } else {
    f.category.value = 'Defensivo';
    f.unit.value = 'L';
  }
  const toggle = () => f.querySelectorAll('.defensivo-only').forEach((el) => { el.hidden = f.category.value !== 'Defensivo'; });
  f.category.onchange = () => {
    toggle();
    if (!p && f.category.value === 'Grão') f.unit.value = 'sc';
  };
  toggle();
  d.showModal();
  f.name.focus();
}
$('#product-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target;
  if (e.submitter && e.submitter.value === 'cancel') { $('#dlg-product').close(); return; }
  const body = Object.fromEntries(new FormData(f));
  const id = f.dataset.id;
  if (id) body.active = f.active.checked;
  submitting(f, async () => {
    await api(id ? `/products/${id}` : '/products', { method: id ? 'PUT' : 'POST', body });
    $('#dlg-product').close();
    toast(id ? 'Produto atualizado.' : 'Produto cadastrado.');
    route();
  });
});

// ---------- histórico ----------
async function renderHistory(main, params) {
  const products = await loadProducts(true);
  const first = new Date();
  first.setMonth(first.getMonth() - 3);
  const defFrom = params.get('produto') ? '' : first.toISOString().slice(0, 10);
  main.innerHTML = `
    ${mobileUserBar()}
    <div class="page-head">
      <div><h1>Histórico</h1><p class="muted">Todas as entradas e saídas registradas.</p></div>
      <div><a class="btn" id="btn-csv" href="#">Exportar planilha (CSV)</a> <a class="btn admin-only" href="/api/backup" download>Backup completo</a></div>
    </div>
    <div class="card">
      <form class="filters" id="hist-filters">
        <label>Produto<select name="product_id"><option value="">Todos</option>${products.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>
        <label>Categoria<select name="category"><option value="">Todas</option>${state.me.categories.map((c) => `<option>${esc(c)}</option>`).join('')}</select></label>
        <label>Tipo<select name="type"><option value="">Entradas e saídas</option><option value="entrada">Entradas</option><option value="saida">Saídas</option></select></label>
        <label>De<input type="date" name="from" value="${defFrom}"></label>
        <label>Até<input type="date" name="to"></label>
        <label class="check"><input type="checkbox" name="canceled" value="1"> Incluir canceladas</label>
      </form>
      <div id="hist-summary" class="small muted"></div>
      <div id="hist-list"></div>
    </div>`;
  const form = $('#hist-filters');
  if (params.get('produto')) form.product_id.value = params.get('produto');
  const qs = () => {
    const p = new URLSearchParams();
    for (const [k, v] of new FormData(form)) if (v) p.set(k, v);
    return p.toString();
  };
  const draw = async () => {
    const rows = await api(`/movements?limit=1000&${qs()}`);
    $('#hist-list').innerHTML = movementTable(rows, { cancel: state.me.role === 'admin' });
    const pid = form.product_id.value;
    const p = products.find((x) => String(x.id) === pid);
    if (p) {
      const live = rows.filter((r) => !r.canceled);
      const sum = (t) => live.filter((r) => r.type === t).reduce((a, r) => a + Number(r.quantity), 0);
      $('#hist-summary').innerHTML = `<p>${esc(p.name)} — no período: entradas <strong>${fmt(sum('entrada'))} ${esc(p.unit)}</strong>, saídas <strong>${fmt(sum('saida'))} ${esc(p.unit)}</strong>. Estoque atual: <strong>${fmt(p.stock)} ${esc(p.unit)}</strong>.</p>`;
    } else {
      $('#hist-summary').innerHTML = rows.length >= 1000 ? '<p>Mostrando as 1000 mais recentes. Use os filtros ou exporte a planilha para ver tudo.</p>' : '';
    }
    $('#btn-csv').href = `/api/movements.csv?${qs()}`;
  };
  form.addEventListener('change', () => draw().catch((e) => toast(e.message, true)));
  $('#hist-list').addEventListener('click', (e) => {
    const id = e.target.closest('[data-cancel]')?.dataset.cancel;
    if (id) openCancel(id, e.target.closest('tr').dataset.desc, draw);
  });
  await draw();
}

function movementTable(rows, { compact = false, cancel = false } = {}) {
  if (!rows.length) return '<p class="empty">Nenhuma movimentação encontrada.</p>';
  return `<div class="table-wrap"><table>
    <thead><tr><th>Data</th><th>Tipo</th><th>Produto</th><th class="num">Quantidade</th>${compact ? '' : '<th>Origem / destino</th><th>NF / lote</th><th class="num">Valor unit.</th>'}<th>Por</th>${cancel ? '<th></th>' : ''}</tr></thead>
    <tbody>${rows.map((r) => {
      const desc = `${r.type === 'entrada' ? 'Entrada' : 'Saída'} de ${fmt(r.quantity)} ${r.unit} de ${r.product_name} em ${fmtDate(r.date)}`;
      return `<tr class="${r.canceled ? 'is-canceled' : ''}" data-desc="${esc(desc)}">
      <td>${fmtDate(r.date)}</td>
      <td class="keep"><span class="tag ${r.type}">${r.type === 'entrada' ? 'Entrada' : 'Saída'}</span>${r.canceled ? `<div class="small" title="${esc(r.cancel_reason)}">cancelada por ${esc(r.canceled_by_name)}: ${esc(r.cancel_reason)}</div>` : ''}</td>
      <td>${esc(r.product_name)}${r.notes && !compact ? `<div class="small muted">${esc(r.notes)}</div>` : ''}</td>
      <td class="num"><strong>${r.type === 'saida' ? '−' : '+'}${fmt(r.quantity)}</strong> ${esc(r.unit)}</td>
      ${compact ? '' : `<td>${esc(r.counterpart || '—')}${r.field ? `<div class="small muted">${esc(r.field)}</div>` : ''}</td>
      <td>${esc(r.invoice || '—')}${r.lot ? `<div class="small muted">lote ${esc(r.lot)}</div>` : ''}</td>
      <td class="num">${money(r.unit_price)}</td>`}
      <td class="small muted">${esc(r.user_name)}</td>
      ${cancel ? `<td class="keep">${r.canceled ? '' : `<button class="btn small" data-cancel="${r.id}">Cancelar</button>`}</td>` : ''}
    </tr>`;
    }).join('')}</tbody></table></div>`;
}

let cancelDone = null;
function openCancel(id, desc, done) {
  const f = $('#cancel-form');
  f.reset();
  formError(f, '');
  f.dataset.id = id;
  $('#cancel-desc').textContent = desc;
  cancelDone = done;
  $('#dlg-cancel').showModal();
}
$('#cancel-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target;
  if (e.submitter && e.submitter.value === 'cancel') { $('#dlg-cancel').close(); return; }
  submitting(f, async () => {
    await api(`/movements/${f.dataset.id}/cancel`, { method: 'POST', body: { reason: f.reason.value } });
    $('#dlg-cancel').close();
    toast('Movimentação cancelada.');
    if (cancelDone) await cancelDone();
  });
});

// ---------- usuários ----------
async function renderUsers(main) {
  const users = await api('/users');
  main.innerHTML = `
    ${mobileUserBar()}
    <div class="page-head">
      <div><h1>Usuários</h1><p class="muted">Quem pode acessar o controle de estoque.</p></div>
      <div><a class="btn" href="/api/backup" download>Baixar backup completo</a> <button class="btn primary" id="btn-new-user">+ Novo usuário</button></div>
    </div>
    <div class="card"><div class="table-wrap"><table>
      <thead><tr><th>Nome</th><th>Usuário</th><th>Perfil</th><th>Situação</th><th></th></tr></thead>
      <tbody>${users.map((u) => `<tr>
        <td>${esc(u.name)}</td><td>${esc(u.username)}</td>
        <td>${u.role === 'admin' ? 'Administrador' : 'Operador'}</td>
        <td>${u.active ? (u.must_change_password ? '<span class="tag low">senha provisória</span>' : '<span class="tag entrada">ativo</span>') : '<span class="tag off">bloqueado</span>'}</td>
        <td class="num"><button class="btn small" data-user="${u.id}">Editar</button></td>
      </tr>`).join('')}</tbody></table></div></div>`;
  $('#btn-new-user').addEventListener('click', () => openUser(null));
  main.querySelector('tbody').addEventListener('click', (e) => {
    const id = e.target.closest('[data-user]')?.dataset.user;
    if (id) openUser(users.find((u) => String(u.id) === id));
  });
}

function openUser(u) {
  const f = $('#user-form');
  f.reset();
  formError(f, '');
  f.dataset.id = u ? u.id : '';
  $('#user-title').textContent = u ? 'Editar usuário' : 'Novo usuário';
  $('#user-pwd-label').textContent = u ? 'Nova senha provisória (deixe em branco para manter)' : 'Senha provisória';
  f.password.required = !u;
  f.username.disabled = !!u;
  $('#user-active-wrap').hidden = !u;
  if (u) {
    f.name.value = u.name;
    f.username.value = u.username;
    f.role.value = u.role;
    f.active.checked = u.active;
  }
  $('#dlg-user').showModal();
}
$('#user-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target;
  if (e.submitter && e.submitter.value === 'cancel') { $('#dlg-user').close(); return; }
  const id = f.dataset.id;
  const body = { name: f.name.value, role: f.role.value };
  if (f.password.value) body.password = f.password.value;
  if (id) body.active = f.active.checked; else body.username = f.username.value;
  submitting(f, async () => {
    await api(id ? `/users/${id}` : '/users', { method: id ? 'PUT' : 'POST', body });
    $('#dlg-user').close();
    toast(id ? 'Usuário atualizado.' : 'Usuário criado.');
    route();
  });
});

boot().then(() => { if (!state.me) showLogin(); });
