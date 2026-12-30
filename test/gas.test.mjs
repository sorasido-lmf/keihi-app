// 受付係のプログラムを、偽の表・偽の通信で動かして確かめる:  node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { day, fakeSheet, fakeServices } from '../fake-sheets.js';

const code = ['Code', 'Book'].map((f) => readFileSync(new URL(`../gas/${f}.js`, import.meta.url), 'utf8')).join('\n');
const IMG = '/9j/' + 'A'.repeat(40);
const ID = '11111111-1111-4111-8111-111111111111';
const BOSS = 'boss@example.com';
const STAFF = 'staff@example.com';
function world({ claude, claims, failLedger } = {}) {
  const ledger = fakeSheet([
    ['領収日', '部門', '支払先', '項目', '金額', '現金/カード', 'チェック'],
    [day('2026-05-01'), 'P', '市民 体育館', '施設代', 1000, '現金', 0],
    [day('2026-06-01'), 'P', '市民体育館', '施設代', 1200, '現金', 0],
    ['', '', '', '', '', '', 0], // G列だけ埋まった空き行
  ]);
  ledger.fail = failLedger;
  const cats = fakeSheet([['支出（ポン）'], [''], [''], ['施設代'], ['備品代'], ['繰越金'], ['合計'], [''],
    ['支出（ジャズ）'], ['衣装代'], ['合計'], ['支出（育成）'], ['レッスン費'], ['合計'],
    ['支出（ポン）'], ['予算だけの科目'], ['合計']]);
  const users = fakeSheet([['メール', '名前', '役割', '有効'], [BOSS, '長', '管理者', true],
    [STAFF, '係', '入力者', true], ['old@example.com', '元', '管理者', false]]);
  const books = { L: { 領収書_2026: ledger, 支出_2026: cats }, I: { 利用者: users } };
  const props = {
    ANTHROPIC_API_KEY: 'k', GOOGLE_CLIENT_ID: 'cid', LEDGER_ID: 'L', LEDGER_SHEET: '領収書_2026',
    CATEGORY_SHEET: '支出_2026', INTAKE_ID: 'I', FOLDER_ID: 'F',
  };
  const calls = [];
  const files = [];
  const aiCalls = () => calls.filter((c) => c.url.includes('anthropic'));
  const services = fakeServices(books, props);
  const ctx = vm.createContext({
    console: { log() {}, error() {} },
    ...services,
    DriveApp: { getFolderById: () => ({ createFile: (b) => { files.push(b); return { getUrl: () => 'https://drive.google.com/x' }; } }) },
    ContentService: { MimeType: {}, createTextOutput: (s) => ({ setMimeType: () => s }) },
    Utilities: {
      ...services.Utilities,
      base64Decode: (x) => x, newBlob: (d, t, name) => ({ name }), DigestAlgorithm: {},
      computeDigest: (_, x) => [...crypto.createHash('sha256').update(x).digest()],
    },
    UrlFetchApp: {
      fetch(url, opt) {
        calls.push({ url, opt });
        const reply = (status, body) => ({ getResponseCode: () => status, getContentText: () => JSON.stringify(body) });
        if (url.includes('tokeninfo')) {
          const email = decodeURIComponent(url.split('id_token=')[1]).split('|')[0];
          return reply(200, { aud: 'cid', iss: 'https://accounts.google.com', email, email_verified: 'true', exp: String(Date.now() / 1000 + 3000), ...claims });
        }
        return reply(...claude(aiCalls().length));
      },
    },
  });
  vm.runInContext(code, ctx);
  const intake = fakeSheet([[...vm.runInContext('INTAKE_HEADERS', ctx)]]);
  books.I['受付'] = intake;
  const call = (email, action, body = {}) => JSON.parse(ctx.doPost({
    postData: { contents: JSON.stringify({ action, idToken: email + '|xxxxxxxxxxxxxxxxxxxx', ...body }) },
  }));
  return { call, ledger, intake, aiCalls, files, props, ctx, books };
}

const expense = (o = {}) => ({
  date: '2026-12-01', payee: '文具店', total: 1500, payment: 'カード', memo: '',
  lines: [{ dept: 'P', category: '備品代', amount: 1500 }], ...o,
});
const answer = (o = {}, stop = 'end_turn') => [200, {
  stop_reason: stop,
  content: [{ type: 'thinking', thinking: '' }, {
    type: 'text',
    text: JSON.stringify({ is_receipt: true, date: '2026-12-01', payee: '市民体育館', total: 800, payment: '現金', category: '要確認', summary: '練習', unclear: [], ...o }),
  }],
}];
const submit = (w, who, o = {}) => w.call(who, 'submit', { requestId: ID, image: IMG, expense: expense(), ...o });
const read = (w) => w.call(STAFF, 'read', { image: IMG });

test('登録外・停止中・別アプリ向け・期限切れのログインは通さない', () => {
  assert.equal(world().call('stranger@example.com', 'init').code, 'FORBIDDEN');
  assert.equal(world().call('old@example.com', 'init').code, 'FORBIDDEN');
  for (const claims of [{ aud: 'other' }, { exp: '1' }, { email_verified: 'false' }, { iss: 'evil' }]) {
    assert.equal(world({ claims }).call(BOSS, 'init').code, 'AUTH');
  }
});

test('科目は実績ブロックだけから取り、繰越金は除く', () => {
  assert.deepEqual(world().call(BOSS, 'init').data.categories, { P: ['施設代', '備品代'], Ja: ['衣装代'], E: ['レッスン費'] });
});

test('読み取り：過去の記帳から科目を補い、依頼の形が正しい', () => {
  const w = world({ claude: () => answer() });
  const r = read(w).data;
  assert.equal(r.category, '施設代');
  assert.equal(r.total, 800);
  const body = JSON.parse(w.aiCalls()[0].opt.payload);
  assert.equal(body.model, 'claude-opus-5-6');
  assert.ok(body.output_config.format.schema.properties.category.enum.includes('要確認'));
});

test('読み取り：あり得ない値は空欄にする', () => {
  const w = world({ claude: () => answer({ date: '2026-02-31', total: -5, payment: '不明', payee: null, category: '備品代' }) });
  const r = read(w).data;
  assert.deepEqual([r.date, r.total, r.payment, r.payee, r.category], ['', null, '', '', '備品代']);
});

test('読み取り：途中で切れた応答は使わず、1回だけやり直す', () => {
  assert.equal(read(world({ claude: (n) => (n === 1 ? answer({}, 'schema_enforcement_failed') : answer()) })).ok, true);
  const w = world({ claude: () => answer({}, 'refusal') });
  assert.equal(read(w).code, 'AI');
  assert.equal(w.aiCalls().length, 2);
});

test('読み取り：通信が切れても、本人だけが結果を受け取り直せる', () => {
  const w = world({ claude: () => answer() });
  assert.equal(w.call(STAFF, 'readResult', { requestId: ID }).data.state, 'none');
  w.call(STAFF, 'read', { image: IMG, requestId: ID });
  const r = w.call(STAFF, 'readResult', { requestId: ID }).data;
  assert.deepEqual([r.state, r.data.total], ['done', 800]);
  assert.equal(w.call(BOSS, 'readResult', { requestId: ID }).data.state, 'none');
  assert.equal(w.aiCalls().length, 1);
  const f = world({ claude: () => [400, { error: { message: 'credit balance is too low' } }] });
  f.call(STAFF, 'read', { image: IMG, requestId: ID });
  assert.match(f.call(STAFF, 'readResult', { requestId: ID }).data.message, /利用枠/);
});

test('登録と記入が済んだものを送り直しても、エラーにせず同じ行を返す', () => {
  const w = world();
  const a = submit(w, BOSS, { post: true }).data;
  assert.deepEqual(submit(w, BOSS, { post: true }).data, a);
  assert.equal(w.intake.rows.length, 2);
});

test('読み取り：利用枠切れと1日の上限を伝える', () => {
  assert.match(read(world({ claude: () => [400, { error: { message: 'Your credit balance is too low' } }] })).message, /利用枠/);
  const w = world({ claude: () => answer() });
  w.props.DAILY_LIMIT = '1';
  assert.equal(read(w).ok, true);
  assert.equal(read(w).code, 'LIMIT');
});

test('入力者の登録は受付だけに入り、帳簿は変わらない', () => {
  const w = world();
  const before = structuredClone(w.ledger.rows);
  assert.equal(submit(w, STAFF, { post: true }).ok, true);
  assert.equal(w.intake.rows.length, 2);
  assert.deepEqual(w.ledger.rows, before);
  assert.equal(w.call(STAFF, 'approve', { id: ID }).code, 'FORBIDDEN');
  assert.equal(w.call(STAFF, 'reject', { id: ID }).code, 'FORBIDDEN');
});

test('管理者は同時に帳簿へ記入。部門ごとに行を分け、引落チェックは0', () => {
  const w = world();
  const lines = [{ dept: 'P', category: '備品代', amount: 1000 }, { dept: 'Ja', category: '衣装代', amount: 500 }];
  assert.equal(submit(w, BOSS, { post: true, expense: expense({ lines }) }).data.ledgerRows, 'A4:G5');
  assert.deepEqual(w.ledger.rows[3].slice(1), ['P', '文具店', '備品代', 1000, 'カード', 0]);
  assert.deepEqual(w.ledger.rows[4].slice(1), ['Ja', '文具店', '衣装代', 500, 'カード', 0]);
  assert.equal(w.ledger.rows[3][0].toISOString(), '2026-11-30T15:00:00.000Z');
  assert.equal(w.call(BOSS, 'approve', { id: ID }).code, 'STATE');
});

test('同じ受付が2回届いても1件', () => {
  const w = world();
  submit(w, STAFF);
  submit(w, STAFF);
  assert.equal(w.intake.rows.length, 2);
  assert.equal(w.files.length, 1);
});

test('二重の疑い・期間外は確認を求める', () => {
  const w = world();
  const same = expense({ date: '2026-05-01', total: 1000, lines: [{ dept: 'P', category: '施設代', amount: 1000 }] });
  assert.equal(submit(w, STAFF, { expense: same }).code, 'CONFIRM');
  submit(w, STAFF);
  assert.match(submit(w, STAFF, { requestId: ID.replace(/^1/, '2') }).extra.warnings[0], /同じ写真/);
  const old = submit(world(), BOSS, { force: true, post: true, expense: expense({ date: '2026-03-10', payment: '現金' }) });
  assert.match(old.data.postError, /対象期間の外/);
});

test('年度の境目：カードは前年度3月の購入分から帳簿に入る', () => {
  assert.equal(submit(world(), BOSS, { post: true, expense: expense({ date: '2026-03-28' }) }).data.ledgerRows, 'A4:G4');
});

test('日付が違っても、支払先が似ていて金額が同じなら確認を出す', () => {
  const w = world();
  w.ledger.rows.splice(3, 0, [day('2026-11-25'), 'P', 'ファミリーマート', '備品代', 120, '現金', 0]);
  const go = (o, n = '1', extra = {}) => w.call(STAFF, 'submit', {
    requestId: ID.replace(/^1/, n), manual: true, ...extra,
    expense: expense({ date: '2026-11-13', payee: 'ファミリーマート 北谷上勢頭店', total: 120, payment: '現金', lines: [{ dept: 'P', category: '備品代', amount: 120 }], ...o }),
  });
  assert.match(go({}).extra.warnings.join(), /近い日付に.*2026-11-25 ファミリーマート$/);
  assert.ok(go({ date: '2026-11-10' }).ok, '15日離れていれば出さない');
  assert.ok(go({ payee: 'ローソン' }, '2').ok, '支払先が違えば出さない');
  assert.ok(go({ total: 130, lines: [{ dept: 'P', category: '備品代', amount: 130 }] }, '3').ok, '金額が違えば出さない');
  // 記入待ちのものとも比べる。確かめたうえでなら登録できる
  assert.match(go({}, '4').extra.warnings.join(), /2026-11-10 .*2026-11-25/);
  assert.ok(go({}, '4', { force: true }).ok);
});

test('手動登録：写真なしで登録と記入ができ、写真の抜けとは区別する', () => {
  const w = world();
  const m = (id, o) => w.call(BOSS, 'submit', { requestId: ID.replace(/^1/, id), manual: true, post: true, expense: expense(o) });
  assert.ok(m('1').data.ledgerRows);
  assert.equal(w.files.length, 0);
  assert.equal(w.call(BOSS, 'list').data[0].photo, '写真なし（手動登録）');
  // 写真なしどうしを「同じ写真」とは扱わないが、日付と金額が同じなら確認を出す
  assert.ok(m('2', { date: '2026-11-01' }).data.ledgerRows);
  assert.match(m('3').extra.warnings.join(), /同じ日付・同じ金額/);
  assert.equal(w.call(BOSS, 'submit', { requestId: ID, expense: expense() }).code, 'INPUT');
  // 入力者の分は、これまでどおり記入待ちになる
  const s = w.call(STAFF, 'submit', { requestId: ID.replace(/^1/, '4'), manual: true, post: true, expense: expense({ date: '2026-12-20' }) });
  assert.equal(s.data.ledgerRows, undefined);
});

test('内訳の不一致・部門にない科目・写真以外・計算式を防ぐ', () => {
  const w = world();
  assert.match(submit(w, STAFF, { expense: expense({ total: 1600 }) }).message, /合いません/);
  assert.equal(submit(w, STAFF, { expense: expense({ lines: [{ dept: 'Ja', category: '備品代', amount: 1500 }] }) }).code, 'INPUT');
  assert.equal(submit(w, STAFF, { image: 'PHNjcmlwdD4=' }).code, 'INPUT');
  submit(w, BOSS, { post: true, expense: expense({ payee: '=IMPORTDATA("x")' }) });
  assert.equal(w.ledger.rows[3][2][0], "'");
});

test('帳簿が記入を拒んだら受付に戻す', () => {
  const w = world({ failLedger: true });
  assert.match(submit(w, BOSS, { post: true }).data.postError, /拒否/);
  assert.equal(w.intake.rows[1][11], '受付');
});

test('入力者の一覧には自分の分だけが出る', () => {
  const w = world();
  submit(w, BOSS);
  assert.equal(w.call(STAFF, 'list').data.length, 0);
  assert.equal(w.call(BOSS, 'list').data.length, 1);
});

test('月別集計：月の境目と科目の並びが正しい', () => {
  const { ctx } = world();
  const cats = { P: ['施設代', '備品代'], Ja: ['衣装代'], E: [] };
  const g = JSON.parse(JSON.stringify(ctx.summaryGrid_(cats, '領収書_2026', 2026)));
  assert.ok(g.every((r) => r.length === 14));
  assert.match(g[1][1], />="&DATE\(2026,3,1\).*<"&DATE\(2026,5,1\).*\$A2,.*"P"\)$/);
  assert.match(g[1][9], />="&DATE\(2026,12,1\).*<"&DATE\(2026,13,1\)/); // DATE(2026,13,1) = 2027/1/1
  assert.match(g[1][12], />="&DATE\(2027,3,1\).*<"&DATE\(2027,4,1\)/);
  assert.equal(g[3][1], '=SUM(B2:B3)');
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.parseCategories_(g.map((r) => r[0])))), cats);
});
