/**
 * 徴収・メンバー・収入・収支の受付（管理者だけが使える）
 *
 * 帳簿の「メンバー」「徴収項目」「徴収」「収入」「予算」「領収書」タブを読み、1回の操作ごとに必要な行だけを書く。
 * 式の入った列（徴収の K〜P、メンバーの F）には書かない。変更は「変更の記録」タブに残す。
 * 月は 0 = 4月 … 11 = 3月 の番号でやりとりする。
 */

const TAB = { members: 'メンバー', plans: '徴収項目', charges: '徴収', incomes: '収入', budget: '予算', log: '変更の記録' };
const METHODS = ['現金', '振込', 'PayPay'];
const CARRY = '繰越金';
const FLAG_COL = 8; // メンバータブの H 列から右がフラグ
const BOOK_ACTIONS = {
  book: null,
  setCharges: setCharges_,
  saveIncome: saveIncome_,
  deleteIncome: deleteIncome_,
  saveMember: saveMember_,
  setFlag: setFlag_,
  addFlag: addFlag_,
  addPlan: addPlan_,
  deletePlan: deletePlan_,
};

function runBook_(req, user) {
  requireAdmin_(user);
  const ss = SpreadsheetApp.openById(prop_('LEDGER_ID'));
  if (req.action === 'book') return publicBook_(readBook_(ss));
  const rid = String(req.requestId || '');
  if (!/^[0-9a-f-]{36}$/.test(rid)) throw new AppError('BAD_REQUEST', '受付番号が正しくありません');
  return withLock_(function () {
    const cache = CacheService.getScriptCache();
    // 通信が切れて同じ操作が2回届いても、1回だけ書く
    if (!cache.get('req_' + rid)) {
      const log = BOOK_ACTIONS[req.action](req, ss, readBook_(ss));
      cache.put('req_' + rid, '1', 21600);
      writeLog_(ss, user, log);
      SpreadsheetApp.flush();
    }
    return publicBook_(readBook_(ss));
  });
}

// ───────── 読む ─────────

function tab_(ss, name) {
  const s = ss.getSheetByName(name);
  if (!s) throw new AppError('CONFIG', '帳簿に「' + name + '」タブが見つかりません。');
  return s;
}

/** A列が埋まっている行だけ。at はシートの行番号 */
function rowsOf_(sheet, width) {
  const n = sheet.getLastRow();
  if (n < 2) return [];
  return sheet.getRange(2, 1, n - 1, width).getValues()
    .map(function (v, i) { return { at: i + 2, v: v }; })
    .filter(function (r) { return r.v[0] !== '' && r.v[0] !== null; });
}

function nextRow_(rows) { return rows.length ? rows[rows.length - 1].at + 1 : 2; }

function readBook_(ss) {
  const fy = fiscalYear_(prop_('LEDGER_SHEET'));
  const seen = {};
  const day = function (d) {
    if (!d) return '';
    const k = typeof d === 'string' ? d : d.getTime();
    return seen[k] || (seen[k] = dateStr_(d));
  };
  const month = function (d, blank) { return d ? monthIndex_(day(d), fy) : blank; };
  const num = function (v) { return Number(v) || 0; };
  const list = function (v) { return String(v || '').split(/[,、]/).map(function (s) { return s.trim(); }).filter(String); };

  const ms = tab_(ss, TAB.members);
  const flags = [];
  const heads = ms.getRange(1, 1, 1, Math.max(FLAG_COL, ms.getLastColumn())).getValues()[0];
  for (let i = FLAG_COL - 1; i < heads.length && heads[i] !== ''; i++) flags.push(String(heads[i]));

  const budgetSheet = tab_(ss, TAB.budget);
  const ledger = {};
  let cards = 0;
  ss.getSheetByName(prop_('LEDGER_SHEET')).getDataRange().getValues().slice(1).forEach(function (r) {
    if (!r[0] || !r[1]) return;
    if (r[5] === 'カード' && !num(r[6])) cards += num(r[4]);
    // 前年度3月のカード購入分は、支出タブと同じく4月に入れる
    let mi = month(r[0]);
    if (mi === -1) mi = 0;
    if (!(mi >= 0 && mi < 12)) return;
    const k = JSON.stringify([r[1], r[3]]);
    (ledger[k] = ledger[k] || Array(12).fill(0))[mi] += num(r[4]);
  });

  return {
    fy: fy,
    cur: Math.min(11, Math.max(0, monthIndex_(dateStr_(new Date()), fy))),
    flags: flags,
    cards: cards,
    members: rowsOf_(ms, FLAG_COL - 1 + flags.length).map(function (r) {
      return {
        at: r.at, raw: r.v, id: r.v[0], name: String(r.v[1]), start: month(r.v[3], 0), leave: month(r.v[4], null),
        memo: String(r.v[6]), flags: flags.filter(function (f, i) { return r.v[FLAG_COL - 1 + i] === true; }),
      };
    }),
    plans: rowsOf_(tab_(ss, TAB.plans), 12).map(function (r) {
      const v = r.v;
      return {
        at: r.at, id: v[0], name: String(v[1]), dept: v[2], cat: v[3], monthly: v[4] === '毎月', month: month(v[5], 0),
        amount: num(v[6]), alt: v[7] === '' ? null : num(v[7]), flags: list(v[8]), altFlag: String(v[10] || ''), members: list(v[11]),
      };
    }),
    charges: rowsOf_(tab_(ss, TAB.charges), 10).map(function (r) {
      const v = r.v;
      return {
        at: r.at, id: v[0], month: month(v[1], 0), member: v[2], plan: v[3], amount: num(v[4]), paid: num(v[5]),
        date: day(v[6]), method: String(v[7]), exempt: v[8] === true, memo: String(v[9]),
      };
    }),
    incomes: rowsOf_(tab_(ss, TAB.incomes), 9).map(function (r) {
      const v = r.v;
      return {
        at: r.at, id: v[0], month: month(v[1], 0), date: day(v[2]), dept: v[3], cat: v[4], amount: num(v[5]),
        from: String(v[6]), method: String(v[7]), memo: String(v[8]),
      };
    }),
    budget: rowsOf_(budgetSheet, 15).map(function (r) {
      return { dept: r.v[0], kind: r.v[1] === '収入' ? 'in' : 'out', cat: r.v[2], m: r.v.slice(3).map(num) };
    }),
    out: Object.keys(ledger).map(function (k) { return { dept: JSON.parse(k)[0], cat: JSON.parse(k)[1], m: ledger[k] }; }),
  };
}

/** 画面に渡す形（行番号や元の値は渡さない） */
function publicBook_(b) {
  const strip = function (a) {
    return a.map(function (x) { const o = Object.assign({}, x); delete o.at; delete o.raw; return o; });
  };
  return Object.assign({}, b, {
    members: strip(b.members), plans: strip(b.plans), charges: strip(b.charges), incomes: strip(b.incomes),
  });
}

function monthIndex_(s, fy) {
  const m = /^(\d{4})-(\d\d)/.exec(s);
  return m ? (Number(m[1]) - fy) * 12 + Number(m[2]) - 4 : 0;
}
function monthDay_(mi, fy) {
  return (fy + Math.floor((mi + 3) / 12)) + '-' + ('0' + ((mi + 3) % 12 + 1)).slice(-2) + '-01';
}
/** その月の末日 */
function monthEnd_(mi, fy) {
  const d = new Date(monthDay_(mi + 1, fy) + 'T00:00:00Z');
  return new Date(d.getTime() - 86400000).toISOString().slice(0, 10);
}
function nextId_(rows, head) {
  const n = rows.reduce(function (a, r) { return Math.max(a, Number(String(r.id).replace(/\D/g, '')) || 0); }, 0) + 1;
  return head + ('00' + n).slice(-Math.max(head === 'K' ? 2 : 3, String(n).length));
}

// ───────── 入力の確かめ ─────────

function bad_(m) { throw new AppError('INPUT', m); }
function text_(v, max, label, required) {
  const s = String(v === undefined || v === null ? '' : v).trim();
  if (required && !s) bad_(label + 'を入力してください');
  if (s.length > max) bad_(label + 'は' + max + '字以内で入力してください');
  return s;
}
function int_(v, min, max, label) {
  if (!Number.isInteger(v) || v < min || v > max) bad_(label + 'を確かめてください');
  return v;
}
function payDate_(v) { if (v && !validDate_(v)) bad_('入金日を確かめてください'); return v || ''; }
function method_(v) { if (v && METHODS.indexOf(v) < 0) bad_('受け取り方を選び直してください'); return v || ''; }
function byId_(rows, id, label) {
  const hit = rows.filter(function (r) { return r.id === id; })[0];
  if (!hit) throw new AppError('STALE', label + 'が見つかりません。ほかの画面で変更された可能性があります。');
  return hit;
}
/** 科目は予算タブの収入の行にあるものだけ（集計もれを防ぐ） */
function incomeCat_(book, dept, cat) {
  const ok = cat !== CARRY && book.budget.some(function (b) { return b.kind === 'in' && b.dept === dept && b.cat === cat; });
  if (!ok) bad_('部門と科目の組み合わせを確認してください');
}
function dateCell_(s) { return s ? toDate_(s) : ''; }

function putRows_(sheet, at, rows) {
  if (!rows.length) return;
  const over = at + rows.length - 1 - sheet.getMaxRows();
  if (over > 0) sheet.insertRowsAfter(sheet.getMaxRows(), over);
  sheet.getRange(at, 1, rows.length, rows[0].length).setValues(rows);
}
function dropRows_(sheet, ats) {
  ats.slice().sort(function (a, b) { return b - a; }).forEach(function (at) { sheet.deleteRow(at); });
}

function writeLog_(ss, user, rows) {
  if (!rows.length) return;
  let s = ss.getSheetByName(TAB.log);
  if (!s) {
    s = ss.insertSheet(TAB.log);
    s.getRange(1, 1, 1, 6).setValues([['日時', '操作した人', '操作', '対象', '変更前', '変更後']]);
    s.setFrozenRows(1);
  }
  const now = new Date();
  const str = function (v) { return v === null || v === undefined ? '' : safeText_(typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 2000); };
  putRows_(s, s.getLastRow() + 1, rows.map(function (r) { return [now, user.email, r[0], str(r[1]), str(r[2]), str(r[3])]; }));
}

// ───────── 徴収 ─────────

function chargeState_(c) {
  return { amount: c.amount, paid: c.paid, date: c.date, method: c.method, exempt: c.exempt, memo: c.memo };
}

function setCharges_(req, ss, book) {
  if (!Array.isArray(req.items) || !req.items.length || req.items.length > 300) bad_('対象を選んでください');
  const by = {};
  book.charges.forEach(function (c) { by[c.id] = c; });
  // 全部を確かめてから書く（途中まで書いて止まらないように）
  const jobs = req.items.map(function (x) {
    const c = by[x.id];
    const was = x.was || {};
    if (!c || c.paid !== was.paid || c.amount !== was.amount || c.exempt !== was.exempt) {
      throw new AppError('STALE', 'ほかの画面で先に変更されていました。最新の内容を確かめて、もう一度操作してください。');
    }
    const n = {
      amount: int_(x.amount, 0, 1000000, '請求額'), paid: int_(x.paid, 0, 1000000, '入金額'),
      date: payDate_(x.date), method: method_(x.method), exempt: x.exempt === true, memo: text_(x.memo, 200, 'メモ'),
    };
    if (n.paid > n.amount) bad_('入金額が請求額より多くなっています');
    if (!n.paid) { n.date = ''; n.method = ''; }
    return { c: c, n: n };
  });
  const sheet = tab_(ss, TAB.charges);
  jobs.forEach(function (j) {
    sheet.getRange(j.c.at, 5, 1, 6)
      .setValues([[j.n.amount, j.n.paid, dateCell_(j.n.date), j.n.method, j.n.exempt, safeText_(j.n.memo)]]);
  });
  return jobs.map(function (j) { return ['徴収の記録', j.c.id, chargeState_(j.c), j.n]; });
}

function price_(p, m) { return p.alt !== null && m.flags.indexOf(p.altFlag) >= 0 ? p.alt : p.amount; }
function activeIn_(m, mi) { return m.start <= mi && (m.leave === null || mi <= m.leave); }
function targeted_(p, m) {
  return p.members.length ? p.members.indexOf(m.id) >= 0 : p.flags.some(function (f) { return m.flags.indexOf(f) >= 0; });
}
function chargeRow_(p, mi, m, fy) {
  const first = monthDay_(mi, fy);
  return [p.id + '-' + first.slice(0, 7).replace('-', '') + '-' + m.id, toDate_(first), m.id, p.id, price_(p, m), 0, '', '', false, ''];
}

/**
 * 毎月の請求を、フラグと在籍に合わせて作り直す。入金・免除のある行と、金額を個別に変えた行は触らない。
 * from(m) 月より前は変えない。
 */
function syncCharges_(ss, ids, from) {
  const book = readBook_(ss);
  const sheet = tab_(ss, TAB.charges);
  const has = {};
  book.charges.forEach(function (c) { has[c.plan + '|' + c.month + '|' + c.member] = c; });
  const add = [], drop = [], log = [];
  book.members.filter(function (m) { return ids.indexOf(m.id) >= 0; }).forEach(function (m) {
    book.plans.forEach(function (p) {
      for (let mi = p.monthly ? Math.max(0, from(m)) : p.month; mi <= (p.monthly ? 11 : p.month); mi++) {
        const c = has[p.id + '|' + mi + '|' + m.id];
        const open = c && !c.paid && !c.exempt;
        const want = activeIn_(m, mi) && (p.monthly ? mi >= p.month && targeted_(p, m) : !!c);
        if (want && !c) {
          add.push(chargeRow_(p, mi, m, book.fy));
        } else if (open && !want) {
          drop.push(c.at);
          log.push(['請求を外す', c.id, chargeState_(c), null]);
        } else if (open && p.monthly && c.amount !== price_(p, m) && (c.amount === p.amount || c.amount === p.alt)) {
          sheet.getRange(c.at, 5, 1, 1).setValues([[price_(p, m)]]);
          log.push(['請求額を変える', c.id, c.amount, price_(p, m)]);
        }
      }
    });
  });
  // 先に末尾へ足してから消す（行番号がずれないように）
  putRows_(sheet, nextRow_(book.charges), add);
  dropRows_(sheet, drop);
  return log.concat(add.map(function (r) { return ['請求を足す', r[0], null, r[4]]; }));
}

function addPlan_(req, ss, book) {
  const x = req.plan || {};
  const p = {
    id: nextId_(book.plans, 'K'), name: text_(x.name, 40, '名前', true), dept: x.dept, cat: x.cat, monthly: x.monthly === true,
    month: int_(x.month, 0, 11, '月'), amount: int_(x.amount, 1, 1000000, '金額'), alt: null, altFlag: '', flags: [], members: [],
  };
  incomeCat_(book, p.dept, p.cat);
  if (book.plans.some(function (q) { return q.name === p.name; })) bad_('同じ名前の徴収がすでにあります');
  if (x.altFlag) {
    if (book.flags.indexOf(x.altFlag) < 0) bad_('フラグを選び直してください');
    p.altFlag = x.altFlag;
    p.alt = int_(x.alt, 0, 1000000, 'フラグの人の金額');
  }
  p.flags = (Array.isArray(x.flags) ? x.flags : []).filter(function (f) { return book.flags.indexOf(f) >= 0; });
  const ids = unique_(Array.isArray(x.members) ? x.members : []);
  if (!ids.length) bad_('対象のメンバーを選んでください');
  const members = ids.map(function (id) { return byId_(book.members, id, 'メンバー'); });
  if (p.monthly) {
    // フラグどおりの選び方なら、あとからフラグをつけた人にも続けて請求する
    const auto = book.members.filter(function (m) { return activeIn_(m, book.cur) && targeted_(p, m); }).map(function (m) { return m.id; });
    if (auto.slice().sort().join() !== ids.slice().sort().join()) p.members = ids;
  }
  const rows = [];
  members.forEach(function (m) {
    for (let mi = p.month; mi <= (p.monthly ? 11 : p.month); mi++) if (activeIn_(m, mi)) rows.push(chargeRow_(p, mi, m, book.fy));
  });
  if (!rows.length) bad_('その月に在籍しているメンバーがいません');
  putRows_(tab_(ss, TAB.plans), nextRow_(book.plans), [[p.id, safeText_(p.name), p.dept, p.cat, p.monthly ? '毎月' : '1回',
    toDate_(monthDay_(p.month, book.fy)), p.amount, p.alt === null ? '' : p.alt, safeText_(p.flags.join('、')), 'アプリで追加',
    safeText_(p.altFlag), p.members.join(',')]]);
  putRows_(tab_(ss, TAB.charges), nextRow_(book.charges), rows);
  return [['徴収を追加', p.id, null, { name: p.name, amount: p.amount, rows: rows.length }]];
}

function deletePlan_(req, ss, book) {
  const p = byId_(book.plans, req.id, '徴収');
  const cs = book.charges.filter(function (c) { return c.plan === p.id; });
  if (cs.some(function (c) { return c.paid; })) throw new AppError('STATE', '入金の記録があるので取り消せません。');
  dropRows_(tab_(ss, TAB.charges), cs.map(function (c) { return c.at; }));
  dropRows_(tab_(ss, TAB.plans), [p.at]);
  return [['徴収を取り消す', p.id, { name: p.name, amount: p.amount, rows: cs.length }, null]];
}

// ───────── 徴収以外の収入 ─────────

function saveIncome_(req, ss, book) {
  const x = req.income || {};
  const old = x.id ? byId_(book.incomes, x.id, '収入') : null;
  if (old && old.cat === CARRY) bad_('繰越金はアプリでは変えられません');
  const n = {
    id: old ? old.id : nextId_(book.incomes, 'R'), month: int_(x.month, 0, 11, '月'), date: payDate_(x.date), dept: x.dept, cat: x.cat,
    amount: int_(x.amount, 1, 10000000, '金額'), from: text_(x.from, 80, '相手・内容'), method: method_(x.method), memo: text_(x.memo, 200, 'メモ'),
  };
  incomeCat_(book, n.dept, n.cat);
  if (!req.force) {
    const w = [];
    const same = function (i) { return i.month === n.month && i.dept === n.dept && i.cat === n.cat; };
    if (book.incomes.some(function (i) { return i.id !== n.id && same(i) && i.amount === n.amount; })) {
      w.push('同じ月・科目・金額の収入がすでにあります');
    }
    const paid = book.charges.reduce(function (s, c) {
      const p = book.plans.filter(function (q) { return q.id === c.plan; })[0];
      return s + (p && same({ month: c.month, dept: p.dept, cat: p.cat }) ? c.paid : 0);
    }, 0);
    if (paid && (!old || !same(old))) {
      w.push('徴収の画面に、同じ月・科目の入金が ' + paid.toLocaleString('ja-JP') + '円あります。同じお金なら二重になります');
    }
    if (w.length) throw new AppError('CONFIRM', '登録の前に確認してください', { warnings: w });
  }
  putRows_(tab_(ss, TAB.incomes), old ? old.at : nextRow_(book.incomes), [[n.id, toDate_(monthDay_(n.month, book.fy)), dateCell_(n.date),
    n.dept, n.cat, n.amount, safeText_(n.from), n.method, safeText_(n.memo)]]);
  if (old) delete old.at;
  return [[old ? '収入を直す' : '収入を追加', n.id, old, n]];
}

function deleteIncome_(req, ss, book) {
  const old = byId_(book.incomes, req.id, '収入');
  if (old.cat === CARRY) bad_('繰越金はアプリでは消せません');
  dropRows_(tab_(ss, TAB.incomes), [old.at]);
  delete old.at;
  return [['収入を消す', old.id, old, null]];
}

// ───────── メンバー ─────────

function saveMember_(req, ss, book) {
  const x = req.member || {};
  const old = x.id ? byId_(book.members, x.id, 'メンバー') : null;
  const n = {
    id: old ? old.id : nextId_(book.members, 'M'), name: text_(x.name, 40, '名前', true), start: int_(x.start, 0, 11, '入会の月'),
    leave: x.leave === null || x.leave === undefined ? null : int_(x.leave, 0, 11, '退会の月'), memo: text_(x.memo, 200, 'メモ'),
    flags: (Array.isArray(x.flags) ? x.flags : []).filter(function (f) { return book.flags.indexOf(f) >= 0; }),
  };
  if (n.leave !== null && n.leave < n.start) bad_('退会の月が入会の月より前になっています');
  if (!old && !req.force && book.members.some(function (m) { return normName_(m.name) === normName_(n.name); })) {
    throw new AppError('CONFIRM', '登録の前に確認してください', { warnings: ['同じ名前のメンバーがすでにいます'] });
  }
  const at = old ? old.at : nextRow_(book.members);
  const sheet = tab_(ss, TAB.members);
  if (at > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), 10);
  // 月が変わっていなければ、帳簿にある日付をそのまま残す
  const start = old && old.start === n.start ? old.raw[3] : toDate_(monthDay_(n.start, book.fy));
  const leave = n.leave === null ? '' : old && old.leave === n.leave ? old.raw[4] : toDate_(monthEnd_(n.leave, book.fy));
  sheet.getRange(at, 1, 1, 5).setValues([[n.id, safeText_(n.name), old ? old.raw[2] : '', start, leave]]);
  sheet.getRange(at, FLAG_COL - 1, 1, 1 + book.flags.length)
    .setValues([[safeText_(n.memo)].concat(book.flags.map(function (f) { return n.flags.indexOf(f) >= 0; }))]);
  SpreadsheetApp.flush();
  const was = old && { name: old.name, start: old.start, leave: old.leave, flags: old.flags, memo: old.memo };
  return [[old ? 'メンバーを直す' : 'メンバーを追加', n.id, was, n]].concat(syncCharges_(ss, [n.id], function (m) {
    if (!old) return m.start;
    return m.leave === null ? book.cur : Math.min(book.cur, m.leave + 1);
  }));
}

function setFlag_(req, ss, book) {
  const col = book.flags.indexOf(req.flag);
  if (col < 0) bad_('フラグを選び直してください');
  const ids = unique_(Array.isArray(req.ids) ? req.ids : []);
  if (!ids.length) bad_('メンバーを選んでください');
  const on = req.on === true;
  const members = ids.map(function (id) { return byId_(book.members, id, 'メンバー'); });
  const sheet = tab_(ss, TAB.members);
  members.forEach(function (m) { sheet.getRange(m.at, FLAG_COL + col, 1, 1).setValues([[on]]); });
  SpreadsheetApp.flush();
  return [[on ? 'フラグをつける' : 'フラグを外す', req.flag, null, ids.join(',')]]
    .concat(syncCharges_(ss, ids, function () { return book.cur; }));
}

function addFlag_(req, ss, book) {
  const name = text_(req.name, 20, 'フラグの名前', true);
  if (/[,、]/.test(name)) bad_('フラグの名前に「、」は使えません');
  if (book.flags.indexOf(name) >= 0) bad_('同じ名前のフラグがあります');
  const sheet = tab_(ss, TAB.members);
  const col = FLAG_COL + book.flags.length;
  if (col > sheet.getMaxColumns()) sheet.insertColumnAfter(sheet.getMaxColumns());
  const rows = sheet.getMaxRows();
  // 左どなりのフラグ列と同じ見た目・チェックボックスにする
  [SpreadsheetApp.CopyPasteType.PASTE_FORMAT, SpreadsheetApp.CopyPasteType.PASTE_DATA_VALIDATION].forEach(function (t) {
    sheet.getRange(1, col - 1, rows, 1).copyTo(sheet.getRange(1, col, rows, 1), t, false);
  });
  sheet.getRange(1, col, 1, 1).setValues([[safeText_(name)]]);
  if (book.members.length) {
    sheet.getRange(2, col, nextRow_(book.members) - 2, 1)
      .setValues(Array(nextRow_(book.members) - 2).fill(0).map(function () { return [false]; }));
  }
  return [['フラグを作る', name, null, null]];
}
