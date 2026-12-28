// お試し用（URLに ?demo を付けて開く）。通信せず、架空のデータで動く。
const P = ['施設代', '大会参加費', '遠征費', '印刷代', '雑費', '備品代', '消耗品代'];
const items = [{
  id: 'a', by: 'staff@example.com', date: '2026-12-20', payee: 'サンプル体育館', total: 2400, payment: '現金',
  lines: [{ dept: 'P', category: '施設代', amount: 2400 }], memo: '', photo: '', status: '受付', ledgerRows: '',
}];
let row = 300;
const post = (x) => {
  x.status = '転記済';
  x.ledgerRows = `A${row}:G${row + x.lines.length - 1}`;
  row += x.lines.length;
  return x.ledgerRows;
};

export async function mock(action, b) {
  await new Promise((r) => setTimeout(r, 400));
  const ok = (data) => ({ ok: true, data });
  if (action === 'init') {
    return ok({
      user: { name: 'お試し', email: 'demo@example.com', admin: true },
      ledger: '領収書（お試し）',
      depts: [{ code: 'P', name: 'ポン' }, { code: 'Ja', name: 'ジャズ' }, { code: 'E', name: '育成' }],
      categories: { P, Ja: ['大会参加費', '衣装代'], E: ['レッスン費'] },
    });
  }
  if (action === 'read') {
    return ok({
      date: '2026-12-28', payee: 'サンプル文具店', total: 1320, payment: '', dept: 'P', category: '備品代',
      memo: '養生テープ', notes: ['現金かカードか、写真からは分かりませんでした'],
    });
  }
  if (action === 'submit') {
    const x = b.expense;
    if (!b.force && items.some((i) => i.date === x.date && i.total === x.total)) {
      return {
        ok: false, code: 'CONFIRM', message: '登録の前に確認してください',
        extra: { warnings: ['同じ日付・同じ金額の記録がすでにあります。二重登録でないか確かめてください'] },
      };
    }
    const item = { ...x, id: b.requestId, by: 'demo@example.com', photo: '', status: '受付', ledgerRows: '' };
    items.unshift(item);
    return ok({ id: item.id, ledgerRows: b.post ? post(item) : undefined });
  }
  if (action === 'list') return ok(structuredClone(items));
  const x = items.find((i) => i.id === b.id);
  if (action === 'approve') return ok({ ledgerRows: post(x) });
  x.status = '却下';
  return ok({});
}
