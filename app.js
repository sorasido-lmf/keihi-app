import { GAS_URL, GOOGLE_CLIENT_ID } from './config.js';
import { createBook, BOOK_VIEWS } from './book.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
const yen = (n) => Number(n).toLocaleString('ja-JP') + '円';
const demo = new URLSearchParams(location.search).has('demo');

let idToken = null;   // 端末には保存しない
let info = null;      // ログイン後に受付係から届く（科目など）
let draft = null;     // { image, requestId, ai }。手動登録は image が null
let mock = null;
let now = 'home';     // 管理者が最後に開いていた画面
let book = null;      // 徴収・メンバー・収入・収支（管理者だけ）

class ApiError extends Error {
  constructor(r) { super(r.message); this.code = r.code; this.extra = r.extra; }
}

const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
/** 途中で切れたとき、もう一度送っても二重にならない操作（受付番号などで1回だけ書く） */
const ONCE = ['read', 'approve', 'reject'];

async function api(action, body = {}) {
  try { return await call(action, body); } catch (e) {
    if (e.code !== 'NETWORK' || ONCE.includes(action)) throw e;
    await wait(1500);
    return call(action, body);
  }
}

async function call(action, body) {
  let r;
  if (mock) r = await mock(action, body);
  else {
    let step = '接続';
    try {
      // 本文は text/plain で送る（Apps Script は事前確認の通信に答えられないため）
      const res = await fetch(GAS_URL, { method: 'POST', body: JSON.stringify({ action, idToken, ...body }) });
      step = '応答 ' + res.status;
      r = await res.json();
    } catch {
      throw new ApiError({ code: 'NETWORK', message: `通信できませんでした。電波を確かめて、もう一度お試しください。（${step}）` });
    }
  }
  if (!r.ok) {
    if (r.code === 'AUTH') { idToken = null; book?.park(); show('login'); }
    throw new ApiError(r);
  }
  return r.data;
}

function banner(text, bad = false) {
  $('banner').hidden = !text;
  $('banner').textContent = text || '';
  $('banner').classList.toggle('bad', bad);
  if (text) window.scrollTo(0, 0);
}

function show(view) {
  const inBook = BOOK_VIEWS.includes(view);
  for (const v of ['login', 'shoot', 'edit', 'list']) $('v-' + v).hidden = v !== view;
  $('v-book').hidden = !inBook;
  document.body.classList.toggle('wide', inBook);
  if (view !== 'login' && view !== 'edit') now = view;
  const tab = view === 'list' && info?.user.admin ? 'shoot' : view;
  document.querySelector('nav').hidden = !info || view === 'login' || view === 'edit';
  document.querySelectorAll('nav button').forEach((b) => {
    if (b.dataset.view === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
}

// ── ログイン ──

async function onLogin(token) {
  idToken = token;
  banner('確認しています…');
  try {
    info = await api('init');
    $('who').textContent = info.user.name;
    $('ledger').textContent = info.ledger;
    $('post-row').hidden = !info.user.admin;
    banner('');
    const admin = info.user.admin;
    document.querySelectorAll('nav .admin').forEach((b) => { b.hidden = !admin; });
    $('nav-shoot').textContent = admin ? '領収書' : '撮る';
    $('nav-list').hidden = admin;
    $('to-list').hidden = $('to-shoot').hidden = !admin;
    if (admin) book ??= createBook({ api, ask, banner });
    // 途中でログインが切れても入力は残す
    if (draft) show('edit'); else go(admin ? now : 'shoot');
    if (admin) book.resume();
  } catch (e) { banner(e.message, true); show('login'); }
}

function go(view) {
  if (view === 'list') { loadList(); return; }
  show(view);
  window.scrollTo(0, 0);
  if (BOOK_VIEWS.includes(view)) book.open(view);
}

function loadGoogle() {
  if (!GAS_URL || !GOOGLE_CLIENT_ID) { banner('初期設定がまだです（config.js）。', true); return; }
  const s = el('script', { src: 'https://accounts.google.com/gsi/client', async: true });
  s.onload = () => {
    google.accounts.id.initialize({ client_id: GOOGLE_CLIENT_ID, callback: (r) => onLogin(r.credential), auto_select: true });
    google.accounts.id.renderButton($('gbtn'), { size: 'large', text: 'signin_with', locale: 'ja', width: 280 });
    google.accounts.id.prompt();
  };
  s.onerror = () => banner('Googleのログイン画面を読み込めませんでした。', true);
  document.head.append(s);
}

// ── 撮影と読み取り ──

/** 長辺2000pxのJPEGに直す。通信量を減らし、写真の位置情報も消える */
async function toJpeg(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = el('canvas', { width: Math.round(img.naturalWidth * k), height: Math.round(img.naturalHeight * k) });
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.85);
  } finally { URL.revokeObjectURL(url); }
}

/** 読み取りを頼む。待つ間に通信が切れたら、受付係に残っている結果を受け取り直す */
async function readReceipt(mine) {
  const body = { image: mine.image, requestId: mine.requestId };
  let lost;
  try { return await api('read', body); } catch (e) {
    if (e.code !== 'NETWORK') throw e;
    lost = e;
  }
  let resent = false;
  for (const end = Date.now() + 90000; Date.now() < end && draft === mine;) {
    await wait(3000);
    let r;
    try {
      r = await api('readResult', { requestId: mine.requestId });
      if (r.state === 'none' && !resent) { resent = true; return await api('read', body); }
    } catch (e) {
      if (e.code !== 'NETWORK') throw e;
      lost = e;
      continue;
    }
    if (r.state === 'done') return r.data;
    if (r.state === 'failed') throw new ApiError({ code: 'AI', message: r.message });
  }
  throw lost;
}

const BLANK = { date: '', payee: '', total: null, payment: '', dept: 'P', category: '', memo: '', notes: [] };

/** 写真のない支払い（領収書が出ない、なくしたなど）を手で入れる */
function startManual() {
  banner('');
  draft = { image: null, requestId: crypto.randomUUID(), ai: null };
  openEdit(false);
  fill(BLANK);
  markNeeded();
}

function openEdit(reading) {
  const manual = !draft.image;
  $('photo').hidden = manual;
  $('manual-head').hidden = !manual;
  $('reading').hidden = !reading;
  $('form').hidden = reading;
  show('edit');
  window.scrollTo(0, 0);
}

async function onPick(ev) {
  const file = ev.target.files[0];
  ev.target.value = '';
  if (!file) return;
  let dataUrl;
  try { dataUrl = await toJpeg(file); } catch { banner('この写真は開けませんでした。別の写真をお試しください。', true); return; }
  banner('');
  const mine = { image: dataUrl.split(',')[1], requestId: crypto.randomUUID(), ai: null };
  draft = mine;
  $('photo').src = dataUrl;
  fill(BLANK);
  openEdit(true);
  try {
    const ai = await readReceipt(mine);
    if (draft !== mine) return;
    mine.ai = ai;
    fill(ai);
  } catch (e) {
    if (draft !== mine) return;
    banner(e.message, true);
  }
  $('reading').hidden = true;
  $('form').hidden = false;
  markNeeded();
}

// ── 確認画面 ──

const num = (s) => {
  const t = String(s).normalize('NFKC').replace(/[,¥\\円\s]/g, '');
  return /^\d+$/.test(t) ? Number(t) : NaN;
};

function fill(x) {
  $('f-date').value = x.date;
  $('f-payee').value = x.payee;
  $('f-total').value = x.total ? x.total.toLocaleString('ja-JP') : '';
  $('f-memo').value = x.memo;
  document.querySelectorAll('[name=payment]').forEach((r) => { r.checked = r.value === x.payment; });
  $('lines').replaceChildren();
  addLine(x.dept, x.category, x.total);
  $('notes').replaceChildren(...x.notes.map((t) => el('li', { textContent: t })));
  $('notes').hidden = !x.notes.length;
}

function addLine(dept = 'P', category = '', amount = null) {
  const d = el('select', {}, ...info.depts.map((o) => el('option', { value: o.code, textContent: o.name })));
  const c = el('select', { className: 'cat' });
  const a = el('input', { inputMode: 'numeric', autocomplete: 'off', value: amount ? amount.toLocaleString('ja-JP') : '' });
  const options = (keep) => {
    c.replaceChildren(el('option', { value: '', textContent: '選んでください' }),
      ...info.categories[d.value].map((v) => el('option', { value: v, textContent: v })));
    c.value = info.categories[d.value].includes(keep) ? keep : '';
  };
  d.value = dept;
  options(category);
  d.onchange = () => options(c.value);
  const line = el('div', { className: 'line' },
    el('label', { textContent: '部門' }, d), el('label', { textContent: '科目' }, c),
    el('label', { className: 'amt', textContent: '金額（円）' }, a),
    el('button', { type: 'button', className: 'text del', textContent: 'この行を消す', onclick: () => { line.remove(); markNeeded(); } }));
  line.read = () => ({ dept: d.value, category: c.value, amount: num(a.value) });
  $('lines').append(line);
}

function collect() {
  const total = num($('f-total').value);
  const lines = [...$('lines').children].map((l) => l.read());
  if (lines.length === 1) lines[0].amount = total;
  return {
    date: $('f-date').value,
    payee: $('f-payee').value.trim(),
    total,
    lines,
    payment: document.querySelector('[name=payment]:checked')?.value || '',
    memo: $('f-memo').value.trim(),
  };
}

/** 未入力の欄に印をつけ、すべてそろっていれば true */
function markNeeded() {
  const x = collect();
  $('f-date').classList.toggle('need', !x.date);
  $('f-payee').classList.toggle('need', !x.payee);
  $('f-total').classList.toggle('need', !(x.total > 0));
  document.querySelector('.seg').classList.toggle('need', !x.payment);
  [...$('lines').children].forEach((l, i) => {
    l.querySelector('.cat').classList.toggle('need', !x.lines[i].category);
    l.querySelector('.amt input').classList.toggle('need', !(x.lines[i].amount > 0));
  });
  const left = x.total - x.lines.reduce((s, l) => s + (l.amount || 0), 0);
  const off = x.lines.length > 1 && x.total > 0 && left !== 0;
  $('diff').hidden = !off;
  $('diff').textContent = off ? (left > 0 ? `内訳があと ${yen(left)} 足りません` : `内訳が ${yen(-left)} 多くなっています`) : '';
  return !off && !document.querySelector('#form .need');
}

function ask(title, list, yes) {
  $('dlg-title').textContent = title;
  $('dlg-list').replaceChildren(...list.map((t) => el('li', { textContent: t })));
  $('dlg-yes').textContent = yes;
  $('dlg').returnValue = '';
  $('dlg').showModal();
  return new Promise((ok) => { $('dlg').onclose = () => ok($('dlg').returnValue === 'yes'); });
}

async function save(ev) {
  ev.preventDefault();
  if (!markNeeded()) { banner('色のついた欄を確かめてください。', true); return; }
  const expense = collect();
  const post = info.user.admin && $('f-post').checked;
  const send = (force) => api('submit', { requestId: draft.requestId, image: draft.image, manual: !draft.image, ai: draft.ai, expense, post, force });
  $('save').disabled = true;
  $('save').textContent = '登録しています…';
  try {
    let r;
    try { r = await send(false); } catch (e) {
      if (e.code !== 'CONFIRM') throw e;
      if (!await ask(e.message, e.extra.warnings, 'それでも登録する')) return;
      r = await send(true);
    }
    draft = null;
    show('shoot');
    if (r.postError) banner('受付に登録しました。' + r.postError, true);
    else banner(`${expense.payee} ${yen(expense.total)} を登録しました` + (r.ledgerRows ? `（${info.ledger} ${r.ledgerRows}）` : ''));
  } catch (e) { banner(e.message, true); } finally {
    $('save').disabled = false;
    $('save').textContent = '登録する';
  }
}

// ── 一覧 ──

async function loadList() {
  show('list');
  $('items').textContent = '読み込んでいます…';
  try {
    const items = await api('list');
    $('items').replaceChildren(...(items.length ? items.map(itemCard) : ['まだ登録がありません。']));
  } catch (e) { $('items').textContent = ''; banner(e.message, true); }
}

function itemCard(x) {
  const deptName = (c) => info.depts.find((d) => d.code === c)?.name || c;
  const split = x.lines.length > 1;
  const card = el('div', { className: 'item' },
    el('div', { className: 'top' }, el('span', { textContent: x.payee }), el('span', { textContent: yen(x.total) })),
    el('p', { textContent: `${x.date}　${x.payment}` }),
    ...x.lines.map((l) => el('p', { textContent: `${deptName(l.dept)}・${l.category}` + (split ? ` ${yen(l.amount)}` : '') })));
  if (x.memo) card.append(el('p', { textContent: x.memo }));
  if (info.user.admin) {
    card.append(el('p', { textContent: '登録者 ' + x.by }));
    if (/^https:\/\/drive\.google\.com\//.test(x.photo)) {
      card.append(el('a', { href: x.photo, target: '_blank', rel: 'noopener', textContent: '写真を見る' }));
    } else if (x.photo) card.append(el('p', { textContent: x.photo }));
  }
  const waiting = x.status === '受付';
  const done = x.status === '転記済';
  card.append(el('p', {
    className: 'state' + (done ? '' : ' wait'),
    textContent: done ? `帳簿に記入済み（${x.ledgerRows}）` : waiting ? '帳簿への記入待ち' : x.status,
  }));
  if (waiting && info.user.admin) {
    const act = async (action, title, yes) => {
      if (!await ask(title, [`${x.date} ${x.payee} ${yen(x.total)}`], yes)) return;
      try { await api(action, { id: x.id }); banner(''); await loadList(); } catch (e) { banner(e.message, true); }
    };
    card.append(el('div', { className: 'row' },
      el('button', { className: 'btn ghost', textContent: '却下', onclick: () => act('reject', 'この登録を却下しますか', '却下する') }),
      el('button', { className: 'btn', textContent: '帳簿に記入', onclick: () => act('approve', '帳簿に記入しますか', '記入する') })));
  }
  return card;
}

// ── 起動 ──

$('camera').onchange = onPick;
$('library').onchange = onPick;
$('manual').onclick = startManual;
$('form').onsubmit = save;
$('form').addEventListener('input', markNeeded);
$('form').addEventListener('change', markNeeded);
$('add-line').onclick = () => { addLine(); markNeeded(); };
$('cancel').onclick = async () => {
  if (await ask('入力を破棄しますか', ['入力した内容は登録されません'], '破棄する')) { draft = null; banner(''); show('shoot'); }
};
$('dlg-yes').onclick = () => $('dlg').close('yes');
$('dlg-no').onclick = () => $('dlg').close('');
document.querySelector('nav').onclick = (e) => {
  const v = e.target.dataset.view;
  if (!v) return;
  banner('');
  go(v);
};
$('to-list').onclick = () => { banner(''); go('list'); };
$('to-shoot').onclick = () => { banner(''); go('shoot'); };
window.addEventListener('beforeunload', (e) => { if (draft || book?.busy()) e.preventDefault(); });

show('login');
if (demo) {
  mock = (await import('./demo.js')).mock;
  onLogin('demo');
} else loadGoogle();
