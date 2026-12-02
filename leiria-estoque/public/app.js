'use strict';

// ---------- utilidades ----------
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n, max = 3) => Number(n || 0).toLocaleString('pt-BR', { maximumFractionDigits: max });
const money = (n) => (n == null ? '—' : Number(n).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
const fmtDate = (s) => (s ? s.slice(0, 10).split('-').reverse().join('/') : '—');
const fmtDateTime = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—');
const localISO = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = () => localISO(new Date());
const UNIT_NAME = { L: 'Litros (L)', mL: 'Mililitros (mL)', kg: 'Quilos (kg)', g: 'Gramas (g)', sc: 'Sacas de 60 kg (sc)', t: 'Toneladas (t)', un: 'Unidades (un)' };
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const ACTIONS = {
  login: 'Entrou no sistema', 'login.falhou': 'Tentativa de login falhou', 'senha.trocada': 'Trocou a senha',
  'produto.criado': 'Cadastrou produto', 'produto.editado': 'Editou produto',
  'entrada.registrada': 'Registrou entrada', 'saida.registrada': 'Registrou saída', 'movimentacao.cancelada': 'Cancelou movimentação',
  'historico.exportado': 'Exportou planilha', 'backup.baixado': 'Baixou backup', 'ia.pergunta': 'Perguntou à IA',
  'usuario.criado': 'Criou usuário', 'usuario.editado': 'Editou usuário',
  'cargo.criado': 'Criou cargo', 'cargo.editado': 'Editou cargo', 'cargo.excluido': 'Excluiu cargo',
};

const state = { me: null, products: [] };
const can = (perm) => !!state.me && state.me.permissions.includes(perm);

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
  $('#ai-fab').hidden = true;
  closeAi();
  document.querySelectorAll('dialog[open]').forEach((d) => { d.dataset.forced = ''; d.close(); });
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
  $('#user-role').textContent = state.me.roleName;
  document.querySelectorAll('#nav a').forEach((a) => { a.hidden = !routeAllowed(a.dataset.route); });
  $('#ai-fab').hidden = !state.me.ai;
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
  aiAbort?.abort();
  try { await api('/logout', { method: 'POST', body: {} }); } catch { /* ignora */ }
  aiHistory = [];
  $('#ai-log').innerHTML = '';
  history.replaceState(null, '', location.pathname);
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

// Fecha qualquer diálogo pelo botão "Cancelar" (value=cancel) sem validar.
document.addEventListener('click', (e) => {
  const b = e.target.closest('dialog button[value=cancel]');
  if (b && !b.hidden) {
    e.preventDefault();
    b.closest('dialog').close();
  }
});

// ---------- roteamento ----------
const routes = {
  painel: { render: renderDashboard, perms: ['painel.ver'] },
  movimentar: { render: renderMovement, perms: ['mov.entrada', 'mov.saida'] },
  estoque: { render: renderStock, perms: ['estoque.ver', 'produtos.gerenciar'] },
  historico: { render: renderHistory, perms: ['historico.ver'] },
  admin: { render: renderAdmin, perms: ['usuarios.gerenciar', 'auditoria.ver', 'backup.baixar'] },
};
const routeAllowed = (name) => routes[name] && routes[name].perms.some(can);

function route() {
  if (!state.me) return;
  const [name, query] = (location.hash.replace(/^#\/?/, '') || '').split('?');
  const first = Object.keys(routes).find(routeAllowed);
  const main = $('#main');
  if (!first) {
    main.innerHTML = `${mobileUserBar()}<div class="card"><h1>Sem acesso</h1><p class="muted">Seu cargo (${esc(state.me.roleName)}) ainda não tem nenhuma tela liberada. ${state.me.ai ? 'Você pode usar o assistente.' : 'Fale com um administrador.'}</p></div>`;
    return;
  }
  const key = routeAllowed(name) ? name : first;
  document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === key));
  const params = new URLSearchParams(query || '');
  main.innerHTML = '<p class="muted">Carregando…</p>';
  routes[key].render(main, params).catch((e) => { main.innerHTML = `<div class="card"><p class="form-error">${esc(e.message)}</p></div>`; });
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);

function mobileUserBar() {
  return `<div class="mobile-user"><span>${esc(state.me.name)} · ${esc(state.me.roleName)}</span><button class="link" data-act="pwd">Trocar senha</button><button class="link" data-act="logout">Sair</button></div>`;
}
document.addEventListener('click', (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'pwd') openPassword(false);
  if (act === 'logout') logout();
});

async function loadProducts(all = false) {
  const list = await api(`/products${all ? '?all=1' : ''}`);
  state.products = list.filter((p) => p.active);
  return list;
}

// ---------- painel ----------
async function renderDashboard(main) {
  const d = await api('/dashboard');
  state.products = d.products;
  const grains = d.grains.map((g) => `
    <div class="kpi">
      <div class="label">${esc(g.name)} em estoque</div>
      <div class="value">${fmt(g.stock, 1)}<small>${esc(g.unit)}</small></div>
      <div class="sub">${g.unit === 'sc' ? `≈ ${fmt(g.stock * 0.06, 1)} t · ` : ''}últ. mov. ${fmtDate(g.lastDate)}</div>
    </div>`).join('');

  const defensivos = d.products.filter((p) => p.category === 'Defensivo');
  const others = d.products.filter((p) => !['Defensivo', 'Grão'].includes(p.category));
  const actions = [
    can('mov.entrada') ? '<a class="btn primary" href="#/movimentar?tipo=entrada">+ Entrada</a>' : '',
    can('mov.saida') ? '<a class="btn" href="#/movimentar?tipo=saida">− Saída</a>' : '',
  ].join(' ');

  main.innerHTML = `
    ${mobileUserBar()}
    <div class="page-head">
      <div><h1>Painel</h1><p class="muted">Situação do estoque em ${fmtDate(today())}</p></div>
      <div>${actions}</div>
    </div>
    <div class="kpis">
      ${grains}
      ${state.me.categories.includes('Defensivo') ? `<div class="kpi"><div class="label">Defensivos cadastrados</div><div class="value">${d.counts.defensivos}</div><div class="sub">${d.counts.products} produtos no total</div></div>` : ''}
      <div class="kpi ${d.lowStock.length ? 'warn' : ''}"><div class="label">Estoque baixo</div><div class="value">${d.lowStock.length}</div><div class="sub">${d.lowStock.length ? 'precisam de reposição' : 'tudo acima do mínimo'}</div></div>
      <div class="kpi"><div class="label">Últimos 30 dias</div><div class="value">${d.counts.entradas30 + d.counts.saidas30}</div><div class="sub">${d.counts.entradas30} entradas · ${d.counts.saidas30} saídas</div></div>
    </div>

    <div class="cards">
      ${d.series.length ? `<div class="card">
        <div class="card-head"><h2>Grãos — entradas × saídas (sacas)</h2></div>
        <div class="legend"><span><i class="in"></i>Entradas</span><span><i class="out"></i>Saídas</span></div>
        ${d.series.map((s) => `<div class="chart"><div class="chart-title">${esc(s.name)}</div>${s.months.some((m) => m.entradas || m.saidas) ? barChart(s.months) : '<p class="empty small">Sem movimentação nos últimos 6 meses.</p>'}</div>`).join('')}
      </div>` : ''}
      <div class="card">
        <div class="card-head"><h2>Alertas de estoque baixo</h2></div>
        ${d.lowStock.length ? `<div class="table-wrap"><table><thead><tr><th>Produto</th><th class="num">Estoque</th><th class="num">Mínimo</th></tr></thead><tbody>
          ${d.lowStock.map((p) => `<tr><td>${esc(p.name)}<div class="small muted">${esc(p.category)}</div></td><td class="num"><span class="tag low">${fmt(p.stock)} ${esc(p.unit)}</span></td><td class="num">${fmt(p.min_stock)} ${esc(p.unit)}</td></tr>`).join('')}
        </tbody></table></div>` : '<p class="empty">Nenhum produto abaixo do mínimo. ✓</p>'}
      </div>
    </div>

    ${state.me.categories.includes('Defensivo') ? `<div class="card">
      <div class="card-head"><h2>Defensivos em estoque</h2>${can('estoque.ver') ? '<a href="#/estoque?cat=Defensivo" class="small">Ver todos</a>' : ''}</div>
      ${stockTable(defensivos, 'Nenhum defensivo cadastrado ainda. Cadastre em Estoque → Novo produto.')}
    </div>` : ''}
    ${others.length ? `<div class="card"><div class="card-head"><h2>Outros insumos</h2></div>${stockTable(others)}</div>` : ''}

    ${can('historico.ver') ? `<div class="card">
      <div class="card-head"><h2>Últimas movimentações</h2><a href="#/historico" class="small">Ver histórico</a></div>
      ${movementTable(d.recent, { compact: true })}
    </div>` : ''}`;
}

function productLink(p) {
  return can('historico.ver') ? `<a href="#/historico?produto=${p.id}">${esc(p.name)}</a>` : esc(p.name);
}

function stockTable(list, emptyMsg = 'Nenhum produto.') {
  if (!list.length) return `<p class="empty">${esc(emptyMsg)}</p>`;
  return `<div class="table-wrap"><table><thead><tr><th>Produto</th><th>Tipo</th><th class="num">Estoque</th><th class="num">Mínimo</th></tr></thead><tbody>
    ${list.map((p) => `<tr>
      <td>${productLink(p)}${p.active_ingredient ? `<div class="small muted">${esc(p.active_ingredient)}</div>` : ''}</td>
      <td>${esc(p.subtype || '—')}</td>
      <td class="num">${p.low ? `<span class="tag low">${fmt(p.stock)} ${esc(p.unit)}</span>` : `<strong>${fmt(p.stock)}</strong> ${esc(p.unit)}`}</td>
      <td class="num muted">${p.min_stock ? `${fmt(p.min_stock)} ${esc(p.unit)}` : '—'}</td>
    </tr>`).join('')}
  </tbody></table></div>`;
}

function barChart(months) {
  const W = 520; const H = 170; const padL = 48; const padB = 22; const padT = 8;
  const max = Math.max(1, ...months.flatMap((m) => [m.entradas, m.saidas]));
  const nice = Math.max(4, niceMax(max));
  const plotH = H - padB - padT;
  const groupW = (W - padL) / months.length;
  const barW = Math.min(22, groupW / 3);
  const y = (v) => padT + plotH - (v / nice) * plotH;
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Gráfico de entradas e saídas por mês">`;
  for (let i = 0; i <= 4; i++) {
    const v = (nice / 4) * i;
    svg += `<line class="axis" x1="${padL}" x2="${W}" y1="${y(v)}" y2="${y(v)}" stroke-width="1"/>`;
    svg += `<text x="${padL - 6}" y="${y(v) + 4}" text-anchor="end">${fmt(v, 1)}</text>`;
  }
  months.forEach((m, i) => {
    const cx = padL + groupW * i + groupW / 2;
    const [yy, mm] = m.month.split('-');
    const label = `${MONTHS[Number(mm) - 1]}/${yy}`;
    svg += `<rect class="bar-in" x="${cx - barW - 1}" y="${y(m.entradas)}" width="${barW}" height="${Math.max(0, padT + plotH - y(m.entradas))}" rx="2"><title>Entradas ${label}: ${fmt(m.entradas)} sc</title></rect>`;
    svg += `<rect class="bar-out" x="${cx + 1}" y="${y(m.saidas)}" width="${barW}" height="${Math.max(0, padT + plotH - y(m.saidas))}" rx="2"><title>Saídas ${label}: ${fmt(m.saidas)} sc</title></rect>`;
    svg += `<text x="${cx}" y="${H - 6}" text-anchor="middle">${MONTHS[Number(mm) - 1]}/${yy.slice(2)}</text>`;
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
  const allowedTypes = ['entrada', 'saida'].filter((t) => can(t === 'entrada' ? 'mov.entrada' : 'mov.saida'));
  let type = allowedTypes.includes(params.get('tipo')) ? params.get('tipo') : allowedTypes[0];
  const preselect = params.get('produto');
  const cats = [...new Set(state.products.map((p) => p.category))];
  const options = cats.map((c) => `<optgroup label="${esc(c)}">${state.products.filter((p) => p.category === c)
    .map((p) => `<option value="${p.id}">${esc(p.name)}${p.subtype ? ` — ${esc(p.subtype)}` : ''}</option>`).join('')}</optgroup>`).join('');

  main.innerHTML = `
    ${mobileUserBar()}
    <div class="page-head"><div><h1>Registrar movimentação</h1><p class="muted">Entrada (compra, colheita) ou saída (aplicação, venda, consumo).</p></div></div>
    <form id="mov-form" class="card form-max" autocomplete="off" novalidate>
      <div class="type-switch ${allowedTypes.length === 1 ? 'single' : ''}">
        ${allowedTypes.includes('entrada') ? '<button type="button" data-type="entrada" class="entrada">↓ Entrada</button>' : ''}
        ${allowedTypes.includes('saida') ? '<button type="button" data-type="saida" class="saida">↑ Saída</button>' : ''}
      </div>
      <label>Produto *
        <select name="product_id" required><option value="">Selecione…</option>${options}</select>
      </label>
      <div id="stock-hint" class="stock-hint" hidden></div>
      <div class="grid2">
        <label>Quantidade *<div class="qty-wrap"><input name="quantity" inputmode="decimal" required placeholder="0" autocomplete="off"><span class="unit" id="qty-unit"></span></div></label>
        <label>Data *<input name="date" type="date" required value="${today()}" max="${today()}"></label>
        <label><span id="cp-label">Fornecedor</span><input name="counterpart" maxlength="150"></label>
        <label id="field-wrap">Talhão / área<input name="field" maxlength="100" placeholder="Ex.: Talhão 3"></label>
        <label>Nota fiscal<input name="invoice" maxlength="80"></label>
        <label>Lote<input name="lot" maxlength="80"></label>
        ${can('valores.ver') ? '<label>Valor unitário (R$)<input name="unit_price" inputmode="decimal" placeholder="opcional"></label>' : ''}
        <label class="span2">Observações<textarea name="notes" rows="2" maxlength="2000"></textarea></label>
      </div>
      <p class="form-error" hidden></p>
      <div class="actions">${can('produtos.gerenciar') ? '<a class="btn" href="#/estoque?novo=1">Cadastrar novo produto</a>' : ''}<button class="btn primary" type="submit">Registrar</button></div>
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
    $('#qty-unit').textContent = p ? p.unit : '';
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
    if (!form.product_id.value) { formError(form, 'Escolha o produto.'); return; }
    if (!form.quantity.value.trim()) { formError(form, 'Informe a quantidade.'); form.quantity.focus(); return; }
    const body = Object.fromEntries(new FormData(form));
    body.type = type;
    if (type === 'entrada') delete body.field;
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
  const catFilter = params.get('cat') || '';
  main.innerHTML = `
    ${mobileUserBar()}
    <div class="page-head">
      <div><h1>Estoque</h1><p class="muted">Produtos cadastrados e saldo atual.</p></div>
      ${can('produtos.gerenciar') ? '<button class="btn primary" id="btn-new-product">+ Novo produto</button>' : ''}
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

  const canMove = can('mov.entrada') || can('mov.saida');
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
        <td class="num row-actions">
          ${p.active && canMove ? `<a class="btn small" href="#/movimentar?produto=${p.id}">Movimentar</a>` : ''}
          ${can('historico.ver') ? `<a class="btn small" href="#/historico?produto=${p.id}">Histórico</a>` : ''}
          ${can('produtos.gerenciar') ? `<button class="btn small" data-edit="${p.id}">Editar</button>` : ''}
        </td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">Nenhum produto encontrado.</p>';
  };
  ['#f-search', '#f-cat', '#f-low', '#f-inactive'].forEach((s) => $(s).addEventListener('input', draw));
  draw();
  $('#btn-new-product')?.addEventListener('click', () => openProduct(null));
  $('#stock-list').addEventListener('click', (e) => {
    const id = e.target.closest('[data-edit]')?.dataset.edit;
    if (id) openProduct(all.find((p) => String(p.id) === id));
  });
  if (params.get('novo') && can('produtos.gerenciar')) openProduct(null);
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
    f.category.value = state.me.categories.includes('Defensivo') ? 'Defensivo' : state.me.categories[0];
    f.unit.value = f.category.value === 'Grão' ? 'sc' : 'L';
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
  const body = Object.fromEntries(new FormData(f));
  const id = f.dataset.id;
  if (id) body.active = f.active.checked;
  submitting(f, async () => {
    await api(id ? `/products/${id}` : '/products', { method: id ? 'PUT' : 'POST', body });
    $('#dlg-product').close();
    toast(id ? 'Produto atualizado.' : 'Produto cadastrado.');
    if (location.hash.includes('novo=1')) location.hash = '#/estoque'; else route();
  });
});

// ---------- histórico ----------
async function renderHistory(main, params) {
  const products = await loadProducts(true);
  const first = new Date();
  first.setMonth(first.getMonth() - 3);
  const defFrom = params.get('produto') ? '' : localISO(first);
  main.innerHTML = `
    ${mobileUserBar()}
    <div class="page-head">
      <div><h1>Histórico</h1><p class="muted">Todas as entradas e saídas registradas.</p></div>
      <div>${can('historico.exportar') ? '<a class="btn" id="btn-csv" href="#">Exportar planilha (CSV)</a>' : ''}</div>
    </div>
    <div class="card">
      <form class="filters" id="hist-filters">
        <label>Produto<select name="product_id"><option value="">Todos</option>${products.map((p) => `<option value="${p.id}">${esc(p.name)}${p.active ? '' : ' (inativo)'}</option>`).join('')}</select></label>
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
  let seq = 0;
  const draw = async () => {
    const mine = ++seq;
    const rows = await api(`/movements?limit=1000&${qs()}`);
    if (mine !== seq) return; // um filtro mais novo já foi aplicado
    $('#hist-list').innerHTML = movementTable(rows, { cancel: can('mov.cancelar') });
    const p = products.find((x) => String(x.id) === form.product_id.value);
    if (p) {
      const live = rows.filter((r) => !r.canceled);
      const sum = (t) => live.filter((r) => r.type === t).reduce((a, r) => a + Number(r.quantity), 0);
      $('#hist-summary').innerHTML = `<p>${esc(p.name)} — no período: entradas <strong>${fmt(sum('entrada'))} ${esc(p.unit)}</strong>, saídas <strong>${fmt(sum('saida'))} ${esc(p.unit)}</strong>. Estoque atual: <strong>${fmt(p.stock)} ${esc(p.unit)}</strong>.</p>`;
    } else {
      $('#hist-summary').innerHTML = rows.length >= 1000 ? '<p>Mostrando as 1000 mais recentes. Use os filtros ou exporte a planilha para ver tudo.</p>' : '';
    }
    const csv = $('#btn-csv');
    if (csv) csv.href = `/api/movements.csv?${qs()}`;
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
  const values = can('valores.ver');
  return `<div class="table-wrap"><table>
    <thead><tr><th>Data</th><th>Tipo</th><th>Produto</th><th class="num">Quantidade</th>${compact ? '' : `<th>Origem / destino</th><th>NF / lote</th>${values ? '<th class="num">Valor unit.</th>' : ''}`}<th>Por</th>${cancel ? '<th></th>' : ''}</tr></thead>
    <tbody>${rows.map((r) => {
      const desc = `${r.type === 'entrada' ? 'Entrada' : 'Saída'} de ${fmt(r.quantity)} ${r.unit} de ${r.product_name} em ${fmtDate(r.date)}`;
      return `<tr class="${r.canceled ? 'is-canceled' : ''}" data-desc="${esc(desc)}">
      <td>${fmtDate(r.date)}</td>
      <td class="keep"><span class="tag ${r.type}">${r.type === 'entrada' ? 'Entrada' : 'Saída'}</span>${r.canceled ? `<div class="small">cancelada por ${esc(r.canceled_by_name || '—')}: ${esc(r.cancel_reason)}</div>` : ''}</td>
      <td>${esc(r.product_name)}${r.notes && !compact ? `<div class="small muted">${esc(r.notes)}</div>` : ''}</td>
      <td class="num"><strong>${r.type === 'saida' ? '−' : '+'}${fmt(r.quantity)}</strong> ${esc(r.unit)}</td>
      ${compact ? '' : `<td>${esc(r.counterpart || '—')}${r.field ? `<div class="small muted">${esc(r.field)}</div>` : ''}</td>
      <td>${esc(r.invoice || '—')}${r.lot ? `<div class="small muted">lote ${esc(r.lot)}</div>` : ''}</td>
      ${values ? `<td class="num">${money(r.unit_price)}</td>` : ''}`}
      <td class="small muted">${esc(r.user_name || '—')}</td>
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
  submitting(f, async () => {
    await api(`/movements/${f.dataset.id}/cancel`, { method: 'POST', body: { reason: f.reason.value } });
    $('#dlg-cancel').close();
    toast('Movimentação cancelada.');
    if (cancelDone) await cancelDone();
  });
});

// ---------- administração ----------
const adminCache = { roles: [], permissions: [], categories: [] };

async function renderAdmin(main, params) {
  const tabs = [
    can('usuarios.gerenciar') && ['usuarios', 'Usuários'],
    can('usuarios.gerenciar') && ['cargos', 'Cargos'],
    can('auditoria.ver') && ['atividades', 'Atividades'],
  ].filter(Boolean);
  const tab = tabs.find((t) => t[0] === params.get('aba'))?.[0] || tabs[0]?.[0];
  main.innerHTML = `
    ${mobileUserBar()}
    <div class="page-head">
      <div><h1>Administração</h1><p class="muted">Usuários, cargos e permissões, e o registro de tudo o que foi feito.</p></div>
      <div>${can('backup.baixar') ? '<a class="btn" href="/api/backup" download>Baixar backup completo</a>' : ''}</div>
    </div>
    ${tabs.length ? `<nav class="tabs">${tabs.map(([k, l]) => `<a href="#/admin?aba=${k}" class="${k === tab ? 'on' : ''}">${l}</a>`).join('')}</nav>` : ''}
    <div id="admin-body"></div>`;
  const body = $('#admin-body');
  if (!tab) { body.innerHTML = '<div class="card"><p class="muted">Use o botão acima para baixar o backup completo dos dados.</p></div>'; return; }
  if (can('usuarios.gerenciar')) {
    const [roles, meta] = await Promise.all([api('/roles'), api('/permissions')]);
    adminCache.roles = roles;
    adminCache.permissions = meta.permissions;
    adminCache.categories = meta.categories;
  }
  if (tab === 'usuarios') await renderUsers(body);
  if (tab === 'cargos') renderRoles(body);
  if (tab === 'atividades') await renderAudit(body);
}

async function renderUsers(body) {
  const users = await api('/users');
  body.innerHTML = `
    <div class="card">
      <div class="card-head"><h2>Usuários</h2><button class="btn primary" id="btn-new-user">+ Novo usuário</button></div>
      <div class="table-wrap"><table>
      <thead><tr><th>Nome</th><th>Usuário</th><th>Cargo</th><th>Situação</th><th>Último acesso</th><th></th></tr></thead>
      <tbody>${users.map((u) => `<tr>
        <td>${esc(u.name)}${u.id === state.me.id ? ' <span class="tag cat">você</span>' : ''}</td><td>${esc(u.username)}</td>
        <td>${esc(u.role_name || '—')}</td>
        <td>${u.active ? (u.must_change_password ? '<span class="tag low">senha provisória</span>' : '<span class="tag entrada">ativo</span>') : '<span class="tag off">bloqueado</span>'}</td>
        <td class="small muted">${fmtDateTime(u.last_login)}</td>
        <td class="num"><button class="btn small" data-user="${u.id}">Editar</button></td>
      </tr>`).join('')}</tbody></table></div>
    </div>`;
  $('#btn-new-user').addEventListener('click', () => openUser(null));
  body.querySelector('tbody').addEventListener('click', (e) => {
    const id = e.target.closest('[data-user]')?.dataset.user;
    if (id) openUser(users.find((u) => String(u.id) === id));
  });
}

function openUser(u) {
  const f = $('#user-form');
  f.reset();
  formError(f, '');
  f.dataset.id = u ? u.id : '';
  f.role_id.innerHTML = adminCache.roles.map((r) => `<option value="${r.id}">${esc(r.name)}</option>`).join('');
  const desc = () => {
    const r = adminCache.roles.find((x) => String(x.id) === f.role_id.value);
    $('#user-role-desc').textContent = r ? `${r.description || ''}${r.categories ? ` Só categorias: ${r.categories.join(', ')}.` : ''}` : '';
  };
  f.role_id.onchange = desc;
  $('#user-title').textContent = u ? 'Editar usuário' : 'Novo usuário';
  $('#user-pwd-label').textContent = u ? 'Nova senha provisória (deixe em branco para manter)' : 'Senha provisória';
  f.password.required = !u;
  f.username.disabled = !!u;
  $('#user-active-wrap').hidden = !u;
  if (u) {
    f.name.value = u.name;
    f.username.value = u.username;
    f.role_id.value = u.role_id;
    f.active.checked = u.active;
  } else {
    const op = adminCache.roles.find((r) => r.name === 'Operador');
    if (op) f.role_id.value = op.id;
  }
  desc();
  $('#dlg-user').showModal();
}
$('#user-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target;
  const id = f.dataset.id;
  const body = { name: f.name.value, role_id: Number(f.role_id.value) };
  if (f.password.value) body.password = f.password.value;
  if (id) body.active = f.active.checked; else body.username = f.username.value;
  submitting(f, async () => {
    await api(id ? `/users/${id}` : '/users', { method: id ? 'PUT' : 'POST', body });
    $('#dlg-user').close();
    toast(id ? 'Usuário atualizado.' : 'Usuário criado.');
    if (Number(id) === state.me.id) { await boot(); return; }
    route();
  });
});

function renderRoles(body) {
  const label = (k) => adminCache.permissions.find((p) => p.key === k)?.label || k;
  body.innerHTML = `
    <div class="card-head"><p class="muted">Cada usuário tem um cargo. O cargo define o que ele pode fazer e quais categorias de produto ele enxerga.</p><button class="btn primary" id="btn-new-role">+ Novo cargo</button></div>
    <div class="role-grid">${adminCache.roles.map((r) => `
      <div class="card role-card">
        <div class="card-head"><h2>${esc(r.name)}</h2>${r.system ? '<span class="tag cat">fixo</span>' : `<button class="btn small" data-role="${r.id}">Editar</button>`}</div>
        <p class="small muted">${esc(r.description || '')}</p>
        <p class="small"><strong>${r.users}</strong> usuário(s) · ${r.categories ? `só ${esc(r.categories.join(', '))}` : 'todas as categorias'}</p>
        <ul class="perm-list">${adminCache.permissions.map((p) => `<li class="${r.permissions.includes(p.key) ? 'yes' : 'no'}">${r.permissions.includes(p.key) ? '✓' : '✕'} ${esc(label(p.key))}</li>`).join('')}</ul>
      </div>`).join('')}</div>`;
  $('#btn-new-role').addEventListener('click', () => openRole(null));
  body.querySelector('.role-grid').addEventListener('click', (e) => {
    const id = e.target.closest('[data-role]')?.dataset.role;
    if (id) openRole(adminCache.roles.find((r) => String(r.id) === id));
  });
}

function openRole(r) {
  const f = $('#role-form');
  f.reset();
  formError(f, '');
  f.dataset.id = r ? r.id : '';
  $('#role-title').textContent = r ? `Editar cargo: ${r.name}` : 'Novo cargo';
  const groups = [...new Set(adminCache.permissions.map((p) => p.group))];
  $('#role-perms').innerHTML = groups.map((g) => `<div><div class="perm-group">${esc(g)}</div>${adminCache.permissions.filter((p) => p.group === g)
    .map((p) => `<label class="check"><input type="checkbox" name="perm" value="${p.key}" ${r?.permissions.includes(p.key) ? 'checked' : ''}> ${esc(p.label)}</label>`).join('')}</div>`).join('');
  $('#role-cats').innerHTML = adminCache.categories.map((c) => `<label class="check"><input type="checkbox" name="cat" value="${esc(c)}" ${r?.categories?.includes(c) ? 'checked' : ''}> ${esc(c)}</label>`).join('');
  if (r) {
    f.name.value = r.name;
    f.description.value = r.description || '';
  }
  const del = $('#role-delete');
  del.hidden = !r;
  del.onclick = async () => {
    if (!window.confirm(`Excluir o cargo "${r.name}"?`)) return;
    try {
      await api(`/roles/${r.id}`, { method: 'DELETE', body: {} });
      $('#dlg-role').close();
      toast('Cargo excluído.');
      route();
    } catch (ex) { formError(f, ex.message); }
  };
  $('#dlg-role').showModal();
}
$('#role-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target;
  const id = f.dataset.id;
  const body = {
    name: f.name.value,
    description: f.description.value,
    permissions: [...f.querySelectorAll('input[name=perm]:checked')].map((i) => i.value),
    categories: [...f.querySelectorAll('input[name=cat]:checked')].map((i) => i.value),
  };
  submitting(f, async () => {
    await api(id ? `/roles/${id}` : '/roles', { method: id ? 'PUT' : 'POST', body });
    $('#dlg-role').close();
    toast(id ? 'Cargo atualizado. Vale a partir da próxima ação de cada usuário.' : 'Cargo criado.');
    route();
  });
});

async function renderAudit(body) {
  const users = can('usuarios.gerenciar') ? await api('/users') : [];
  body.innerHTML = `
    <div class="card">
      <form class="filters" id="audit-filters">
        ${users.length ? `<label>Usuário<select name="user_id"><option value="">Todos</option>${users.map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join('')}</select></label>` : ''}
        <label>Ação<select name="action"><option value="">Todas</option>
          <option value="login">Logins</option><option value="entrada">Entradas</option><option value="saida">Saídas</option>
          <option value="movimentacao.cancelada">Cancelamentos</option><option value="produto">Produtos</option>
          <option value="usuario">Usuários</option><option value="cargo">Cargos</option><option value="ia">Perguntas à IA</option>
        </select></label>
        <label>De<input type="date" name="from"></label>
        <label>Até<input type="date" name="to"></label>
      </form>
      <div id="audit-list"></div>
    </div>`;
  const form = $('#audit-filters');
  const draw = async () => {
    const p = new URLSearchParams();
    for (const [k, v] of new FormData(form)) if (v) p.set(k, v);
    const rows = await api(`/audit?${p}`);
    $('#audit-list').innerHTML = rows.length ? `<div class="table-wrap"><table>
      <thead><tr><th>Quando</th><th>Quem</th><th>O quê</th><th>Detalhes</th></tr></thead>
      <tbody>${rows.map((r) => `<tr class="${r.action === 'login.falhou' ? 'is-alert' : ''}">
        <td class="small nowrap">${fmtDateTime(r.created_at)}</td>
        <td>${esc(r.user_name || '—')}</td>
        <td>${esc(ACTIONS[r.action] || r.action)}</td>
        <td class="small muted">${esc(r.details || '')}</td>
      </tr>`).join('')}</tbody></table></div><p class="small muted">Mostrando até 500 registros mais recentes.</p>` : '<p class="empty">Nenhuma atividade encontrada.</p>';
  };
  form.addEventListener('change', () => draw().catch((e) => toast(e.message, true)));
  await draw();
}

// ---------- assistente de IA ----------
let aiHistory = [];
let aiBusy = false;
let aiAbort = null;
const SUGGESTIONS = [
  'Quanto tenho de soja e milho?',
  'Quais produtos estão com estoque baixo?',
  'Quanto glifosato saiu nos últimos 30 dias?',
  'Como cancelo um lançamento errado?',
];

function openAi() {
  $('#ai-panel').hidden = false;
  $('#ai-fab').setAttribute('aria-expanded', 'true');
  document.body.classList.add('ai-open');
  if (!$('#ai-log').children.length) aiWelcome();
  setTimeout(() => $('#ai-input').focus(), 0);
}
function closeAi() {
  $('#ai-panel').hidden = true;
  $('#ai-fab').setAttribute('aria-expanded', 'false');
  document.body.classList.remove('ai-open');
}
function aiWelcome() {
  $('#ai-log').innerHTML = `<div class="ai-msg bot"><p>Olá, ${esc(state.me.name.split(' ')[0])}! Posso consultar o estoque e o histórico, explicar como usar o sistema e pesquisar informações (cotações, bulas). Experimente:</p>
    <div class="ai-chips">${SUGGESTIONS.map((s) => `<button type="button" class="chip" data-q="${esc(s)}">${esc(s)}</button>`).join('')}</div></div>`;
}
$('#ai-fab').addEventListener('click', () => ($('#ai-panel').hidden ? openAi() : closeAi()));
$('#ai-close').addEventListener('click', closeAi);
$('#ai-clear').addEventListener('click', () => { aiAbort?.abort(); aiHistory = []; aiWelcome(); $('#ai-input').focus(); });
$('#ai-log').addEventListener('click', (e) => {
  const q = e.target.closest('[data-q]')?.dataset.q;
  if (q) askAi(q);
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#ai-panel').hidden && !document.querySelector('dialog[open]')) closeAi(); });
const aiInput = $('#ai-input');
aiInput.addEventListener('input', () => { aiInput.style.height = 'auto'; aiInput.style.height = `${Math.min(aiInput.scrollHeight, 140)}px`; });
aiInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#ai-form').requestSubmit(); }
});
$('#ai-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = aiInput.value.trim();
  if (q) askAi(q);
});

// Markdown simples e seguro: escapa tudo e só então aplica negrito, listas, tabelas e links http(s).
function renderMd(text) {
  const inline = (s) => esc(s)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (m, t, u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>`);
  const lines = text.split('\n');
  let html = '';
  let list = null;
  let table = [];
  const flushList = () => { if (list) { html += `</${list}>`; list = null; } };
  const flushTable = () => {
    if (!table.length) return;
    const rows = table.filter((r) => !/^\s*\|?\s*:?-{2,}/.test(r)).map((r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => inline(c.trim())));
    html += `<div class="table-wrap"><table><thead><tr>${rows[0].map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${rows.slice(1).map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    table = [];
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (/^\s*\|/.test(line)) { flushList(); table.push(line); continue; } // linha de tabela (mesmo incompleta durante a digitação)
    flushTable();
    let m;
    if ((m = line.match(/^\s*[-*•]\s+(.*)/))) {
      if (list !== 'ul') { flushList(); html += '<ul>'; list = 'ul'; }
      html += `<li>${inline(m[1])}</li>`;
    } else if ((m = line.match(/^\s*\d+[.)]\s+(.*)/))) {
      if (list !== 'ol') { flushList(); html += '<ol>'; list = 'ol'; }
      html += `<li>${inline(m[1])}</li>`;
    } else if ((m = line.match(/^#{1,6}\s+(.*)/))) {
      flushList();
      html += `<p><strong>${inline(m[1])}</strong></p>`;
    } else if (line.trim()) {
      flushList();
      html += `<p>${inline(line)}</p>`;
    } else flushList();
  }
  flushList();
  flushTable();
  return html;
}

async function askAi(question) {
  if (aiBusy) return;
  aiBusy = true;
  $('#ai-send').disabled = true;
  aiInput.value = '';
  aiInput.style.height = 'auto';
  const log = $('#ai-log');
  log.querySelector('.ai-chips')?.remove();
  log.insertAdjacentHTML('beforeend', `<div class="ai-msg me">${esc(question)}</div><div class="ai-msg bot pending"><div class="ai-status"><span class="dots"><i></i><i></i><i></i></span> <span>Pensando…</span></div><div class="ai-text"></div></div>`);
  const bubble = log.lastElementChild;
  const textEl = bubble.querySelector('.ai-text');
  const statusEl = bubble.querySelector('.ai-status span:last-child');
  log.scrollTop = log.scrollHeight;
  const convo = aiHistory; // se a conversa for limpa no meio da resposta, esta resposta não entra na nova
  convo.push({ role: 'user', content: question });
  let answer = '';
  let failed = null;
  aiAbort = new AbortController();
  try {
    const res = await fetch('/api/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: convo }),
      credentials: 'same-origin',
      signal: aiAbort.signal,
    });
    if (res.status === 401) { showLogin(); throw new Error('Sessão expirada.'); }
    if (!res.ok || !res.body) {
      let msg = 'Não foi possível falar com o assistente.';
      try { msg = (await res.json()).error || msg; } catch { /* sem corpo */ }
      throw new Error(msg);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let frame = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        if (!chunk.startsWith('data: ')) continue;
        let ev;
        try { ev = JSON.parse(chunk.slice(6)); } catch { continue; }
        if (ev.type === 'text') {
          answer += ev.text;
          bubble.classList.remove('pending');
          if (!frame) {
            frame = requestAnimationFrame(() => {
              frame = 0;
              textEl.innerHTML = renderMd(answer);
              const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 120;
              if (nearBottom) log.scrollTop = log.scrollHeight;
            });
          }
        } else if (ev.type === 'status') {
          statusEl.textContent = ev.text;
          bubble.classList.add('pending');
        } else if (ev.type === 'error') {
          failed = ev.message;
        }
      }
    }
    cancelAnimationFrame(frame);
  } catch (e) {
    if (e.name !== 'AbortError') failed = e.message;
  } finally {
    aiBusy = false;
    aiAbort = null;
    $('#ai-send').disabled = false;
  }
  bubble.classList.remove('pending');
  textEl.innerHTML = renderMd(answer);
  if (failed) textEl.insertAdjacentHTML('beforeend', `<p class="form-error">${esc(failed)}</p>`);
  if (convo !== aiHistory) return;
  if (answer.trim()) convo.push({ role: 'assistant', content: answer });
  else convo.pop(); // pergunta sem resposta não entra no histórico
  log.scrollTop = log.scrollHeight;
  if (!document.body.classList.contains('ai-open')) return;
  aiInput.focus();
}

boot().then(() => { if (!state.me) showLogin(); });
