// Genie web client: streaming chat over SSE, readable tool-call trace, live cart, preview and order tracking.
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} },
};

let token = store.get('twiggy_token');
let conversationId = store.get('twiggy_conv');
let me = null;
let meta = null;
let busy = false;
const trackers = new Map();

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const md = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
const rupee = (n) => `₹${Number(n).toLocaleString('en-IN')}`;

async function api(path, opts = {}) {
  const res = await fetch(`/api${path}`, { ...opts, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(opts.headers || {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.message || `HTTP ${res.status}`), { status: res.status, data });
  return data;
}

// ---------------- Auth ----------------
function fillForms() {
  for (const sel of $$('select[name=city]')) sel.innerHTML = meta.cities.map((c) => `<option>${c}</option>`).join('');
  const dietLabel = { veg: 'Vegetarian', jain: 'Jain', eggetarian: 'Eggetarian', nonveg: 'Non-veg' };
  for (const sel of $$('select[name=diet]')) sel.innerHTML = meta.diets.map((d) => `<option value="${d}">${dietLabel[d] || d}</option>`).join('');
  for (const box of $$('[data-allergens]')) {
    box.innerHTML = meta.allergens.map((a) => `<button type="button" class="chip" data-a="${a}">${a.replace('_', ' ')}</button>`).join('');
    box.onclick = (e) => e.target.dataset.a && e.target.classList.toggle('on');
  }
}
const chosenAllergens = (form) => $$('.chip.on', form).map((c) => c.dataset.a);

function showAuth() {
  $('#auth').classList.remove('hidden');
  $('#app').classList.add('hidden');
}
for (const b of $$('.tabs button'))
  b.onclick = () => {
    $$('.tabs button').forEach((x) => x.classList.toggle('active', x === b));
    $$('.pane').forEach((p) => p.classList.toggle('hidden', p.id !== `f-${b.dataset.tab}`));
    $('#auth-err').textContent = '';
  };

async function afterLogin(t) {
  token = t;
  store.set('twiggy_token', t);
  conversationId = null;
  store.set('twiggy_conv', null);
  await boot();
}
$('#f-demo').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target;
  try {
    const r = await api('/eval/token', { method: 'POST', body: { city: f.city.value, diet: f.diet.value, allergens: chosenAllergens(f), budget: Number(f.budget.value) } });
    await afterLogin(r.token);
  } catch (err) { $('#auth-err').textContent = err.message; }
};
$('#f-login').onsubmit = async (e) => {
  e.preventDefault();
  try { await afterLogin((await api('/auth/login', { method: 'POST', body: { email: e.target.email.value, password: e.target.password.value } })).token); }
  catch (err) { $('#auth-err').textContent = err.message; }
};
$('#f-signup').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target;
  try {
    const r = await api('/auth/signup', { method: 'POST', body: { name: f.name.value, email: f.email.value, password: f.password.value, city: f.city.value, diet: f.diet.value, address: f.address.value, allergens: chosenAllergens(f), budget: Number(f.budget.value) } });
    await afterLogin(r.token);
  } catch (err) { $('#auth-err').textContent = err.message; }
};
$('#btn-logout').onclick = async () => {
  await api('/auth/logout', { method: 'POST' }).catch(() => {});
  token = null; store.set('twiggy_token', null); store.set('twiggy_conv', null);
  location.reload();
};

// ---------------- Profile ----------------
function renderProfile() {
  const dietLabel = { veg: 'Vegetarian', jain: 'Jain', eggetarian: 'Eggetarian', nonveg: 'Non-veg' }[me.diet];
  $('#who').textContent = `${me.name || me.email.replace(/@.*/, '')} · ${me.address}`;
  $('#profile-card').innerHTML = `<h3>You</h3><div class="prof"><span>📍 ${esc(me.city)}</span><span>${dietLabel}</span><span>Budget ${rupee(me.budget)}</span>${me.allergens.map((a) => `<span class="al">no ${esc(a.replace('_', ' '))}</span>`).join('')}</div>`;
}
$('#btn-profile').onclick = () => {
  const f = $('#f-profile');
  f.name.value = me.name; f.city.value = me.city; f.address.value = me.address; f.diet.value = me.diet; f.budget.value = me.budget;
  $$('.chip', f).forEach((c) => c.classList.toggle('on', me.allergens.includes(c.dataset.a)));
  $('#profile-err').textContent = '';
  $('#dlg-profile').showModal();
};
$('#profile-cancel').onclick = () => $('#dlg-profile').close();
$('#f-profile').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target;
  try {
    me = await api('/me', { method: 'PUT', body: { name: f.name.value, city: f.city.value, address: f.address.value, diet: f.diet.value, budget: Number(f.budget.value), allergens: chosenAllergens(f) } });
    renderProfile();
    refreshCart();
    $('#dlg-profile').close();
  } catch (err) { $('#profile-err').textContent = err.message; }
};

// ---------------- MCP connect dialog ----------------
$('#btn-mcp').onclick = () => {
  const url = `${location.origin}/mcp`;
  $('#mcp-url').value = url;
  $('#mcp-token').value = token;
  $('#mcp-config').textContent = JSON.stringify({ mcpServers: { twiggy: { command: 'npx', args: ['-y', 'mcp-remote', url, '--header', `Authorization: Bearer ${token}`] } } }, null, 2) +
    `\n\n// Clients with native remote MCP (e.g. Cursor):\n` + JSON.stringify({ mcpServers: { twiggy: { url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2);
  $('#dlg-mcp').showModal();
};
$('#copy-token').onclick = () => navigator.clipboard?.writeText(token);

// ---------------- Cart / preview / order panels ----------------
const vegDot = (t) => `<i class="veg ${t}"></i>`;
function renderCart(c) {
  const el = $('#cart');
  if (!c || c.empty) { el.innerHTML = '<p class="muted">Empty. Ask Genie for something.</p>'; return; }
  el.innerHTML = `<div class="muted" style="font-size:13px;margin-bottom:4px">${esc(c.restaurant.name)} · ETA ~${c.eta_minutes} min</div>` +
    c.items.map((i) => `<div class="line"><span>${vegDot(i.veg_type)}${esc(i.name)} <span class="q">🌶${i.spice_level}</span></span><span class="row"><button class="ghost" data-q="${i.dish_id}:${i.quantity - 1}">−</button>${i.quantity}<button class="ghost" data-q="${i.dish_id}:${i.quantity + 1}">+</button><b>${rupee(i.line_total)}</b></span></div>`).join('') +
    `<div class="tot"><span>Total</span><span>${rupee(c.total)}</span></div>` + c.warnings.map((w) => `<div class="warn">${esc(w)}</div>`).join('');
  el.onclick = async (e) => {
    const q = e.target.dataset.q;
    if (!q) return;
    const [dish, qty] = q.split(':');
    try { renderCart(await api(`/cart/items/${dish}`, { method: 'PATCH', body: { quantity: Number(qty) } })); hidePreview('Cart changed: ask Genie to preview again.'); }
    catch (err) { alert(err.message); }
  };
}
async function refreshCart() { try { renderCart(await api('/cart')); } catch {} }

function hidePreview(note) {
  const pc = $('#preview-card');
  if (pc.classList.contains('hidden')) return;
  pc.innerHTML = `<p class="muted">${esc(note)}</p>`;
  setTimeout(() => pc.classList.add('hidden'), 2500);
}
function renderPreview(p) {
  const pc = $('#preview-card');
  pc.classList.remove('hidden');
  pc.innerHTML = `<h3>Confirm your order</h3>${p.items.map((i) => `<div class="line"><span>${i.quantity} × ${esc(i.name)}</span><b>${rupee(i.line_total)}</b></div>`).join('')}
    <div class="tot"><span>Total</span><span>${rupee(p.total)}</span></div>
    <div class="meta">${esc(p.restaurant.name)} · ETA ~${p.eta_minutes} min · to ${esc(p.delivery_address)}</div>
    ${p.over_budget ? `<div class="warn">Above your default budget of ${rupee(p.budget)}.</div>` : ''}
    ${p.high_value ? `<div class="warn">Above ${rupee(meta.high_value_threshold)}: you'll be asked to confirm twice.</div>` : ''}
    <div class="quick"><button class="primary" data-say="yes">Yes, place it</button><button class="ghost" data-say="no">Not yet</button></div>
    <div class="meta">Confirmation id ${esc(p.confirmation_id)} · expires ${new Date(p.expires_at).toLocaleTimeString()}</div>`;
  pc.onclick = (e) => e.target.dataset.say && send(e.target.dataset.say);
}

const STEPS = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
const nice = (s) => s.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase());
function renderOrder(o) {
  const oc = $('#order-card');
  oc.classList.remove('hidden');
  const idx = STEPS.indexOf(o.status);
  const steps = o.status === 'CANCELLED'
    ? `<li class="cancel now">Cancelled</li>`
    : STEPS.map((s, i) => `<li class="${i < idx ? 'done' : i === idx ? (s === 'DELIVERED' ? 'done' : 'now') : ''}">${nice(s)}</li>`).join('');
  oc.innerHTML = `<h3>Order ${esc(o.order_id)}</h3><div class="muted" style="font-size:13px">${esc(o.restaurant.name)} · ${rupee(o.total)}${o.status !== 'DELIVERED' && o.status !== 'CANCELLED' ? ` · ~${o.minutes_remaining} min left` : ''}</div>
    <ul class="steps">${steps}</ul>
    ${o.cancellable ? `<div class="quick"><button class="danger" data-cancel="${o.order_id}">Cancel order</button></div>` : ''}
    <div class="muted" style="font-size:11.5px;margin-top:6px">${esc(o.sim_note)}</div>`;
  oc.onclick = async (e) => {
    const id = e.target.dataset.cancel;
    if (!id || !confirm(`Cancel order ${id}?`)) return;
    try { renderOrder(await api(`/orders/${id}/cancel`, { method: 'POST' })); } catch (err) { alert(err.message); }
  };
}

// G3: live tracking pushed over SSE (fetch so we can send the bearer header).
async function track(orderId) {
  if (trackers.has(orderId)) return;
  const ctrl = new AbortController();
  trackers.set(orderId, ctrl);
  let first = true;
  try {
    const res = await fetch(`/api/orders/${orderId}/events`, { headers: { authorization: `Bearer ${token}` }, signal: ctrl.signal });
    await readSse(res, (type, data) => {
      if (type !== 'status') return;
      renderOrder(data);
      if (!first) pushNotice(`🛵 Order ${data.order_id}: ${nice(data.status)}${data.status === 'DELIVERED' ? '. Enjoy your meal!' : ''}`);
      first = false;
    });
  } catch {}
  trackers.delete(orderId);
}

// ---------------- Chat ----------------
async function readSse(res, onEvent) {
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const type = /^event: (.+)$/m.exec(block)?.[1];
      const data = /^data: (.+)$/m.exec(block)?.[1];
      if (type && data) onEvent(type, JSON.parse(data));
    }
  }
}

const msgs = () => $('#messages');
function scroll() { msgs().scrollTop = msgs().scrollHeight; }
function pushUser(text) {
  $('.welcome')?.remove();
  msgs().insertAdjacentHTML('beforeend', `<div class="msg user">${esc(text)}</div>`);
  scroll();
}
function pushNotice(text) {
  msgs().insertAdjacentHTML('beforeend', `<div class="msg bot"><div class="notice">${esc(text)}</div></div>`);
  scroll();
}
function pushBot() {
  const el = document.createElement('div');
  el.className = 'msg bot';
  el.innerHTML = `<div class="trace"></div><div class="bubble"></div>`;
  msgs().appendChild(el);
  scroll();
  return el;
}

async function send(text) {
  text = text.trim();
  if (!text || busy) return;
  busy = true;
  $('#send').disabled = true;
  pushUser(text);
  const bot = pushBot();
  const bubble = $('.bubble', bot);
  const trace = $('.trace', bot);
  let reply = '';
  const rows = {};
  try {
    const res = await fetch('/api/genie/chat', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ message: text, conversation_id: conversationId }) });
    if (res.status === 401) { store.set('twiggy_token', null); return showAuth(); }
    await readSse(res, (type, d) => {
      switch (type) {
        case 'conversation': conversationId = d.id; store.set('twiggy_conv', d.id); break;
        case 'text': reply += d.delta; bubble.innerHTML = md(reply); scroll(); break;
        case 'tool_call': {
          const det = document.createElement('details');
          det.className = 'tool' + (d.by === 'confirmation-gate' ? ' gate' : '');
          det.innerHTML = `<summary><span class="nm">${d.by ? '🔒 ' : '⚙︎ '}${esc(d.name)}</span><span class="sm">${esc(JSON.stringify(d.args))}</span><span class="ms">…</span></summary><pre>${esc(JSON.stringify(d.args, null, 2))}</pre>`;
          trace.appendChild(det);
          rows[d.id] = det;
          scroll();
          break;
        }
        case 'tool_result': {
          const det = rows[d.id] || trace.lastElementChild;
          if (!det) break;
          det.classList.toggle('err', !d.ok);
          $('.sm', det).textContent = d.summary;
          $('.ms', det).textContent = d.ms != null ? `${d.ms}ms` : '';
          $('pre', det).textContent += '\n→ ' + JSON.stringify(d.data, null, 2).slice(0, 4000);
          break;
        }
        case 'cart': renderCart(d); break;
        case 'preview': renderPreview(d); break;
        case 'confirm_again': $('#preview-card .quick button.primary') && ($('#preview-card .quick button.primary').textContent = `Yes, I confirm ${rupee(d.total)}`); break;
        case 'order': $('#preview-card').classList.add('hidden'); renderOrder(d); track(d.order_id); break;
        case 'notice': bot.insertAdjacentHTML('afterbegin', `<div class="notice">${esc(d.message)}</div>`); break;
        case 'error': bubble.innerHTML = md(reply + '\n\n' + d.message); break;
        case 'done':
          if (!d.pending_confirmation) $('#preview-card').classList.add('hidden');
          if ($('#tts').checked && 'speechSynthesis' in window) { const u = new SpeechSynthesisUtterance(reply.replace(/\*\*/g, '').replace(/•/g, '').slice(0, 600)); u.lang = 'en-IN'; speechSynthesis.cancel(); speechSynthesis.speak(u); }
          break;
      }
    });
  } catch (err) {
    bubble.textContent = `Couldn't reach Genie: ${err.message}`;
  } finally {
    busy = false;
    $('#send').disabled = false;
    $('#input').focus();
  }
}
$('#composer').onsubmit = (e) => { e.preventDefault(); const v = $('#input').value; $('#input').value = ''; send(v); };
$('#btn-new').onclick = () => {
  conversationId = null; store.set('twiggy_conv', null);
  msgs().innerHTML = '';
  pushWelcome();
  $('#preview-card').classList.add('hidden');
};

function pushWelcome() {
  const h = new Date().getHours();
  const meal = h < 11 ? 'breakfast' : h < 16 ? 'lunch' : h < 19 ? 'an evening snack' : 'dinner';
  const ideas = [
    `order something spicy under ₹300 that arrives in 30 minutes`,
    me.diet === 'nonveg' ? 'chicken biryani for two' : 'paneer biryani for two',
    `a light ${meal} under ₹250`,
    'kuch teekha chahiye, jaldi',
    'my usual',
    'where is my order?',
  ];
  msgs().innerHTML = `<div class="welcome"><h1>What are you craving${h < 11 ? ' this morning' : h >= 19 ? ' tonight' : ''}?</h1><p>Try one of these, or type your own. Hinglish works too.</p><div class="suggest">${ideas.map((i) => `<button>${esc(i)}</button>`).join('')}</div></div>`;
  $('.suggest').onclick = (e) => e.target.tagName === 'BUTTON' && send(e.target.textContent);
}

async function restoreConversation() {
  if (!conversationId) return pushWelcome();
  try {
    const c = await api(`/genie/conversations/${conversationId}`);
    if (!c.messages.length) return pushWelcome();
    msgs().innerHTML = '';
    for (const m of c.messages.slice(-20)) {
      if (m.role === 'user') pushUser(m.text);
      else { const b = pushBot(); $('.bubble', b).innerHTML = md(m.text); if (m.tools?.length) $('.trace', b).innerHTML = `<div class="notice">tools: ${esc(m.tools.map((t) => t.name).join(' → '))}</div>`; }
    }
  } catch { pushWelcome(); }
}

// ---------------- Voice input (bonus) ----------------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
if (!SR) $('#mic').classList.add('hidden');
else {
  let rec = null;
  $('#mic').onclick = () => {
    if (rec) { rec.stop(); return; }
    rec = new SR();
    rec.lang = 'en-IN';
    rec.interimResults = true;
    rec.onresult = (e) => { $('#input').value = [...e.results].map((r) => r[0].transcript).join(''); if (e.results[e.results.length - 1].isFinal) { const v = $('#input').value; $('#input').value = ''; send(v); } };
    rec.onend = () => { rec = null; $('#mic').classList.remove('rec'); };
    $('#mic').classList.add('rec');
    rec.start();
  };
}

// ---------------- Boot ----------------
async function boot() {
  meta ??= await api('/meta');
  if (!$('select[name=city]').options.length) fillForms();
  if (!token) return showAuth();
  try { me = await api('/me'); } catch { token = null; store.set('twiggy_token', null); return showAuth(); }
  $('#auth').classList.add('hidden');
  $('#app').classList.remove('hidden');
  $('#mode').textContent = meta.llm ? `LLM: ${meta.llm}` : 'Offline planner';
  renderProfile();
  refreshCart();
  await restoreConversation();
  try {
    const { orders } = await api('/orders');
    const live = orders.find((o) => !['DELIVERED', 'CANCELLED'].includes(o.status));
    if (live) { renderOrder(live); track(live.order_id); }
  } catch {}
  $('#input').focus();
}
boot();
