'use strict';

// ---------- utilidades ----------
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n, max = 3) => Number(n || 0).toLocaleString('pt-BR', { maximumFractionDigits: max });
const plural = (n, one, many) => `${fmt(n)} ${Number(n) === 1 ? one : many}`;
const money = (n) => (n == null ? '—' : Number(n).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
const fmtDate = (s) => (s ? s.slice(0, 10).split('-').reverse().join('/') : '—');
const fmtDateTime = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }) : '—');
const localISO = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
// "Hoje" no horário de Brasília, o mesmo do servidor; assim um celular em outro fuso não erra a data perto da meia-noite.
const today = () => {
  try { return new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }); } catch { return localISO(new Date()); }
};
const UNIT_NAME = { L: 'Litros (L)', mL: 'Mililitros (mL)', kg: 'Quilos (kg)', g: 'Gramas (g)', sc: 'Sacas de 60 kg (sc)', t: 'Toneladas (t)', un: 'Unidades (un)' };
const CAM_ICON = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.5" r="3.5"/></svg>';
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const ACTIONS = {
  login: 'Entrou no sistema', 'login.falhou': 'Tentativa de login falhou', 'senha.trocada': 'Trocou a senha',
  'produto.criado': 'Cadastrou produto', 'produto.editado': 'Editou produto',
  'entrada.registrada': 'Registrou entrada', 'saida.registrada': 'Registrou saída', 'movimentacao.cancelada': 'Cancelou movimentação',
  'historico.exportado': 'Exportou histórico', 'atividades.exportadas': 'Exportou atividades', 'backup.baixado': 'Baixou backup', 'ia.pergunta': 'Perguntou à IA', 'ia.embalagem': 'Leu embalagem com IA',
  'usuario.criado': 'Criou usuário', 'usuario.editado': 'Editou usuário',
  'cargo.criado': 'Criou cargo', 'cargo.editado': 'Editou cargo', 'cargo.excluido': 'Excluiu cargo',
};

let wedgeHandler = null; // quem recebe a leitura do leitor USB na tela atual
const state = { me: null, products: [] };
const can = (perm) => !!state.me && state.me.permissions.includes(perm);

async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
    });
  } catch {
    throw new Error('Sem conexão com o servidor. Verifique a internet do celular e tente de novo.');
  }
  let data = null;
  try { data = await res.json(); } catch { /* sem corpo */ }
  if (res.status === 401 && path !== '/login') { showLogin(); throw new Error('Sessão expirada. Entre novamente.'); }
  if (res.status === 403 && data?.mustChangePassword) { openPassword(true); throw new Error(data.error); }
  if (!res.ok) throw new Error(data?.error || 'Erro de comunicação com o servidor.');
  return data;
}

const isPhone = () => window.matchMedia('(max-width: 760px)').matches;

// No celular as tabelas viram cartões: cada célula recebe o nome da coluna.
function labelTables(root) {
  root.querySelectorAll('table.stack:not([data-labeled])').forEach((t) => {
    const heads = [...t.querySelectorAll('thead th')].map((th) => th.textContent.trim());
    t.querySelectorAll('tbody tr').forEach((tr) => [...tr.children].forEach((td, i) => { if (heads[i]) td.dataset.label = heads[i]; }));
    t.dataset.labeled = '1';
  });
}
new MutationObserver(() => labelTables(document)).observe(document.body, { childList: true, subtree: true });

let toastTimer;
function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = isError ? 'error' : '';
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, isError ? 5000 : 2800);
}

// Mesma regra do servidor: vírgula é decimal; "1.250" (grupos de 3) é mil duzentos e cinquenta.
function parseQty(v) {
  const t = String(v ?? '').trim().replace(/\s/g, '');
  if (!t) return NaN;
  let n;
  if (t.includes(',')) n = t.replace(/\./g, '').replace(',', '.');
  else if (/^-?[1-9]\d{0,2}(\.\d{3})+$/.test(t)) n = t.replace(/\./g, '');
  else n = t;
  return /^-?\d+(\.\d+)?$/.test(n) ? Number(n) : NaN;
}
const newRef = () => (window.crypto?.randomUUID ? crypto.randomUUID() : `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`);

// Janela de confirmação: resolve true só quando a pessoa confirma.
function confirmDialog({ title, html, ok = 'Confirmar', danger = false }) {
  const dlg = $('#dlg-confirm');
  $('#confirm-title').textContent = title;
  $('#confirm-body').innerHTML = html;
  const btn = $('#confirm-ok');
  btn.textContent = ok;
  btn.className = `btn ${danger ? 'danger' : 'primary'}`;
  dlg.returnValue = '';
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'yes'), { once: true });
    dlg.showModal();
    btn.focus();
  });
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
  } catch (err) {
    if (!navigator.onLine) toast('Sem internet no momento. Conecte e abra o app de novo.', true);
    return;
  }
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
  relatorio: { render: renderReport, perms: ['estoque.ver', 'historico.ver', 'auditoria.ver'], nav: 'none' },
};
const routeAllowed = (name) => routes[name] && routes[name].perms.some(can);

function route() {
  wedgeHandler = null;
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
  return `<div class="mobile-user"><img src="logo.webp" alt="Fazenda Leiria" class="mobile-logo" width="900" height="470"><span class="who">${esc(state.me.name)} · ${esc(state.me.roleName)}</span><button class="link" data-act="pwd">Trocar senha</button><button class="link" data-act="logout">Sair</button></div>`;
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
    can('estoque.ver') ? `<a class="btn" href="#/relatorio?tipo=estoque">${REPORT_ICON} Relatório</a>` : '',
  ].join(' ');

  main.innerHTML = `
    ${mobileUserBar()}
    <div class="page-head">
      <div><h1>Painel</h1><p class="muted">Situação do estoque em ${fmtDate(today())}</p></div>
      <div>${actions}</div>
    </div>
    <div class="kpis">
      ${grains}
      ${state.me.categories.includes('Defensivo') ? `<div class="kpi"><div class="label">Defensivos cadastrados</div><div class="value">${d.counts.defensivos}</div><div class="sub">${plural(d.counts.products, 'produto', 'produtos')} no total</div></div>` : ''}
      <div class="kpi ${d.lowStock.length ? 'warn' : ''}"><div class="label">Estoque baixo</div><div class="value">${d.lowStock.length}</div><div class="sub">${d.lowStock.length ? (d.lowStock.length === 1 ? 'precisa de reposição' : 'precisam de reposição') : 'tudo acima do mínimo'}</div></div>
      <div class="kpi"><div class="label">Últimos 30 dias</div><div class="value">${d.counts.entradas30 + d.counts.saidas30}</div><div class="sub">${plural(d.counts.entradas30, 'entrada', 'entradas')} · ${plural(d.counts.saidas30, 'saída', 'saídas')}</div></div>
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
      <div class="field-row">
        <label>Produto *
          <select name="product_id" required><option value="">Selecione…</option>${options}</select>
        </label>
        <button type="button" class="btn" id="mov-scan" aria-label="Escanear código de barras do produto">${CAM_ICON}</button>
      </div>
      <div id="stock-hint" class="stock-hint" hidden></div>
      <div class="grid2">
        <label>Quantidade *<div class="qty-wrap"><input name="quantity" inputmode="decimal" required placeholder="0" autocomplete="off"><span class="unit" id="qty-unit"></span></div><span id="qty-preview" class="qty-preview" aria-live="polite"></span></label>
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
  let ref = newRef(); // muda a cada alteração; reenvio idêntico usa o mesmo e o servidor não duplica
  form.addEventListener('input', () => { ref = newRef(); updatePreview(); });
  form.date.addEventListener('focus', () => { form.date.max = today(); }); // página aberta de um dia para o outro
  const current = () => state.products.find((x) => String(x.id) === form.product_id.value);
  const updatePreview = () => {
    const el = $('#qty-preview');
    const p = current();
    const raw = form.quantity.value.trim();
    const q = parseQty(raw);
    el.className = 'qty-preview';
    if (!raw) { el.textContent = ''; return; }
    if (!Number.isFinite(q) || q <= 0) { el.textContent = 'Número inválido. Use vírgula para decimais: 12,5'; el.classList.add('bad'); return; }
    if (!p) { el.textContent = `= ${fmt(q)}`; return; }
    const after = Math.round((Number(p.stock) + (type === 'entrada' ? q : -q)) * 1000) / 1000;
    if (after < 0) { el.textContent = `= ${fmt(q)} ${p.unit} — maior que o estoque (${fmt(p.stock)} ${p.unit})`; el.classList.add('bad'); return; }
    el.innerHTML = `= <strong>${fmt(q)} ${esc(p.unit)}</strong> · estoque fica <strong>${fmt(after)} ${esc(p.unit)}</strong>`;
  };
  const setType = (t) => {
    type = t;
    form.querySelectorAll('.type-switch button').forEach((b) => b.classList.toggle('on', b.dataset.type === t));
    $('#cp-label').textContent = t === 'entrada' ? 'Fornecedor / origem' : 'Destino / comprador';
    form.counterpart.placeholder = t === 'entrada' ? 'Ex.: Revenda X, Colheita própria' : 'Ex.: Trading Y, Aplicação';
    $('#field-wrap').hidden = t === 'entrada';
    form.querySelector('button[type=submit]').textContent = t === 'entrada' ? 'Registrar entrada' : 'Registrar saída';
    ref = newRef();
    updateHint();
    updatePreview();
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
  const useCode = async (code) => {
    formError(form, '');
    try {
      const p = await api(`/products/by-barcode/${encodeURIComponent(code)}`);
      if (!state.products.some((x) => x.id === p.id)) throw new Error(`O produto "${p.name}" está inativo.`);
      form.product_id.value = p.id;
      updateHint();
      updatePreview();
      ref = newRef();
      toast(`${p.name} selecionado.`);
      form.quantity.focus();
    } catch (e) {
      const notFound = /Nenhum produto/.test(e.message);
      formError(form, notFound ? `Código ${code} não está cadastrado.${can('produtos.gerenciar') ? ' Use "Cadastrar novo produto".' : ''}` : e.message);
      if (notFound && can('produtos.gerenciar')) form.querySelector('.actions a').href = `#/estoque?novo=1&codigo=${encodeURIComponent(code)}`;
    }
  };
  $('#mov-scan').addEventListener('click', async () => {
    const code = await openScanner();
    if (code) useCode(code);
  });
  wedgeHandler = useCode;
  if (preselect) form.product_id.value = preselect;
  setType(type);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]');
    if (btn.disabled) return;
    formError(form, '');
    const p = current();
    if (!p) { formError(form, 'Escolha o produto.'); return; }
    const q = parseQty(form.quantity.value);
    if (!form.quantity.value.trim()) { formError(form, 'Informe a quantidade.'); form.quantity.focus(); return; }
    if (!Number.isFinite(q) || q <= 0) { formError(form, 'Quantidade inválida. Use vírgula para decimais, por exemplo 12,5.'); form.quantity.focus(); return; }
    if (!form.date.value || form.date.value > today()) { formError(form, 'Confira a data: ela não pode ficar vazia nem ser no futuro.'); return; }
    const after = Math.round((Number(p.stock) + (type === 'entrada' ? q : -q)) * 1000) / 1000;
    if (after < 0) { formError(form, `Estoque insuficiente: há ${fmt(p.stock)} ${p.unit} de ${p.name}.`); return; }
    const price = form.unit_price && form.unit_price.value.trim() ? parseQty(form.unit_price.value) : null;
    if (price !== null && (!Number.isFinite(price) || price < 0)) { formError(form, 'Valor unitário inválido.'); return; }
    const isIn = type === 'entrada';
    const row = (k, v) => (v ? `<div class="cf-row"><span>${k}</span><strong>${v}</strong></div>` : '');
    const ok = await confirmDialog({
      title: isIn ? 'Confirmar entrada' : 'Confirmar saída',
      ok: isIn ? 'Confirmar entrada' : 'Confirmar saída',
      html: `<div class="cf-big ${type}">${isIn ? '+' : '−'}${fmt(q)} <small>${esc(p.unit)}</small></div>
        <div class="cf-list">
          ${row('Produto', esc(p.name))}
          ${row('Data', fmtDate(form.date.value))}
          ${row(isIn ? 'Fornecedor / origem' : 'Destino', esc(form.counterpart.value.trim()))}
          ${!isIn ? row('Talhão / área', esc(form.field.value.trim())) : ''}
          ${row('Nota fiscal', esc(form.invoice.value.trim()))}
          ${row('Lote', esc(form.lot.value.trim()))}
          ${price !== null ? row('Valor unitário', money(price)) : ''}
          ${row('Estoque agora', `${fmt(p.stock)} ${esc(p.unit)}`)}
          ${row('Estoque depois', `${fmt(after)} ${esc(p.unit)}`)}
        </div>
        ${after <= Number(p.min_stock || 0) && !isIn && Number(p.min_stock) > 0 ? '<p class="cf-warn">Depois desta saída o produto fica abaixo do estoque mínimo.</p>' : ''}`,
    });
    if (!ok) { form.quantity.focus(); return; }
    const body = Object.fromEntries(new FormData(form));
    body.type = type;
    body.client_ref = ref;
    if (type === 'entrada') delete body.field;
    submitting(form, async () => {
      const r = await api('/movements', { method: 'POST', body });
      ref = newRef();
      toast(r.duplicate
        ? 'Este lançamento já estava gravado; o envio repetido foi ignorado.'
        : `${isIn ? 'Entrada' : 'Saída'} de ${fmt(q)} ${p.unit} de ${p.name} registrada.`);
      await loadProducts();
      const keepDate = form.date.value;
      const keepProduct = form.product_id.value;
      form.reset();
      form.date.value = keepDate;
      form.product_id.value = keepProduct;
      updateHint();
      updatePreview();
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
      <div class="head-actions"><button class="btn" id="btn-scan-stock">${CAM_ICON} Escanear código</button> ${reportCan.estoque() ? `<a class="btn" href="#/relatorio?tipo=estoque">${REPORT_ICON} Relatório</a>` : ''} ${can('produtos.gerenciar') ? '<button class="btn primary" id="btn-new-product">+ Novo produto</button>' : ''}</div>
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
      && (!q || [p.name, p.subtype, p.active_ingredient, p.manufacturer, p.barcode].some((v) => (v || '').toLowerCase().includes(q))));
    $('#stock-list').innerHTML = list.length ? `<div class="table-wrap"><table class="stack">
      <thead><tr><th>Produto</th><th>Categoria</th><th class="num">Estoque</th><th class="num">Mínimo</th><th class="num">Entradas</th><th class="num">Saídas</th><th></th></tr></thead>
      <tbody>${list.map((p) => `<tr>
        <td><strong>${esc(p.name)}</strong>${!p.active ? ' <span class="tag off">inativo</span>' : ''}
          <div class="small muted">${esc([p.subtype, p.active_ingredient, p.manufacturer, p.barcode && `cód. ${p.barcode}`].filter(Boolean).join(' · '))}</div></td>
        <td><span class="tag cat">${esc(p.category)}</span></td>
        <td class="num">${p.low ? `<span class="tag low">${fmt(p.stock)} ${esc(p.unit)}</span>` : `<strong>${fmt(p.stock)}</strong> ${esc(p.unit)}`}</td>
        <td class="num muted">${p.min_stock ? fmt(p.min_stock) : '—'}</td>
        <td class="num muted">${fmt(p.entradas)}</td>
        <td class="num muted">${fmt(p.saidas)}</td>
        <td class="num row-actions">
          ${p.active && canMove ? `<a class="btn small" href="#/movimentar?produto=${p.id}">Movimentar</a>` : ''}
          ${can('historico.ver') ? `<a class="btn small" href="#/historico?produto=${p.id}">Histórico</a>` : ''}
          ${can('produtos.gerenciar') ? `<button class="btn small" data-edit="${p.id}">Editar</button>` : ''}
          ${can('auditoria.ver') ? `<a class="btn small" href="#/admin?aba=atividades&produto=${p.id}">Rastrear</a>` : ''}
        </td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">Nenhum produto encontrado.</p>';
  };
  ['#f-search', '#f-cat', '#f-low', '#f-inactive'].forEach((s) => $(s).addEventListener('input', draw));
  draw();
  $('#btn-new-product')?.addEventListener('click', () => openProduct(null));
  $('#stock-list').addEventListener('click', (e) => {
    const id = e.target.closest('[data-edit]')?.dataset.edit;
    if (id) openProduct(all.find((p) => String(p.id) === id));
  });
  $('#btn-scan-stock').addEventListener('click', async () => {
    const code = await openScanner();
    if (code) handleScannedCode(code);
  });
  wedgeHandler = handleScannedCode;
  if (params.get('novo') && can('produtos.gerenciar')) openProduct(null, { barcode: params.get('codigo') || '' });
}

// Depois de escanear em Estoque: produto conhecido vai para movimentar; código novo abre o cadastro.
async function handleScannedCode(code) {
  try {
    const p = await api(`/products/by-barcode/${encodeURIComponent(code)}`);
    if (p.active && (can('mov.entrada') || can('mov.saida'))) {
      toast(`${p.name}: saldo ${fmt(p.stock)} ${p.unit}.`);
      location.hash = `#/movimentar?produto=${p.id}`;
    } else if (can('produtos.gerenciar')) {
      openProduct(p);
    } else {
      toast(`${p.name}: saldo ${fmt(p.stock)} ${p.unit}.`);
    }
  } catch (e) {
    if (!/Nenhum produto/.test(e.message)) { toast(e.message, true); return; }
    if (can('produtos.gerenciar')) {
      openProduct(null, { barcode: code });
      toast('Código novo. Complete o cadastro (dá para ler a embalagem com IA).');
    } else {
      toast(`Nenhum produto com o código ${code}.`, true);
    }
  }
}

function openProduct(p, preset = {}) {
  const d = $('#dlg-product');
  const f = $('#product-form');
  f.reset();
  formError(f, '');
  f.category.innerHTML = state.me.categories.map((c) => `<option>${esc(c)}</option>`).join('');
  f.unit.innerHTML = state.me.units.map((u) => `<option value="${u}">${esc(UNIT_NAME[u] || u)}</option>`).join('');
  $('#product-title').textContent = p ? 'Editar produto' : 'Novo produto';
  $('#product-active-wrap').hidden = !p;
  f.dataset.id = p ? p.id : '';
  f.dataset.fromAi = '';
  f.querySelectorAll('.ai-filled').forEach((el) => el.classList.remove('ai-filled'));
  $('#ai-label-box').hidden = !(state.me.aiLabel && !p);
  $('#label-status').hidden = true;
  if (p) {
    ['name', 'category', 'subtype', 'unit', 'active_ingredient', 'manufacturer', 'barcode', 'notes'].forEach((k) => { f[k].value = p[k] || ''; });
    f.min_stock.value = p.min_stock ? String(p.min_stock).replace('.', ',') : '';
    f.active.checked = p.active;
  } else {
    f.category.value = state.me.categories.includes('Defensivo') ? 'Defensivo' : state.me.categories[0];
    f.unit.value = f.category.value === 'Grão' ? 'sc' : 'L';
    f.barcode.value = preset.barcode || '';
  }
  const toggle = () => f.querySelectorAll('.defensivo-only').forEach((el) => { el.hidden = f.category.value !== 'Defensivo'; });
  f.category.onchange = () => {
    toggle();
    if (!p && f.category.value === 'Grão') f.unit.value = 'sc';
  };
  toggle();
  d.showModal();
  // No celular, não abre o teclado sozinho (atrapalha ver o formulário e o botão da IA).
  if (!isPhone()) f.name.focus(); else d.scrollTop = 0;
}
$('#product-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target;
  const body = Object.fromEntries(new FormData(f));
  const id = f.dataset.id;
  if (id) body.active = f.active.checked;
  if (f.dataset.fromAi) body.from_ai = true;
  submitting(f, async () => {
    await api(id ? `/products/${id}` : '/products', { method: id ? 'PUT' : 'POST', body });
    $('#dlg-product').close();
    toast(id ? 'Produto atualizado.' : 'Produto cadastrado.');
    if (location.hash.includes('novo=1')) location.hash = '#/estoque'; else route();
  });
});

// ---------- câmera: código de barras ----------
// Usa o leitor nativo do navegador (Chrome/Android) quando existe; senão, a biblioteca ZXing.
// Para não aceitar leitura errada, o código só vale quando aparece igual em duas leituras
// seguidas e, se for EAN/UPC (o padrão das embalagens), com o dígito verificador correto.
const scanner = { stream: null, timer: null, resolve: null, active: false, starting: false, torch: false, last: null, hits: 0, frame: 0 };
const SCAN_FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'qr_code', 'data_matrix'];

// Dígito verificador GTIN (EAN-8, UPC-A, EAN-13, GTIN-14).
function gtinOk(code) {
  if (!/^\d+$/.test(code) || ![8, 12, 13, 14].includes(code.length)) return true; // não é GTIN: nada a conferir
  const d = code.split('').map(Number);
  const check = d.pop();
  const sum = d.reverse().reduce((acc, n, i) => acc + n * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}
function looksGtin(code) { return /^\d+$/.test(code) && [8, 12, 13, 14].includes(code.length); }

let audioCtx = null;
function beep() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.frequency.value = 1850;
    g.gain.setValueAtTime(0.0001, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.25, audioCtx.currentTime + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.12);
    o.connect(g).connect(audioCtx.destination);
    o.start();
    o.stop(audioCtx.currentTime + 0.13);
  } catch { /* sem som */ }
}

function loadZxing() {
  if (window.ZXing) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = '/vendor/zxing.min.js';
    el.onload = resolve;
    el.onerror = () => { el.remove(); reject(new Error('Não foi possível carregar o leitor de código de barras. Verifique a internet.')); };
    document.head.appendChild(el);
  });
}

let nativeDetector;
async function getNativeDetector() {
  if (nativeDetector !== undefined) return nativeDetector;
  nativeDetector = null;
  if ('BarcodeDetector' in window) {
    try {
      const supported = await window.BarcodeDetector.getSupportedFormats();
      const formats = SCAN_FORMATS.filter((f) => supported.includes(f));
      if (formats.includes('ean_13')) nativeDetector = new window.BarcodeDetector({ formats });
    } catch { /* usa o ZXing */ }
  }
  return nativeDetector;
}

let zx = null;
async function getZxing() {
  if (zx) return zx;
  await loadZxing();
  const Z = window.ZXing;
  const F = Z.BarcodeFormat;
  const hints = new Map();
  hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.CODE_128, F.CODE_39, F.ITF, F.QR_CODE, F.DATA_MATRIX]);
  hints.set(Z.DecodeHintType.TRY_HARDER, true);
  const reader = new Z.MultiFormatReader();
  reader.setHints(hints);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  zx = { Z, reader, canvas, ctx };
  return zx;
}

// Lê um quadro com o ZXing. Alterna entre: faixa central deitada (o normal), quadro inteiro
// e quadro girado 90° (código de pé, comum em galões e frascos).
function zxingDecode(video, mode) {
  const { Z, reader, canvas, ctx } = zx;
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return null;
  let sx = 0; let sy = 0; let sw = vw; let sh = vh;
  if (mode === 0) { sw = Math.round(vw * 0.9); sh = Math.round(vh * 0.55); sx = (vw - sw) / 2; sy = (vh - sh) / 2; }
  const scale = Math.min(1, 1100 / Math.max(sw, sh));
  const w = Math.round(sw * scale);
  const h = Math.round(sh * scale);
  const rotate = mode === 2;
  canvas.width = rotate ? h : w;
  canvas.height = rotate ? w : h;
  ctx.save();
  if (rotate) { ctx.translate(h, 0); ctx.rotate(Math.PI / 2); }
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, w, h);
  ctx.restore();
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const lum = new Uint8ClampedArray(canvas.width * canvas.height);
  for (let i = 0, j = 0; i < data.length; i += 4, j++) lum[j] = (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000;
  try {
    const bitmap = new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.RGBLuminanceSource(lum, canvas.width, canvas.height)));
    return reader.decode(bitmap).getText();
  } catch {
    return null;
  } finally {
    reader.reset();
  }
}

async function decodeFrame(video) {
  const native = await getNativeDetector();
  if (native) {
    try {
      const found = await native.detect(video);
      const best = found.find((b) => /^(ean|upc)/.test(b.format)) || found[0];
      if (best?.rawValue) return best.rawValue;
    } catch { /* tenta o ZXing neste quadro */ }
    // O leitor nativo às vezes falha com código pequeno; a cada 4 quadros tenta o ZXing também.
    if (scanner.frame % 4 !== 3) return null;
    try { await getZxing(); } catch { return null; }
  }
  return zxingDecode(video, [0, 1, 0, 2][scanner.frame % 4]);
}

function scanStatus(msg, isError = false) {
  const el = $('#scan-status');
  el.textContent = msg;
  el.classList.toggle('error', isError);
  $('#scan-retry').hidden = !isError || !scanner.resolve || !window.isSecureContext;
}

function stopScanner() {
  scanner.active = false;
  clearTimeout(scanner.timer);
  scanner.stream?.getTracks().forEach((t) => t.stop());
  scanner.stream = null;
  scanner.torch = false;
  $('#scan-torch').hidden = true;
  $('#scan-torch').classList.remove('on');
  $('#scan-video').srcObject = null;
}

function finishScan(code) {
  if (!scanner.resolve) return;
  const resolve = scanner.resolve;
  scanner.resolve = null;
  stopScanner();
  if ($('#dlg-scan').open) $('#dlg-scan').close();
  resolve(code || null);
}

function openScanner() {
  if (scanner.resolve) finishScan(null);
  const d = $('#dlg-scan');
  d.classList.remove('ok');
  $('#scan-manual').reset();
  delete $('#scan-manual').dataset.confirm;
  scanStatus('Abrindo a câmera…');
  d.showModal();
  // Desbloqueia o som (iPhone só permite depois de um toque).
  try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume(); } catch { /* sem som */ }
  const result = new Promise((resolve) => { scanner.resolve = resolve; });
  startCamera();
  return result;
}

function accept(code) {
  scanner.active = false;
  $('#dlg-scan').classList.add('ok');
  navigator.vibrate?.(80);
  beep();
  scanStatus(`Código lido: ${code}`);
  setTimeout(() => finishScan(code), 350);
}

async function startCamera() {
  const video = $('#scan-video');
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    scanStatus('A câmera só funciona com o site aberto em HTTPS. Digite o número do código abaixo.', true);
    return;
  }
  if (scanner.starting) return;
  scanner.starting = true;
  stopScanner();
  try {
    try {
      scanner.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false,
      });
    } catch (e) {
      if (e.name !== 'OverconstrainedError') throw e;
      scanner.stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    }
    if (!scanner.resolve) { stopScanner(); return; } // fechou enquanto pedia permissão
    const track = scanner.stream.getVideoTracks()[0];
    const caps = track.getCapabilities?.() || {};
    if (caps.focusMode?.includes('continuous')) track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
    $('#scan-torch').hidden = !caps.torch;
    track.addEventListener('ended', () => {
      if (scanner.resolve && scanner.active) { scanner.active = false; scanStatus('A câmera foi interrompida.', true); }
    });
    video.srcObject = scanner.stream;
    await video.play();
    if (!(await getNativeDetector()) && !zx) {
      scanStatus('Preparando o leitor…');
      await getZxing();
    }
    if (!scanner.resolve) { stopScanner(); return; }
    scanStatus('Aponte para o código de barras. Pode ser deitado ou em pé.');
    scanner.active = true;
    scanner.last = null;
    scanner.hits = 0;
    const tick = async () => {
      if (!scanner.active) return;
      scanner.frame++;
      let code = null;
      try { code = await decodeFrame(video); } catch { /* quadro ruim; tenta o próximo */ }
      if (!scanner.active) return;
      code = code?.trim().replace(/\s/g, '') || null;
      if (code && looksGtin(code) && !gtinOk(code)) code = null; // leitura falha: descarta
      if (code) {
        if (code === scanner.last) scanner.hits++; else { scanner.last = code; scanner.hits = 1; }
        // Confirma com uma segunda leitura igual (evita trocar um número).
        if (scanner.hits >= 2) { accept(code); return; }
        scanStatus('Lendo… segure firme.');
      }
      scanner.timer = setTimeout(tick, code ? 40 : 90);
    };
    tick();
  } catch (e) {
    stopScanner();
    const msg = e.name === 'NotAllowedError' ? 'Permissão da câmera negada. Libere a câmera para este site nas configurações do navegador, ou digite o código abaixo.'
      : e.name === 'NotFoundError' ? 'Nenhuma câmera encontrada. Digite o código abaixo.'
        : e.name === 'NotReadableError' ? 'A câmera está sendo usada por outro aplicativo. Feche-o e toque em "Tentar de novo".'
          : `Não foi possível usar a câmera (${e.message}). Digite o código abaixo.`;
    scanStatus(msg, true);
  } finally {
    scanner.starting = false;
  }
}

$('#scan-close').addEventListener('click', () => finishScan(null));
$('#dlg-scan').addEventListener('close', () => finishScan(null));
$('#scan-retry').addEventListener('click', () => { scanStatus('Abrindo a câmera…'); startCamera(); });
$('#scan-torch').addEventListener('click', async () => {
  const track = scanner.stream?.getVideoTracks()[0];
  if (!track) return;
  try {
    await track.applyConstraints({ advanced: [{ torch: !scanner.torch }] });
    scanner.torch = !scanner.torch;
    $('#scan-torch').classList.toggle('on', scanner.torch);
  } catch { $('#scan-torch').hidden = true; }
});
// Ao trocar de aplicativo, a câmera é desligada; ao voltar, liga de novo.
document.addEventListener('visibilitychange', () => {
  if (!scanner.resolve) return;
  if (document.hidden) stopScanner();
  else if ($('#dlg-scan').open) { scanStatus('Abrindo a câmera…'); startCamera(); }
});
$('#scan-manual').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target;
  const code = f.code.value.replace(/\s/g, '');
  if (!code) return;
  if (!/^[A-Za-z0-9-]{1,64}$/.test(code)) { scanStatus('Use só números e letras, sem símbolos.', true); return; }
  if (looksGtin(code) && !gtinOk(code) && f.dataset.confirm !== code) {
    f.dataset.confirm = code;
    scanStatus('O último dígito não confere com os demais: confira o número na embalagem. Se estiver certo, toque em "Usar" de novo.', true);
    return;
  }
  finishScan(code);
});

// Leitor de código de barras USB/Bluetooth no computador: ele "digita" o código rápido e
// aperta Enter. Fora de campos de texto, isso é tratado como uma leitura (Estoque e Movimentar).
const wedge = { buf: '', last: 0 };
document.addEventListener('keydown', (e) => {
  if (!wedgeHandler || e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target;
  if (t.closest?.('input, textarea, [contenteditable], dialog')) return;
  const now = performance.now();
  if (now - wedge.last > 60) wedge.buf = '';
  wedge.last = now;
  if (e.key === 'Enter') {
    const code = wedge.buf;
    wedge.buf = '';
    if (code.length >= 6) { e.preventDefault(); beep(); wedgeHandler(code); }
    return;
  }
  if (e.key.length === 1 && /[A-Za-z0-9-]/.test(e.key)) wedge.buf += e.key;
});

// No campo de código do cadastro, o Enter do leitor USB não deve salvar o formulário.
async function checkBarcodeField() {
  const f = $('#product-form');
  const code = f.barcode.value.replace(/\s/g, '');
  f.barcode.value = code;
  formError(f, '');
  if (!code) return;
  if (looksGtin(code) && !gtinOk(code)) { formError(f, `Confira o código ${code}: o último dígito não confere com os demais.`); return; }
  try {
    const other = await api(`/products/by-barcode/${encodeURIComponent(code)}`);
    if (String(other.id) !== f.dataset.id && other.active) formError(f, `Atenção: esse código já está no produto "${other.name}".`);
  } catch { /* código livre */ }
}
$('#product-form').barcode.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); checkBarcodeField(); }
});
$('#product-form').barcode.addEventListener('change', checkBarcodeField);
// Escanear dentro do cadastro de produto.
$('#btn-scan-barcode').addEventListener('click', async () => {
  const f = $('#product-form');
  const code = await openScanner();
  if (!code) return;
  f.barcode.value = code;
  checkBarcodeField();
});

// ---------- IA: ler a embalagem por foto ----------
// Reduz a foto no próprio celular antes de enviar (mais rápido e mais barato), sem usar URLs blob:.
async function photoToDataUrl(file, max = 1600) {
  let source;
  let w;
  let h;
  try {
    source = await createImageBitmap(file, { imageOrientation: 'from-image' });
    w = source.width; h = source.height;
  } catch {
    const dataUrl = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(new Error('Não foi possível abrir a foto.'));
      r.readAsDataURL(file);
    });
    source = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Formato de foto não suportado. Use JPEG ou PNG.'));
      img.src = dataUrl;
    });
    w = source.naturalWidth; h = source.naturalHeight;
  }
  const scale = Math.min(1, max / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  source.close?.();
  return canvas.toDataURL('image/jpeg', 0.85);
}

function labelStatus(msg, { error = false, thumb } = {}) {
  const box = $('#label-status');
  box.hidden = false;
  box.classList.toggle('error', error);
  if (thumb) $('#label-thumb').src = thumb;
  $('#label-msg').textContent = msg;
}

$('#btn-read-label').addEventListener('click', () => $('#label-file').click());
$('#label-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const f = $('#product-form');
  const btn = $('#btn-read-label');
  btn.disabled = true;
  formError(f, '');
  try {
    const image = await photoToDataUrl(file);
    labelStatus('Lendo a embalagem…', { thumb: image });
    const d = await api('/ai/label', { method: 'POST', body: { image } });
    const filled = [];
    const set = (field, value) => {
      if (!value) return;
      f[field].value = value;
      f[field].classList.add('ai-filled');
      filled.push(field);
    };
    if (d.categoria && state.me.categories.includes(d.categoria)) { f.category.value = d.categoria; f.category.onchange(); }
    set('name', d.nome_comercial);
    set('subtype', d.classe);
    set('active_ingredient', d.principio_ativo);
    set('manufacturer', d.fabricante);
    if (d.unidade && state.me.units.includes(d.unidade)) set('unit', d.unidade);
    if (d.codigo_barras && !f.barcode.value) set('barcode', d.codigo_barras);
    const extra = [d.conteudo_embalagem && `Embalagem: ${d.conteudo_embalagem}`, d.registro_mapa && `Registro MAPA: ${d.registro_mapa}`].filter(Boolean).join('. ');
    if (extra && !f.notes.value.includes(extra)) set('notes', f.notes.value ? `${f.notes.value}\n${extra}` : extra);
    f.dataset.fromAi = '1';
    let msg = filled.length ? 'Pronto! Confira os campos destacados antes de salvar.' : 'Não consegui ler os dados. Tente outra foto, de frente e com boa luz.';
    if (d.observacao) msg += ` ${d.observacao}`;
    labelStatus(msg, { error: !filled.length });
    if (d.ja_cadastrado) formError(f, d.ja_cadastrado.name ? `Atenção: parece que esse produto já está cadastrado como "${d.ja_cadastrado.name}".` : 'Atenção: parece que esse produto já está cadastrado em uma categoria que seu cargo não vê.');
  } catch (ex) {
    labelStatus(ex.message, { error: true });
  } finally {
    btn.disabled = false;
  }
});
$('#product-form').addEventListener('input', (e) => e.target.classList?.remove('ai-filled'));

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
      <div>${reportCan.historico() ? `<a class="btn" id="btn-csv" href="#/relatorio?tipo=historico">${REPORT_ICON} Relatório</a>` : ''}</div>
    </div>
    <div class="card">
      <details class="filter-box"${isPhone() ? '' : ' open'}><summary>Filtros</summary>
      <form class="filters" id="hist-filters">
        <label>Produto<select name="product_id"><option value="">Todos</option>${products.map((p) => `<option value="${p.id}">${esc(p.name)}${p.active ? '' : ' (inativo)'}</option>`).join('')}</select></label>
        <label>Categoria<select name="category"><option value="">Todas</option>${state.me.categories.map((c) => `<option>${esc(c)}</option>`).join('')}</select></label>
        <label>Tipo<select name="type"><option value="">Entradas e saídas</option><option value="entrada">Entradas</option><option value="saida">Saídas</option></select></label>
        <label>De<input type="date" name="from" value="${defFrom}"></label>
        <label>Até<input type="date" name="to"></label>
        <label class="check"><input type="checkbox" name="canceled" value="1"> Incluir canceladas</label>
      </form></details>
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
    const p = products.find((x) => String(x.id) === form.product_id.value);
    const [rows, sum] = await Promise.all([api(`/movements?limit=1000&${qs()}`), p ? api(`/movements/summary?${qs()}`) : null]);
    if (mine !== seq) return; // um filtro mais novo já foi aplicado
    $('#hist-list').innerHTML = movementTable(rows, { cancel: can('mov.cancelar') });
    const more = rows.length >= 1000 ? ' Mostrando os 1000 lançamentos mais recentes; diminua o período para ver os anteriores.' : '';
    if (p) {
      // Totais calculados no servidor sobre todos os lançamentos do filtro (não só os listados).
      const t = sum.products[0] || { entradas: 0, saidas: 0 };
      $('#hist-summary').innerHTML = `<p>${esc(p.name)} — no período: entradas <strong>${fmt(t.entradas)} ${esc(p.unit)}</strong>, saídas <strong>${fmt(t.saidas)} ${esc(p.unit)}</strong>. Estoque atual: <strong>${fmt(p.stock)} ${esc(p.unit)}</strong>.${more}</p>`;
    } else {
      $('#hist-summary').innerHTML = more ? `<p>${more.trim()}</p>` : '';
    }
    const csv = $('#btn-csv');
    if (csv) csv.href = `#/relatorio?tipo=historico&${qs()}`;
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
  return `<div class="table-wrap"><table class="stack">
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

// ---------- relatórios (documento para ler no celular e imprimir em A4 / salvar PDF) ----------
const PRINT_ICON = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 9V3h10v6M7 18H5a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><path d="M7 14h10v7H7z"/></svg>';
const REPORT_ICON = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6M9 9h1"/></svg>';
const reportCan = { estoque: () => can('estoque.ver'), historico: () => can('historico.ver') && can('historico.exportar'), rastreio: () => can('auditoria.ver') };
const nowBR = () => new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' });
// Número do documento: data e hora da emissão (ajuda a identificar a versão impressa).
const docNumber = (prefix) => `${prefix}-${new Date().toLocaleString('sv-SE', { timeZone: 'America/Sao_Paulo' }).replace(/\D/g, '').slice(0, 12)}`;

function docShell({ title, code, wide, meta, scope, summary, sections, notes, back }) {
  return `
    <div class="report-toolbar">
      <a class="btn" href="${back}">← Voltar</a>
      <button class="btn primary" type="button" id="btn-print">${PRINT_ICON} Imprimir ou salvar PDF</button>
    </div>
    <div class="paper-wrap">
    <article class="doc ${wide ? 'wide' : ''}">
      <header class="doc-head">
        <div class="doc-brand">
          <img src="logo.webp" alt="Fazenda Leiria" width="900" height="470">
          <div class="doc-sys">Controle de Estoque</div>
        </div>
        <dl class="doc-meta">
          <div><dt>Documento</dt><dd>${esc(code)}</dd></div>
          ${meta.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join('')}
          <div><dt>Emitido por</dt><dd>${esc(state.me.name)}</dd></div>
          <div><dt>Emissão</dt><dd>${nowBR()}</dd></div>
        </dl>
      </header>
      <div class="doc-titlebar">
        <h1>${esc(title)}</h1>
        ${scope ? `<p>${scope}</p>` : ''}
      </div>
      <div class="doc-summary">${summary.map((k) => `<div class="${k.tone ? `t-${k.tone}` : ''}"><span>${esc(k.label)}</span><strong>${k.value}</strong></div>`).join('')}</div>
      ${sections.map((sec, i) => `<section class="doc-sec">
        <h2><span>${i + 1}</span>${esc(sec.title)}${sec.count != null ? `<small>${sec.count}</small>` : ''}</h2>
        ${sec.html}
      </section>`).join('')}
      ${notes ? `<p class="doc-notes"><strong>Observações:</strong> ${notes}</p>` : ''}
      <footer class="doc-sign">
        <div><i></i><span>Responsável pela conferência</span></div>
        <div><i></i><span>Assinatura</span></div>
        <div><i></i><span>Data</span></div>
      </footer>
      <p class="doc-foot">Documento emitido pelo sistema de Controle de Estoque da Fazenda Leiria · ${esc(code)}</p>
    </article>
    </div>`;
}

// Tabela com colunas de largura fixa (proporções corretas na tela e no papel).
// cols: [{ h, w (mm ou %), num, cls }]; rows: html de <tr>
function docTable(cols, body, { compact } = {}) {
  return `<table class="doc-table stack${compact ? ' compact' : ''}">
    <colgroup>${cols.map((c) => `<col${c.w ? ` width="${c.w}"` : ''}>`).join('')}</colgroup>
    <thead><tr>${cols.map((c) => `<th class="${c.num ? 'num' : ''} ${c.cls || ''}">${c.h}</th>`).join('')}</tr></thead>
    ${body}
  </table>`;
}
const stTag = (tone, text) => `<span class="st st-${tone}">${text}</span>`;
const prodLine = (p) => `<span class="p-name">${esc(p.name)}</span>${[p.subtype, p.active_ingredient].filter(Boolean).length ? `<span class="p-sub">${esc([p.subtype, p.active_ingredient].filter(Boolean).join(' · '))}</span>` : ''}`;
// Só datas que existem (o servidor ignora filtro com data inválida; o relatório não pode dizer outra coisa).
const isoOk = (v) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v || '')) return '';
  const [y, m, d] = v.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return y >= 2000 && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? v : '';
};
const describePeriod = (f) => {
  const from = isoOk(f.get('from'));
  const to = isoOk(f.get('to'));
  return esc(from || to ? `${from ? fmtDate(from) : 'início'} a ${fmtDate(to || today())}` : 'Todo o período');
};

async function renderReport(main, params) {
  const tipo = reportCan[params.get('tipo')] ? params.get('tipo') : 'estoque';
  if (!reportCan[tipo]()) throw new Error('Seu cargo não tem acesso a este relatório.');
  const filters = new URLSearchParams(params);
  filters.delete('tipo');

  if (tipo === 'estoque') {
    const products = await api('/products');
    const situ = (p) => (p.stock <= 0 ? stTag('danger', 'Zerado') : p.low ? stTag('warn', 'Abaixo do mínimo') : stTag('ok', 'Regular'));
    const attention = products.filter((p) => p.stock <= 0 || p.low).sort((a, b) => a.stock - b.stock);
    const cats = [...new Set(products.map((p) => p.category))];
    const grains = products.filter((p) => p.category === 'Grão');
    const nLow = products.filter((p) => p.low && p.stock > 0).length;
    const nZero = products.filter((p) => p.stock <= 0).length;
    main.innerHTML = docShell({
      title: 'Relatório de Posição de Estoque',
      code: docNumber('EST'),
      meta: [['Posição em', fmtDate(today())]],
      scope: `Saldo de todos os produtos ativos${state.me.allowedCategories ? ` (categorias: ${esc(state.me.categories.join(', '))})` : ''}, calculado a partir das entradas e saídas válidas.`,
      back: '#/estoque',
      summary: [
        ...grains.map((g) => ({ label: `${g.name}`, value: `${fmt(g.stock)} <small>${esc(g.unit)}</small>` })),
        { label: 'Produtos ativos', value: fmt(products.length) },
        { label: 'Abaixo do mínimo', value: fmt(nLow), tone: nLow ? 'warn' : '' },
        { label: 'Zerados', value: fmt(nZero), tone: nZero ? 'danger' : '' },
      ],
      sections: [
        {
          title: 'Itens que precisam de reposição',
          count: attention.length ? plural(attention.length, 'item', 'itens') : null,
          html: attention.length ? docTable([
            { h: 'Produto' }, { h: 'Categoria', w: '15%' }, { h: 'Estoque', w: '13%', num: 1 }, { h: 'Mínimo', w: '13%', num: 1 }, { h: 'Repor até o mínimo', w: '17%', num: 1 },
          ], `<tbody>${attention.map((p) => `<tr>
              <td>${prodLine(p)}</td><td>${esc(p.category)}</td>
              <td class="num ${p.stock <= 0 ? 'c-danger' : 'c-warn'}">${fmt(p.stock)} ${esc(p.unit)}</td>
              <td class="num">${p.min_stock ? `${fmt(p.min_stock)} ${esc(p.unit)}` : '—'}</td>
              <td class="num"><strong>${p.min_stock ? `${fmt(Math.max(0, Math.round((p.min_stock - p.stock) * 1000) / 1000))} ${esc(p.unit)}` : '—'}</strong></td></tr>`).join('')}</tbody>`)
            : '<p class="doc-empty">Nenhum produto abaixo do estoque mínimo.</p>',
        },
        {
          title: 'Posição do estoque por produto',
          count: plural(products.length, 'produto', 'produtos'),
          html: docTable([
            { h: 'Produto' }, { h: 'Estoque', w: '15%', num: 1 }, { h: 'Mínimo', w: '13%', num: 1 }, { h: 'Situação', w: '17%' }, { h: 'Última mov.', w: '13%', cls: 'c' },
          ], cats.map((c) => { const list = products.filter((p) => p.category === c); return `<tbody>
              <tr class="grp"><td colspan="5">${esc(c)} <span>${plural(list.length, 'item', 'itens')}</span></td></tr>
              ${list.map((p) => `<tr>
                <td>${prodLine(p)}</td>
                <td class="num"><strong>${fmt(p.stock)}</strong> ${esc(p.unit)}</td>
                <td class="num">${p.min_stock ? `${fmt(p.min_stock)} ${esc(p.unit)}` : '—'}</td>
                <td>${situ(p)}</td>
                <td class="c">${p.lastDate ? fmtDate(p.lastDate) : '—'}</td></tr>`).join('')}</tbody>`; }).join('')),
        },
      ],
      notes: 'Estoque = entradas − saídas registradas no sistema. Lançamentos cancelados não entram no saldo. Confira fisicamente os itens da seção 1 antes de emitir pedidos de compra.',
    });
  }

  if (tipo === 'historico') {
    const [rows, products, sum] = await Promise.all([api(`/movements?limit=2000&${filters}`), api('/products?all=1'), api(`/movements/summary?${filters}`)]);
    const values = can('valores.ver');
    const prod = products.find((p) => String(p.id) === filters.get('product_id'));
    const scope = [
      prod ? `Produto: <strong>${esc(prod.name)}</strong>` : '',
      filters.get('category') ? `Categoria: <strong>${esc(filters.get('category'))}</strong>` : '',
      filters.get('type') ? `Tipo: <strong>${filters.get('type') === 'entrada' ? 'somente entradas' : 'somente saídas'}</strong>` : '',
      filters.get('canceled') === '1' ? 'Inclui lançamentos cancelados' : '',
    ].filter(Boolean).join(' · ');
    // Totais vêm do servidor, somados sobre todos os lançamentos do filtro (a lista abaixo tem limite).
    const anyCanceled = rows.some((r) => r.canceled) || sum.canceled > 0;
    const tot = sum.products.map((t) => ({ name: t.name, category: t.category, unit: t.unit, e: t.entradas, s: t.saidas, n: t.n }))
      .sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
    const sumValue = sum.valor || 0;
    const truncated = rows.length >= 2000;
    // Larguras somam 100%: o que sobra (sem valores / sem canceladas) vai para Produto e Origem/destino.
    const spare = (values ? 0 : 17) + (anyCanceled ? 0 : 11);
    const cols = [
      { h: 'Data', w: '8%', cls: 'c' }, { h: 'Tipo', w: '6%' }, { h: 'Produto', w: `${19 + Math.round(spare * 0.55)}%` },
      { h: 'Quantidade', w: '9%', num: 1 }, { h: 'Origem / destino', w: `${15 + Math.round(spare * 0.45)}%` }, { h: 'NF / lote', w: '10%' },
      ...(values ? [{ h: 'Valor unit.', w: '8%', num: 1 }, { h: 'Valor total', w: '9%', num: 1 }] : []),
      { h: 'Responsável', w: '11%' },
      ...(anyCanceled ? [{ h: 'Situação', w: '11%' }] : []),
    ];
    main.innerHTML = docShell({
      title: 'Relatório de Movimentações de Estoque',
      code: docNumber('MOV'),
      wide: true,
      meta: [['Período', describePeriod(filters)]],
      scope: scope || 'Todas as entradas e saídas válidas do período.',
      back: `#/historico?${filters}`,
      summary: [
        { label: 'Lançamentos', value: fmt(sum.total) },
        { label: 'Entradas', value: fmt(sum.entradas) },
        { label: 'Saídas', value: fmt(sum.saidas) },
        { label: 'Produtos movimentados', value: fmt(tot.length) },
        ...(sum.canceled ? [{ label: 'Cancelados', value: fmt(sum.canceled), tone: 'danger' }] : []),
        ...(values && sumValue ? [{ label: 'Valor lançado', value: money(sumValue) }] : []),
      ],
      sections: [
        {
          title: 'Resumo por produto',
          count: plural(tot.length, 'produto', 'produtos'),
          html: tot.length ? `<div class="doc-narrow">${docTable([
            { h: 'Produto' }, { h: 'Categoria', w: '16%' }, { h: 'Lanç.', w: '8%', num: 1 }, { h: 'Entradas', w: '15%', num: 1 }, { h: 'Saídas', w: '15%', num: 1 }, { h: 'Saldo do período', w: '17%', num: 1 },
          ], `<tbody>${tot.map((t) => { const bal = Math.round((t.e - t.s) * 1000) / 1000; return `<tr>
              <td><span class="p-name">${esc(t.name)}</span></td><td>${esc(t.category)}</td><td class="num">${t.n}</td>
              <td class="num">${t.e ? `${fmt(t.e)} ${esc(t.unit)}` : '—'}</td><td class="num">${t.s ? `${fmt(t.s)} ${esc(t.unit)}` : '—'}</td>
              <td class="num"><strong class="${bal < 0 ? 'c-saida' : ''}">${bal > 0 ? '+' : ''}${fmt(bal)} ${esc(t.unit)}</strong></td></tr>`; }).join('')}</tbody>`, { compact: true })}</div>`
            : '<p class="doc-empty">Nenhum lançamento no período.</p>',
        },
        {
          title: 'Lançamentos',
          count: truncated ? `os 2000 mais recentes de ${fmt(sum.total + sum.canceled)}` : plural(rows.length, 'lançamento', 'lançamentos'),
          html: rows.length ? docTable(cols, `<tbody>${rows.map((r) => `<tr class="${r.canceled ? 'cx' : ''}">
              <td class="c">${fmtDate(r.date)}</td>
              <td class="${r.type === 'entrada' ? 'c-entrada' : 'c-saida'}"><strong>${r.type === 'entrada' ? 'Entrada' : 'Saída'}</strong></td>
              <td><span class="p-name">${esc(r.product_name)}</span>${r.notes ? `<span class="p-sub">${esc(r.notes)}</span>` : ''}</td>
              <td class="num"><strong>${r.type === 'saida' ? '−' : '+'}${fmt(r.quantity)}</strong> ${esc(r.unit)}</td>
              <td>${esc(r.counterpart || '—')}${r.field ? `<span class="p-sub">${esc(r.field)}</span>` : ''}</td>
              <td>${esc(r.invoice || '—')}${r.lot ? `<span class="p-sub">Lote ${esc(r.lot)}</span>` : ''}</td>
              ${values ? `<td class="num">${r.unit_price == null ? '—' : money(r.unit_price)}</td><td class="num">${r.unit_price == null ? '—' : money(Number(r.unit_price) * Number(r.quantity))}</td>` : ''}
              <td>${esc(r.user_name || '—')}</td>
              ${anyCanceled ? `<td>${r.canceled ? `${stTag('danger', 'Cancelado')}<span class="p-sub">${esc(r.cancel_reason || '')}</span>` : '<span class="p-sub">Válido</span>'}</td>` : ''}
            </tr>`).join('')}</tbody>`) : '<p class="doc-empty">Nenhum lançamento encontrado.</p>',
        },
      ],
      notes: [anyCanceled ? 'Lançamentos cancelados aparecem riscados, com o motivo, e não entram nos totais.' : '',
        truncated ? 'A lista mostra os 2000 lançamentos mais recentes; o resumo e os totais consideram todos os lançamentos do período. Para listar todos, emita o relatório com um período menor.' : ''].filter(Boolean).join(' ') || null,
    });
  }

  if (tipo === 'rastreio') {
    const [rows, products, users] = await Promise.all([
      api(`/audit?limit=5000&${filters}`),
      api('/products?all=1').catch(() => []),
      can('usuarios.gerenciar') ? api('/users') : [],
    ]);
    const groups = { alteracoes: 'Alterações de estoque e cadastros', estoque: 'Estoque', produtos: 'Produtos', usuarios: 'Usuários e cargos', acessos: 'Acessos e senhas', ia: 'Uso da IA' };
    const prod = products.find((p) => String(p.id) === filters.get('product_id'));
    const user = users.find((u) => String(u.id) === filters.get('user_id'));
    const scope = [
      filters.get('action') ? `Ações: <strong>${esc(groups[filters.get('action')] || filters.get('action'))}</strong>` : 'Todas as ações',
      prod ? `Produto: <strong>${esc(prod.name)}</strong>` : '',
      user ? `Pessoa: <strong>${esc(user.name)}</strong>` : '',
      filters.get('q') ? `Busca: <strong>“${esc(filters.get('q'))}”</strong>` : '',
    ].filter(Boolean).join(' · ');
    main.innerHTML = docShell({
      title: 'Relatório de Rastreio de Atividades',
      code: docNumber('RAS'),
      wide: true,
      meta: [['Período', describePeriod(filters)]],
      scope,
      back: `#/admin?aba=atividades${filters.get('product_id') ? `&produto=${filters.get('product_id')}` : ''}`,
      summary: [
        { label: 'Registros', value: fmt(rows.length) },
        { label: 'Pessoas', value: fmt(new Set(rows.map((r) => r.user_name).filter(Boolean)).size) },
        { label: 'Produtos envolvidos', value: fmt(new Set(rows.map((r) => r.product_id).filter(Boolean)).size) },
      ],
      sections: [{
        title: 'Registro de atividades',
        count: `${plural(rows.length, 'registro', 'registros')}${rows.length >= 5000 ? ' (os 5000 mais recentes)' : ''}`,
        html: rows.length ? docTable([
          { h: 'Data e hora', w: '11%', cls: 'c' }, { h: 'Responsável', w: '12%' }, { h: 'Ação', w: '15%' }, { h: 'Produto', w: '15%' }, { h: 'Detalhes' }, { h: 'Aparelho', w: '9%' },
        ], `<tbody>${rows.map((r) => `<tr>
            <td class="c">${fmtDateTime(r.created_at)}</td>
            <td><span class="p-name">${esc(r.user_name || '—')}</span></td>
            <td class="act-${esc(r.action.split('.')[0])}">${esc(ACTIONS[r.action] || r.action)}</td>
            <td>${esc(r.product_name || '—')}</td>
            <td class="det">${esc(r.details || '')}</td>
            <td>${esc(r.device || '—')}</td></tr>`).join('')}</tbody>`) : '<p class="doc-empty">Nenhuma atividade encontrada.</p>',
      }],
      notes: 'Registros gerados automaticamente pelo sistema; não podem ser apagados nem editados.',
    });
  }

  $('#btn-print').addEventListener('click', () => window.print());
}

// ---------- administração ----------
const adminCache = { roles: [], permissions: [], categories: [] };

async function renderAdmin(main, params) {
  const tabs = [
    can('usuarios.gerenciar') && ['usuarios', 'Usuários'],
    can('usuarios.gerenciar') && ['cargos', 'Cargos'],
    can('auditoria.ver') && ['atividades', 'Rastreio de atividades'],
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
  if (tab === 'atividades') await renderAudit(body, params);
}

async function renderUsers(body) {
  const users = await api('/users');
  body.innerHTML = `
    <div class="card">
      <div class="card-head"><h2>Usuários</h2><button class="btn primary" id="btn-new-user">+ Novo usuário</button></div>
      <div class="table-wrap"><table class="stack">
      <thead><tr><th>Nome</th><th>Usuário</th><th>Cargo</th><th>Situação</th><th>Último acesso</th><th></th></tr></thead>
      <tbody>${users.map((u) => `<tr>
        <td>${esc(u.name)}${u.is_master ? ' <span class="tag master">Master</span>' : ''}${u.id === state.me.id ? ' <span class="tag cat">você</span>' : ''}</td><td>${esc(u.username)}</td>
        <td>${esc(u.role_name || '—')}</td>
        <td>${u.active ? (u.must_change_password ? '<span class="tag low">senha provisória</span>' : '<span class="tag entrada">ativo</span>') : '<span class="tag off">bloqueado</span>'}</td>
        <td class="small muted">${fmtDateTime(u.last_login)}</td>
        <td class="num">${u.is_master && u.id !== state.me.id ? '<span class="small muted">protegido</span>' : `<button class="btn small" data-user="${u.id}">Editar</button>`}</td>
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
  const master = !!u?.is_master;
  f.role_id.disabled = master;
  $('#user-active-wrap').hidden = !u || master;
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
  const body = { name: f.name.value };
  if (!f.role_id.disabled) body.role_id = Number(f.role_id.value);
  if (f.password.value) body.password = f.password.value;
  if (id) { if (!$('#user-active-wrap').hidden) body.active = f.active.checked; } else body.username = f.username.value;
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

async function renderAudit(body, params) {
  const [users, products] = await Promise.all([
    can('usuarios.gerenciar') ? api('/users') : [],
    api('/products?all=1').catch(() => []),
  ]);
  const presetProduct = params.get('produto') || '';
  body.innerHTML = `
    <div class="card">
      <div class="card-head audit-head">
        <div><h2>Rastreio de atividades</h2><p class="small muted">Quem fez cada alteração no estoque, nos produtos e nos acessos, quando e de qual aparelho. Os registros não podem ser apagados nem editados.</p></div>
        <a class="btn" id="audit-csv" href="#">${REPORT_ICON} Relatório</a>
      </div>
      <details class="filter-box"${isPhone() ? '' : ' open'}><summary>Filtros</summary>
      <form class="filters" id="audit-filters">
        <label>O quê<select name="action">
          <option value="alteracoes">Alterações (estoque e cadastros)</option>
          <option value="estoque">Estoque: entradas, saídas e cancelamentos</option>
          <option value="produtos">Produtos: cadastros e edições</option>
          <option value="usuarios">Usuários e cargos</option>
          <option value="acessos">Acessos e senhas</option>
          <option value="ia">Uso da IA</option>
          <option value="">Tudo</option>
        </select></label>
        <label>Produto<select name="product_id"><option value="">Todos</option>${products.map((p) => `<option value="${p.id}">${esc(p.name)}${p.active ? '' : ' (inativo)'}</option>`).join('')}</select></label>
        ${users.length ? `<label>Pessoa<select name="user_id"><option value="">Todas</option>${users.map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join('')}</select></label>` : ''}
        <label>Buscar<input type="search" name="q" placeholder="NF, lote, talhão, nome…" maxlength="80"></label>
        <label>De<input type="date" name="from"></label>
        <label>Até<input type="date" name="to"></label>
      </form></details>
      <div id="audit-summary" class="small muted"></div>
      <div id="audit-list"></div>
    </div>`;
  const form = $('#audit-filters');
  if (presetProduct) { form.product_id.value = presetProduct; form.action.value = ''; }
  const qs = () => {
    const p = new URLSearchParams();
    for (const [k, v] of new FormData(form)) if (v) p.set(k, v);
    return p.toString();
  };
  let seq = 0;
  const draw = async () => {
    const mine = ++seq;
    const rows = await api(`/audit?${qs()}`);
    if (mine !== seq) return;
    $('#audit-csv').href = `#/relatorio?tipo=rastreio&${qs()}`;
    const who = new Set(rows.map((r) => r.user_name).filter(Boolean));
    const prod = products.find((x) => String(x.id) === form.product_id.value);
    $('#audit-summary').textContent = rows.length
      ? `${prod ? `${prod.name}: ` : ''}${plural(rows.length, 'registro', 'registros')}${rows.length >= 500 ? ' (os 500 mais recentes — exporte a planilha para ver tudo)' : ''} · ${plural(who.size, 'pessoa', 'pessoas')}`
      : '';
    $('#audit-list').innerHTML = rows.length ? `<div class="table-wrap"><table class="stack audit-table">
      <thead><tr><th>O quê</th><th>Quando</th><th>Quem</th><th>Produto</th><th>Detalhes</th><th>Aparelho</th></tr></thead>
      <tbody>${rows.map((r) => `<tr class="${r.action === 'login.falhou' ? 'is-alert' : ''}">
        <td><span class="tag act-${esc(r.action.split('.')[0])}">${esc(ACTIONS[r.action] || r.action)}</span></td>
        <td class="small nowrap">${fmtDateTime(r.created_at)}</td>
        <td><strong>${esc(r.user_name || '—')}</strong></td>
        <td>${r.product_id ? `<a href="#/admin?aba=atividades&produto=${r.product_id}">${esc(r.product_name || `#${r.product_id}`)}</a>` : '—'}</td>
        <td class="small audit-details">${esc(r.details || '')}</td>
        <td class="small muted" title="${esc(r.ip || '')}">${esc(r.device || '—')}</td>
      </tr>`).join('')}</tbody></table></div>` : '<p class="empty">Nenhuma atividade encontrada com esses filtros.</p>';
  };
  let timer;
  form.addEventListener('change', () => draw().catch((e) => toast(e.message, true)));
  form.q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => draw().catch((e) => toast(e.message, true)), 350); });
  form.addEventListener('submit', (e) => e.preventDefault());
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

// Permite instalar o app na tela inicial do celular (só funciona em HTTPS ou localhost).
if ('serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
