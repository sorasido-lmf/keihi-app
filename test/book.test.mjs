// 徴収・メンバー・収入・収支の受付を、架空の帳簿で確かめる:  node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { day, fakeSheet, fakeServices } from '../fake-sheets.js';
import { demoBook } from '../demo-data.js';

const code = ['Code', 'Book'].map((f) => readFileSync(new URL(`../gas/${f}.js`, import.meta.url), 'utf8')).join('\n');

function world() {
  const tabs = demoBook(fakeSheet, day);
  const ctx = vm.createContext({ console, ...fakeServices({ L: tabs }, { LEDGER_ID: 'L', LEDGER_SHEET: '領収書_2026' }) });
  vm.runInContext(code, ctx);
  // 「今日」に左右されないよう、12月に固定する
  vm.runInContext('const readReal_ = readBook_; readBook_ = function (ss) { const b = readReal_(ss); b.cur = 8; return b; };', ctx);
  const call = (action, body = {}, admin = true) => {
    try { return JSON.parse(JSON.stringify({ ok: true, data: ctx.runBook_({ requestId: crypto.randomUUID(), ...body, action }, { email: 'a@example.com', admin }) })); }
    catch (e) { if (!e.code) throw e; return { ok: false, code: e.code, message: e.message, extra: e.extra }; }
  };
  return { call, tabs, book: () => call('book').data };
}
const total = (rows) => rows.reduce((s, r) => s + r.m.reduce((a, b) => a + b, 0), 0);
const state = ({ amount, paid, date, method, exempt, memo }) => ({ amount, paid, date, method, exempt, memo });
const income = (o = {}) => ({ month: 8, dept: 'P', cat: '出演料', amount: 20000, from: '行事', memo: '', date: '2026-12-10', method: '現金', ...o });

test('入力者は読むことも書くこともできない', () => {
  const w = world();
  for (const a of ['book', 'saveIncome', 'setCharges', 'saveMember']) assert.equal(w.call(a, {}, false).code, 'FORBIDDEN');
});

test('帳簿を読む：前年度3月の支出は4月、未引落のカード、行番号は渡さない', () => {
  const b = world().book();
  assert.equal(b.out.find((o) => o.dept === 'P' && o.cat === '施設代').m[0], 44000);
  assert.equal(b.cards, 5200);
  assert.equal(b.members[9].leave, 4);
  assert.equal(b.members[10].start, 2);
  assert.ok(!('at' in b.charges[0]) && !('raw' in b.members[0]));
  assert.ok(total(b.out) > 0);
});

test('収入：合計額で追加し、直し、消せる。記録も残る', () => {
  const w = world();
  const r = w.call('saveIncome', { income: income({ cat: '合宿費', amount: 90000, from: '=合宿' }) });
  assert.equal(r.ok, true);
  assert.deepEqual(w.tabs.収入.rows[5].slice(3), ['P', '合宿費', 90000, "'=合宿", '現金', '']);
  assert.equal(w.tabs.収入.rows[5][0], 'R005');
  assert.equal(w.tabs.収入.rows[5][1].toISOString(), '2026-11-30T15:00:00.000Z');
  assert.equal(w.call('saveIncome', { income: income({ id: 'R005', amount: 80000 }) }).data.incomes[4].amount, 80000);
  assert.equal(w.call('deleteIncome', { id: 'R005' }).data.incomes.length, 4);
  assert.deepEqual(w.tabs.変更の記録.rows.map((x) => x[2]), ['操作', '収入を追加', '収入を直す', '収入を消す']);
});

test('収入：二重の疑いは確認を求め、同じ送信は1回だけ書く', () => {
  const w = world();
  assert.match(w.call('saveIncome', { income: income({ month: 5, amount: 30000 }) }).extra.warnings[0], /同じ月/);
  assert.match(w.call('saveIncome', { income: income({ cat: '会費' }) }).extra.warnings[0], /二重/);
  assert.equal(w.call('saveIncome', { force: true, income: income({ cat: '会費' }) }).ok, true);
  const requestId = crypto.randomUUID();
  const n = w.book().incomes.length;
  w.call('saveIncome', { requestId, income: income() });
  assert.equal(w.call('saveIncome', { requestId, income: income() }).data.incomes.length, n + 1);
});

test('収入：予算にない科目・おかしな金額・繰越金は受け付けない', () => {
  const w = world();
  for (const o of [{ cat: '物販' }, { dept: 'Ja' }, { cat: '繰越金' }, { amount: 0 }, { amount: 1.5 }, { month: 12 }, { date: '2026-02-31' }, { method: '小切手' }]) {
    assert.equal(w.call('saveIncome', { income: income(o) }).code, 'INPUT', JSON.stringify(o));
  }
  assert.equal(w.call('deleteIncome', { id: 'R001' }).code, 'INPUT');
});

test('徴収：入金の記録と取り消し。先に変えられていたら止める', () => {
  const w = world();
  const c = w.book().charges.find((x) => x.id === 'K01-202612-M005');
  const next = { id: c.id, amount: 7000, paid: 7000, date: '2026-12-29', method: '現金', exempt: false, memo: '' };
  const r = w.call('setCharges', { items: [{ ...next, was: state(c) }] });
  assert.deepEqual(state(r.data.charges.find((x) => x.id === c.id)), state(next));
  assert.equal(w.call('setCharges', { items: [{ ...next, was: state(c) }] }).code, 'STALE');
  assert.equal(w.call('setCharges', { items: [{ ...next, paid: 8000, was: state(next) }] }).code, 'INPUT');
  const back = w.call('setCharges', { items: [{ ...next, paid: 0, was: state(next) }] }).data.charges.find((x) => x.id === c.id);
  assert.deepEqual([back.paid, back.date, back.method], [0, '', '']);
});

test('徴収：1件でもおかしければ、どれも書かない', () => {
  const w = world();
  const cs = w.book().charges.filter((x) => x.plan === 'K04').slice(0, 2);
  const items = cs.map((c) => ({ ...c, memo: '変更', was: state(c) }));
  items[1].paid = -1;
  assert.equal(w.call('setCharges', { items }).code, 'INPUT');
  assert.ok(w.book().charges.every((c) => c.memo === ''));
});

test('メンバー：保存し直しても請求は変わらない', () => {
  const w = world();
  const before = structuredClone(w.tabs.徴収.rows);
  for (const m of w.book().members) assert.equal(w.call('saveMember', { member: m }).ok, true);
  assert.deepEqual(w.tabs.徴収.rows, before);
});

test('メンバー：追加すると開始の月から会費ができ、退会すると後の未入金だけ消える', () => {
  const w = world();
  const a = w.call('saveMember', { member: { name: '新人', flags: ['ポン', '姉妹割'], start: 7, leave: null, memo: '' } }).data;
  const mine = (b) => b.charges.filter((c) => c.member === 'M016');
  assert.deepEqual(mine(a).map((c) => [c.month, c.amount]), [[7, 5000], [8, 5000], [9, 5000], [10, 5000], [11, 5000]]);
  const b = w.call('saveMember', { member: { ...a.members.find((m) => m.id === 'M016'), leave: 9 } }).data;
  assert.deepEqual(mine(b).map((c) => c.month), [7, 8, 9]);
  assert.equal(w.tabs.メンバー.rows[16][4].toISOString(), '2027-01-30T15:00:00.000Z');
  assert.equal(w.tabs.メンバー.rows[16][5], undefined); // 式の列には書かない
  assert.equal(w.call('saveMember', { member: { name: '新人', flags: [], start: 8 } }).code, 'CONFIRM');
  assert.equal(w.call('saveMember', { member: { name: '逆', flags: [], start: 8, leave: 7 } }).code, 'INPUT');
});

test('フラグ：つけると今月から請求し、外すと未入金だけ消える', () => {
  const w = world();
  const ja = (b) => b.charges.filter((c) => c.member === 'M003' && c.plan === 'K02').map((c) => c.month);
  assert.deepEqual(ja(w.call('setFlag', { flag: 'ジャズ', ids: ['M003'], on: true }).data), [8, 9, 10, 11]);
  assert.deepEqual(ja(w.call('setFlag', { flag: 'ジャズ', ids: ['M003'], on: false }).data), []);
  const paid = w.call('setFlag', { flag: 'ジャズ', ids: ['M001'], on: false }).data.charges.filter((c) => c.member === 'M001' && c.plan === 'K02');
  assert.deepEqual(paid.map((c) => c.month), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
});

test('フラグを作って使える', () => {
  const w = world();
  assert.ok(w.call('addFlag', { name: '遠征' }).data.flags.includes('遠征'));
  assert.deepEqual(w.call('setFlag', { flag: '遠征', ids: ['M001'], on: true }).data.members[0].flags, ['ポン', 'ジャズ', '遠征']);
  assert.equal(w.call('addFlag', { name: '遠征' }).code, 'INPUT');
});

test('徴収を追加：フラグの人だけ別の金額。入金がなければ取り消せる', () => {
  const w = world();
  const plan = { name: '衣装', monthly: false, month: 8, dept: 'P', cat: '衣装その他', amount: 3000, altFlag: '姉妹割', alt: 2000, flags: ['ポン'], members: ['M001', 'M008'] };
  const n = w.book().charges.length;
  const r = w.call('addPlan', { plan }).data;
  const cs = r.charges.filter((c) => c.plan === 'K06');
  assert.deepEqual(cs.map((c) => [c.member, c.amount]), [['M001', 3000], ['M008', 2000]]);
  assert.equal(w.call('addPlan', { plan }).code, 'INPUT');
  assert.equal(w.call('addPlan', { plan: { ...plan, name: '別', cat: 'なし' } }).code, 'INPUT');
  assert.equal(w.call('deletePlan', { id: 'K06' }).data.charges.length, n);
  assert.equal(w.call('deletePlan', { id: 'K01' }).code, 'STATE');
});

test('毎月の徴収：フラグどおりなら後から足した人にも、個別に選んだら選んだ人だけに請求', () => {
  const w = world();
  const base = { monthly: true, month: 9, dept: 'P', cat: '雑費', amount: 500, altFlag: '', flags: ['ソロ出場'] };
  w.call('addPlan', { plan: { ...base, name: '自動', members: ['M002', 'M004'] } });
  w.call('addPlan', { plan: { ...base, name: '個別', members: ['M002'] } });
  const b = w.call('setFlag', { flag: 'ソロ出場', ids: ['M001'], on: true }).data;
  const who = (id) => [...new Set(b.charges.filter((c) => c.plan === id).map((c) => c.member))];
  assert.deepEqual(who('K06'), ['M002', 'M004', 'M001']);
  assert.deepEqual(who('K07'), ['M002']);
});
