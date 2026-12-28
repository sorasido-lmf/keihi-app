// 徴収・メンバー・収入・収支の画面（管理者だけに出る）
const M = ['4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月', '1月', '2月', '3月'];
const ALL = M.map((_, i) => i);
const DEPT = { P: 'ポン', Ja: 'ジャズ', E: '育成' };
const METHODS = [['', '未記入'], ['現金', '現金'], ['振込', '振込'], ['PayPay', 'PayPay']];
const CARRY = '繰越金';
export const BOOK_VIEWS = ['home', 'collect', 'members', 'income', 'pl'];

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
const yen = (n) => (n < 0 ? '−' : '') + '¥' + Math.abs(n).toLocaleString('ja-JP');
const sum = (a) => a.reduce((x, y) => x + y, 0);
const today = () => { const d = new Date(); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-'); };

export function createBook({ api, ask, banner }) {
  let S = null;            // 帳簿の内容。端末には保存しない
  let CUR = 0;
  let failed = false;
  let pending = 0;         // 送信中の入金記録の数
  let chain = Promise.resolve();
  let undo = null;
  let timer;
  let onok = null;
  let sent = null;         // 入力画面ごとの受付番号（通信が切れて押し直しても1回だけ書く）
  let parked = false;
  const U = { view: 'home', plan: null, mi: 0, flag: '', only: false, table: false, dept: 'all', per: 'ytd', q: '', sel: new Set(), bulk: false };

  // ── 計算 ──
  const mem = (id) => S.members.find((m) => m.id === id) || { id, name: id, flags: [], start: 0, leave: null, memo: '' };
  const plan = (id) => S.plans.find((p) => p.id === id);
  const active = (m, mi) => m.start <= mi && (m.leave == null || mi <= m.leave);
  const rest = (c) => (c.exempt ? 0 : Math.max(0, c.amount - c.paid));
  const owed = (c) => (c.month <= CUR ? rest(c) : 0);
  const stat = (c) => (c.exempt ? ['免除', ''] : c.paid >= c.amount ? ['入金済', 'ok'] : c.month > CUR && !c.paid ? ['予定', ''] : c.paid ? ['一部', 'ng'] : ['未収', 'ng']);
  const label = (c) => { const p = plan(c.plan); return p.name + (p.monthly ? ' ' + M[c.month] : ''); };
  const pick = (c) => ({ amount: c.amount, paid: c.paid, date: c.date, method: c.method, exempt: c.exempt, memo: c.memo });
  const zero = () => Array(12).fill(0);

  /** 部門・科目ごとの月別の実績と予算 */
  function table(kind) {
    const t = {};
    const row = (d, c) => (t[d + '|' + c] ??= { dept: d, cat: c, act: zero(), bud: zero() });
    S.budget.filter((b) => b.kind === kind).forEach((b) => { const r = row(b.dept, b.cat); b.m.forEach((v, i) => { r.bud[i] += v; }); });
    if (kind === 'out') S.out.forEach((o) => { const r = row(o.dept, o.cat); o.m.forEach((v, i) => { r.act[i] += v; }); });
    else {
      S.charges.forEach((c) => { if (c.paid) { const p = plan(c.plan); row(p.dept, p.cat).act[c.month] += c.paid; } });
      S.incomes.forEach((i) => { row(i.dept, i.cat).act[i.month] += i.amount; });
    }
    return Object.values(t);
  }
  const monthly = (kind) => { const t = table(kind); return ALL.map((i) => sum(t.map((r) => r.act[i]))); };
  const running = (inc, out) => { let b = 0; return ALL.map((i) => (b += inc[i] - out[i])); };
  const incomeCats = (d) => S.budget.filter((b) => b.kind === 'in' && b.dept === d && b.cat !== CARRY).map((b) => b.cat);

  // ── 部品 ──
  const chips = (arr, cur, a) => '<div class="chips">' + arr.map(([v, t]) => `<button class="chip" data-a="${a}" data-v="${esc(v)}" aria-pressed="${v === cur}">${esc(t)}</button>`).join('') + '</div>';
  const flagChips = () => chips([['', '全員'], ...S.flags.map((f) => [f, f])], U.flag, 'flag');
  const pills = (m) => m.flags.map((f) => `<span class="pill">${esc(f)}</span>`).join('') + (m.leave != null ? `<span class="pill">${M[m.leave] || '前年度'}末で退会</span>` : '');
  const F = (l, h) => `<label class="f">${l}${h}</label>`;
  const inp = (id, v = '', x = '') => `<input id="${id}" value="${esc(v)}" autocomplete="off" ${x}>`;
  const sel = (id, arr, v) => `<select id="${id}">${arr.map(([k, t]) => `<option value="${esc(k)}" ${String(k) === String(v) ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
  const checks = (a, arr, on) => `<div class="pick">${arr.map(([v, t]) => `<label><input type="checkbox" data-${a}="${esc(v)}" ${on(v) ? 'checked' : ''}>${esc(t)}</label>`).join('')}</div>`;
  const ticked = (a) => [...document.querySelectorAll(`[data-${a}]:checked`)].map((e) => e.dataset[a]);
  const mons = M.map((x, i) => [i, x]);
  const depts = Object.entries(DEPT);
  const opts = (a) => a.map((x) => [x, x]);
  const num = (id) => { const t = $('#' + id).value.normalize('NFKC').replace(/[,¥\\円\s]/g, ''); return /^\d+$/.test(t) ? Number(t) : NaN; };

  // ── 画面 ──
  const V = {
    home() {
      const now = S.charges.filter((c) => c.month === CUR && !c.exempt);
      const got = sum(now.map((c) => c.paid));
      const all = sum(now.map((c) => c.amount));
      const pct = all ? Math.floor(got / all * 100) : 100;
      const late = S.members.map((m) => ({ m, cs: S.charges.filter((c) => c.member === m.id && owed(c)) }))
        .filter((x) => x.cs.length).map((x) => ({ ...x, v: sum(x.cs.map(owed)) })).sort((a, b) => b.v - a.v);
      const inc = monthly('in');
      const out = monthly('out');
      const pre = sum(S.charges.filter((c) => c.month > CUR).map((c) => c.paid));
      const bal = running(inc, out);
      return `<h1>${late.length ? `未収は${late.length}名、${yen(sum(late.map((x) => x.v)))}` : '未収はありません'}</h1>
      <div class="card kpi">
        <div><span class="sub">${M[CUR]}の徴収</span><b>${pct}%</b><div class="bar"><i style="width:${pct}%"></i></div><span class="sub">${yen(got)} / ${yen(all)}</span></div>
        <div><span class="sub">手元にあるべき額</span><b>${yen(bal[11] + S.cards)}</b><span class="sub">うち前受け ${yen(pre)}${S.cards ? `、未引落のカード ${yen(S.cards)}` : ''}</span></div>
        <div><span class="sub">今年度の収入</span><b>${yen(sum(inc.slice(0, CUR + 1)))}</b><span class="sub">${M[CUR]}まで（繰越金を含む）</span></div>
        <div><span class="sub">今年度の支出</span><b>${yen(sum(out.slice(0, CUR + 1)))}</b><span class="sub">${M[CUR]}まで</span></div>
      </div>
      <h2>未収のメンバー</h2>
      <div class="card list">${late.map(({ m, cs, v }) => `<div class="line-row"><button class="nm" data-a="member" data-v="${esc(m.id)}">${esc(m.name)}<small>${cs.map((c) => esc(label(c))).join('、')}</small></button><b class="n">${yen(v)}</b><button class="st" data-a="payall" data-v="${esc(m.id)}">受領</button></div>`).join('') || '<div class="line-row">全員から受け取っています。</div>'}</div>
      <h2>月ごとの収入と支出</h2>
      <div class="card"><div class="key"><span><i style="background:var(--in)"></i>収入</span><span><i style="background:var(--out)"></i>支出</span></div><svg id="c1" role="img" aria-label="月ごとの収入と支出の棒グラフ"></svg><div class="tip" id="tip">月を押すと金額が出ます</div>
      <h2>収支の累計</h2><svg id="c2" class="s" role="img" aria-label="収支の累計の折れ線グラフ"></svg>
      <details><summary>表で見る</summary><div class="scroll"><table><tr><th class="name">月</th><th>収入</th><th>支出</th><th>収支の累計</th></tr>${bal.map((b, i) => `<tr><td class="name">${M[i]}</td><td>${yen(inc[i])}</td><td>${yen(out[i])}</td><td>${yen(b)}</td></tr>`).join('')}</table></div></details></div>`;
    },

    collect() {
      if (U.plan) return planView();
      const head = '<div class="head"><h1>徴収</h1><button class="btn" data-a="newplan">徴収を追加</button></div>' + chips([['', '項目ごと'], ['1', '年間の表']], U.table ? '1' : '', 'table');
      const once = S.plans.filter((p) => !p.monthly).sort((a, b) => b.month - a.month);
      if (U.table) {
        const ms = S.members.filter((m) => !U.flag || m.flags.includes(U.flag));
        const code = depts.find(([, n]) => n === U.flag)?.[0];
        const mon = S.plans.filter((p) => p.monthly && (!code || p.dept === code)).map((p) => p.id);
        const cell = (cs) => {
          if (!cs.length) return '<td></td>';
          const k = cs.every((c) => c.exempt) ? ['免', ''] : cs.every((c) => !rest(c)) ? ['済', 'ok'] : cs.some((c) => c.paid) ? ['一部', 'ng'] : cs.some(owed) ? ['未', 'ng'] : ['予', 'pl'];
          return `<td><button class="cell ${k[1]}" data-a="cell" data-v="${esc(cs.map((c) => c.id).join())}" aria-label="${esc(mem(cs[0].member).name + ' ' + M[cs[0].month] + ' ' + k[0])}">${k[0]}</button></td>`;
        };
        return head + flagChips() + `<p class="sub">マスを押すと、入金済みになります。入金済みのマスを押すと、確認のうえで未収に戻せます。</p><div class="card list scroll"><table class="mx"><tr><th class="name">名前</th>${M.map((x) => `<th>${x}</th>`).join('')}${once.map((p) => `<th>${esc(p.name)}</th>`).join('')}</tr>${ms.map((m) => {
          const mine = S.charges.filter((c) => c.member === m.id);
          return `<tr><td class="name">${esc(m.name)}</td>${ALL.map((i) => cell(mine.filter((c) => c.month === i && mon.includes(c.plan)))).join('')}${once.map((p) => cell(mine.filter((c) => c.plan === p.id))).join('')}</tr>`;
        }).join('')}</table></div>`;
      }
      const card = (p, mi) => {
        const cs = S.charges.filter((c) => c.plan === p.id && c.month === mi && !c.exempt);
        if (!cs.length) return '';
        const a = sum(cs.map((c) => c.amount));
        const g = sum(cs.map((c) => c.paid));
        const n = cs.filter((c) => !rest(c)).length;
        return `<button class="card plan" data-a="plan" data-v="${esc(p.id)}" data-m="${mi}"><span class="t"><b>${esc(p.name)}</b><span class="n">${n}/${cs.length}名</span></span><div class="bar"><i style="width:${a ? g / a * 100 : 0}%"></i></div><span class="t sub"><span>${yen(g)} / ${yen(a)}</span><span>${n === cs.length ? '完了' : '残り ' + yen(a - g)}</span></span></button>`;
      };
      return head + '<h2>毎月の会費</h2>' + chips(M.map((x, i) => [String(i), x]), String(U.mi), 'mi')
        + `<div class="grid">${S.plans.filter((p) => p.monthly).map((p) => card(p, U.mi)).join('') || '<p class="sub">この月の会費はありません。</p>'}</div>
        <h2>特別徴収など</h2><div class="grid">${once.map((p) => card(p, p.month)).join('') || '<p class="sub">まだありません。</p>'}</div>`;
    },

    members() {
      const ms = S.members.filter((m) => (!U.flag || m.flags.includes(U.flag)) && m.name.replace(/\s/g, '').includes(U.q.replace(/\s/g, '')));
      return `<div class="head"><h1>メンバー <span class="sub">${ms.filter((m) => active(m, CUR)).length}名在籍</span></h1><button class="btn" data-a="newmember">メンバーを追加</button></div>
      <input id="q" type="search" placeholder="名前で探す" aria-label="名前で探す" value="${esc(U.q)}">${flagChips()}
      <div class="chips"><button class="chip" data-a="bulk" aria-pressed="${U.bulk}">まとめてフラグをつける</button><button class="chip" data-a="newflag">フラグを新しく作る</button></div>
      ${U.bulk ? `<div class="card bulk"><b>${U.sel.size}名を選択中</b>${F('フラグ', sel('bf', opts(S.flags), U.bf))}<div class="two"><button class="btn" data-a="bon" ${U.sel.size ? '' : 'disabled'}>つける</button><button class="btn g" data-a="boff" ${U.sel.size ? '' : 'disabled'}>外す</button></div></div>` : ''}
      <div class="card list">${ms.map((m) => {
        const v = sum(S.charges.filter((c) => c.member === m.id).map(owed));
        return `<div class="line-row">${U.bulk ? `<input type="checkbox" data-a="sel" data-v="${esc(m.id)}" aria-label="${esc(m.name)}を選ぶ" ${U.sel.has(m.id) ? 'checked' : ''}>` : ''}<button class="nm" data-a="member" data-v="${esc(m.id)}">${esc(m.name)}<small>${pills(m)}</small></button>${v ? `<span class="pill late n">未収 ${yen(v)}</span>` : ''}</div>`;
      }).join('') || '<div class="line-row">当てはまる人はいません。</div>'}</div>`;
    },

    income() {
      const by = {};
      table('in').forEach((r) => { const v = sum(r.act); if (v) by[r.cat] = (by[r.cat] || 0) + v; });
      const top = Object.entries(by).sort((a, b) => b[1] - a[1]);
      return `<div class="head"><h1>収入 ${yen(sum(top.map((x) => x[1])))}</h1><button class="btn" data-a="newincome">収入を追加</button></div>
      <div class="card">${top.map(([k, v]) => `<div class="hb"><div class="t"><span>${esc(k)}</span><b class="n">${yen(v)}</b></div><div class="bar"><i style="width:${v / top[0][1] * 100}%;background:var(--in)"></i></div></div>`).join('')}<p class="sub">会費や特別徴収は、徴収の画面で入金を記録すると自動で入ります。</p></div>
      <h2>徴収以外の収入</h2><div class="card list">${[...S.incomes].sort((a, b) => b.month - a.month).map((i) => {
        const body = `${esc(i.from || i.cat)}<small>${M[i.month] || ''}　${DEPT[i.dept] || ''}・${esc(i.cat)}</small>`;
        return `<div class="line-row">${i.cat === CARRY ? `<span class="nm">${body}</span>` : `<button class="nm" data-a="income" data-v="${esc(i.id)}">${body}</button>`}<b class="n">${yen(i.amount)}</b></div>`;
      }).join('') || '<div class="line-row">まだありません。</div>'}</div>`;
    },

    pl() {
      const val = (r) => (U.per === 'm' ? [r.bud[U.mi], r.act[U.mi]]
        : U.per === 'ytd' ? [sum(r.bud.slice(0, CUR + 1)), sum(r.act.slice(0, CUR + 1))]
          : [sum(r.bud), sum(ALL.map((i) => (i <= CUR ? r.act[i] : r.bud[i])))]);
      const part = (k) => {
        const o = {};
        table(k).filter((r) => U.dept === 'all' || r.dept === U.dept).forEach((r) => { const v = val(r); o[r.cat] = o[r.cat] ? [o[r.cat][0] + v[0], o[r.cat][1] + v[1]] : v; });
        return Object.entries(o).filter(([, v]) => v[0] || v[1]);
      };
      const I = part('in');
      const O = part('out');
      const t = (a, i) => sum(a.map((x) => x[1][i]));
      const line = (n, b, a, cls = '') => `<tr class="${cls}"><td class="name">${esc(n)}</td><td>${yen(b)}</td><td>${yen(a)}</td><td>${a - b > 0 ? '+' : ''}${yen(a - b)}</td></tr>`;
      const net = t(I, 1) - t(O, 1);
      const w = { m: M[U.mi] + 'の', ytd: M[CUR] + 'までの', fy: '年度末の見込みは' }[U.per];
      return `<h1>${w}${net >= 0 ? '黒字' : '赤字'} ${yen(Math.abs(net))}</h1>
      ${chips([['all', '全体'], ...depts], U.dept, 'dept')}${chips([['m', '月ごと'], ['ytd', '今年度の累計'], ['fy', '年度末の見込み']], U.per, 'per')}${U.per === 'm' ? chips(M.map((x, i) => [String(i), x]), String(U.mi), 'mi') : ''}
      <div class="card list scroll"><table><tr><th class="name">科目</th><th>予算</th><th>${U.per === 'fy' ? '見込み' : '実績'}</th><th>差</th></tr>
      <tr class="sec"><td class="name" colspan="4">収入</td></tr>${I.map(([n, v]) => line(n, ...v)).join('')}${line('収入の合計', t(I, 0), t(I, 1), 'sum')}
      <tr class="sec"><td class="name" colspan="4">支出</td></tr>${O.map(([n, v]) => line(n, ...v)).join('')}${line('支出の合計', t(O, 0), t(O, 1), 'sum')}${line('収支', t(I, 0) - t(O, 0), net, 'sum')}</table></div>
      <p class="note">${U.per === 'fy' ? `見込みは、${M[CUR]}までの実績に残りの月の予算を足した額です。` : '会費は、受け取った日ではなく「何月分か」で集計しています。'}支出は帳簿に記入済みの領収書の合計で、4月には前年度3月のカード購入分を含みます。繰越金は4月の収入に入っています。</p>`;
    },
  };

  function planView() {
    const p = plan(U.plan);
    const mi = p.monthly ? U.mi : p.month;
    const cs = S.charges.filter((c) => c.plan === p.id && c.month === mi);
    const show = cs.filter((c) => (!U.flag || mem(c.member).flags.includes(U.flag)) && (!U.only || rest(c)));
    const un = show.filter(rest);
    return `<div class="head"><h1>${esc(p.name)}<span class="sub"> ${M[mi]}分</span></h1><button class="btn g" data-a="back">一覧に戻る</button></div>
    <p class="sub">基本 ${yen(p.amount)}${p.alt !== null && p.altFlag ? `、${esc(p.altFlag)} ${yen(p.alt)}` : ''}。集計先は${DEPT[p.dept]}の「${esc(p.cat)}」。</p>
    <div class="gap"></div>${flagChips()}${chips([['', '全部'], ['1', '未収だけ']], U.only ? '1' : '', 'only')}
    <div class="head"><b class="n">${show.length}名　残り ${yen(sum(show.map(rest)))}</b><button class="btn" data-a="payshown" ${un.length ? '' : 'disabled'}>表示中の${un.length}名を入金済みに</button></div>
    <div class="card list">${show.map((c) => {
      const [t, k] = stat(c);
      return `<div class="line-row"><button class="nm" data-a="charge" data-v="${esc(c.id)}">${esc(mem(c.member).name)}<small>${yen(c.amount)}${c.paid && rest(c) ? `（入金 ${yen(c.paid)}）` : ''}${c.date ? '　' + esc(c.date.slice(5).replace('-', '/')) : ''} ${esc(c.method)}${c.memo ? '　' + esc(c.memo) : ''}</small></button><button class="st ${k}" data-a="toggle" data-v="${esc(c.id)}">${t}</button></div>`;
    }).join('') || '<div class="line-row">当てはまる人はいません。</div>'}</div>
    <p class="note">右のボタンで入金済みにします。名前を押すと、金額の変更・一部入金・免除ができます。</p>
    ${S.charges.some((c) => c.plan === p.id && c.paid) ? '' : '<button class="text" data-a="delplan">この徴収を取り消す</button>'}`;
  }

  function charts() {
    const a = $('#c1');
    if (!a) return;
    const inc = monthly('in');
    const out = monthly('out');
    const W = a.clientWidth;
    if (!W) return;
    const L = 46;
    const step = (W - L) / 12;
    const nice = (v) => { const u = 10 ** Math.floor(Math.log10(v / 4)); return [1, 2, 2.5, 5, 10].map((k) => k * u).find((k) => k * 4 >= v); };
    const lab = (v) => (v ? (v / 10000).toLocaleString('ja-JP') + '万' : '0');
    const xs = (y) => M.map((x, i) => (W < 520 && i % 2 ? '' : `<text x="${L + step * (i + 0.5)}" y="${y}" text-anchor="middle">${x}</text>`)).join('');
    const k = nice(Math.max(1000, ...inc, ...out));
    const H = 198;
    const w = Math.min(20, step / 2 - 3);
    const yy = (v) => H - v / (k * 4) * (H - 14);
    const bar = (x, v, c) => {
      if (!(v > 0)) return '';
      const h = H - yy(v);
      const r = Math.min(4, h, w / 2);
      return `<path fill="var(--${c})" d="M${x} ${H}v${-(h - r)}q0 ${-r} ${r} ${-r}h${w - 2 * r}q${r} 0 ${r} ${r}v${h - r}z"/>`;
    };
    a.innerHTML = [0, 1, 2, 3, 4].map((i) => `<line x1="${L}" x2="${W}" y1="${yy(i * k)}" y2="${yy(i * k)}" stroke="var(--line)"/><text x="${L - 6}" y="${yy(i * k) + 4}" text-anchor="end">${lab(i * k)}</text>`).join('')
      + ALL.map((i) => { const cx = L + step * (i + 0.5); return bar(cx - w - 1, inc[i], 'in') + bar(cx + 1, out[i], 'out') + `<rect x="${L + step * i}" y="0" width="${step}" height="${H}" fill="transparent" data-tip="${M[i]}　収入 ${yen(inc[i])}　支出 ${yen(out[i])}　差 ${yen(inc[i] - out[i])}"/>`; }).join('') + xs(220);
    const v = running(inc, out).slice(0, CUR + 1);
    const lo = Math.min(0, ...v);
    const hi = Math.max(0, ...v);
    const h2 = 108;
    const y = (n) => h2 - (n - lo) / ((hi - lo) || 1) * (h2 - 26);
    const x = (i) => L + step * (i + 0.5);
    const e = v.length - 1;
    $('#c2').innerHTML = `<line x1="${L}" x2="${W}" y1="${y(0)}" y2="${y(0)}" stroke="var(--line)"/><text x="${L - 6}" y="${y(0) + 4}" text-anchor="end">0</text><polyline fill="none" stroke="var(--in)" stroke-width="2" stroke-linejoin="round" points="${v.map((n, i) => x(i) + ',' + y(n)).join(' ')}"/><circle cx="${x(e)}" cy="${y(v[e])}" r="5" fill="var(--in)" stroke="var(--card)" stroke-width="2"/><text x="${Math.min(x(e), W - 40)}" y="${y(v[e]) - 12}" text-anchor="middle" class="end">${yen(v[e])}</text>` + xs(130)
      + v.map((n, i) => `<rect x="${L + step * i}" y="0" width="${step}" height="${h2}" fill="transparent" data-tip="${M[i]}までの累計 ${yen(n)}"/>`).join('');
  }

  function draw() {
    const box = $('#v-book');
    if (box.hidden) return;
    if (!S) {
      box.innerHTML = failed ? '<button class="btn" data-a="reload">もう一度読み込む</button>' : '<p class="sub" role="status">帳簿を読み込んでいます…</p>';
      return;
    }
    if (U.plan && !plan(U.plan)) U.plan = null;
    const q = document.activeElement?.id === 'q' ? document.activeElement.selectionStart : null;
    box.innerHTML = V[U.view]();
    if (q !== null && $('#q')) { $('#q').focus(); $('#q').setSelectionRange(q, q); }
    charts();
  }

  // ── 読み書き ──
  function take(book) {
    const first = !S;
    S = book;
    CUR = S.cur;
    failed = false;
    if (first) U.mi = CUR;
    draw();
  }
  async function load() {
    if (pending) return;
    try {
      const r = await api('book');
      if (!pending) take(r);
    } catch (e) {
      S = null; // 古い内容のまま操作させない
      failed = true;
      draw();
      banner(e.message, true);
    }
  }

  function toast(msg, back) {
    undo = back;
    $('#toast').innerHTML = `<span>${esc(msg)}</span>${back ? '<button data-a="undo">元に戻す</button>' : ''}`;
    $('#toast').hidden = false;
    clearTimeout(timer);
    timer = setTimeout(() => { $('#toast').hidden = true; undo = null; }, 8000);
  }

  /** 入金の記録。画面を先に変え、裏で順番に送る */
  function record(list, msg, isUndo) {
    if (!list.length) return;
    const items = list.map(({ c, next }) => ({ id: c.id, ...next, was: pick(c) }));
    const back = list.map(({ c }) => ({ id: c.id, next: pick(c) }));
    list.forEach(({ c, next }) => Object.assign(c, next));
    pending++;
    draw();
    toast(msg, isUndo ? null : back);
    const requestId = crypto.randomUUID();
    chain = chain.then(async () => {
      try {
        const r = await api('setCharges', { items, requestId });
        pending--;
        if (!pending) take(r);
      } catch (e) {
        pending--;
        $('#toast').hidden = true;
        undo = null;
        if (e.code !== 'AUTH') await load();
        banner('記録できませんでした。' + e.message, true);
      }
    });
  }
  const paidNow = (c) => ({ ...pick(c), paid: c.amount, date: today(), method: '現金', exempt: false });
  const unpaid = (c) => ({ ...pick(c), paid: 0, date: '', method: '' });
  const askUnpay = (cs) => ask('入金の記録を取り消しますか', cs.map((c) => `${mem(c.member).name}　${label(c)}　${yen(c.paid)}`), '未収に戻す');

  /** 入力画面からの保存。返事が来るまで閉じない */
  async function commit(action, body, msg, after) {
    const send = (force) => api(action, { ...body, force, requestId: sent });
    let r;
    try { r = await send(false); } catch (e) {
      if (e.code !== 'CONFIRM') throw e;
      if (!await ask(e.message, e.extra.warnings, 'それでも登録する')) return false;
      r = await send(true);
    }
    after?.(r);
    take(r);
    toast(msg);
    return true;
  }

  function dlg(html, ok, text = '保存') {
    onok = ok;
    sent = crypto.randomUUID();
    $('#d').innerHTML = `<form novalidate>${html}<p id="de" class="err" role="alert" hidden></p><div class="foot"><button type="button" class="btn g" data-a="close">閉じる</button><button class="btn" id="dok">${text}</button></div></form>`;
    if (!$('#d').open) $('#d').showModal();
    $('#d').scrollTop = 0;
  }
  const stop = (id, m) => { if (id) $('#' + id).focus(); throw new Error(m); };

  function chargeDlg(id) {
    const c = S.charges.find((x) => x.id === id);
    dlg(`<h2>${esc(mem(c.member).name)}</h2><p class="sub">${esc(plan(c.plan).name)} ${M[c.month]}分</p><div class="two">${F('請求額（円）', inp('ca', c.amount, 'inputmode="numeric"'))}${F('入金額（円）', inp('cp', c.paid, 'inputmode="numeric"'))}${F('入金日', inp('cd', c.date || (c.paid ? '' : today()), 'type="date"'))}${F('受け取り方', sel('cm', METHODS, c.method || (c.paid ? '' : '現金')))}</div>${F('メモ', inp('ce', c.memo, 'maxlength="200"'))}<div class="pick"><label><input type="checkbox" id="cx" ${c.exempt ? 'checked' : ''}>免除・対象外にする</label></div>`, () => {
      const a = num('ca');
      const b = num('cp');
      if (Number.isNaN(a)) stop('ca', '請求額を入力してください');
      if (Number.isNaN(b)) stop('cp', '入金額を入力してください（なければ0）');
      if (b > a) stop('cp', '入金額が請求額より多くなっています');
      const now = S.charges.find((x) => x.id === id);
      if (!now) stop('', 'この記録は見つかりません。閉じて確かめてください。');
      record([{ c: now, next: { amount: a, paid: b, date: b ? $('#cd').value : '', method: b ? $('#cm').value : '', exempt: $('#cx').checked, memo: $('#ce').value.trim() } }], mem(c.member).name + 'の記録を変えました');
    });
  }

  function memberDlg(id) {
    const m = id ? mem(id) : { name: '', flags: [], start: CUR, leave: null, memo: '' };
    const cs = id ? S.charges.filter((c) => c.member === id && (c.month <= CUR || c.paid)).sort((a, b) => b.month - a.month) : [];
    dlg(`<h2>${id ? esc(m.name) : 'メンバーを追加'}</h2>${F('名前', inp('mn', m.name, 'maxlength="40"'))}<p class="lab">フラグ</p>${checks('mf', opts(S.flags), (v) => m.flags.includes(v))}<div class="two">${F('会費の開始', sel('mj', mons, m.start))}${F('退会', sel('ml', [['', '在籍中'], ...mons.map(([i, x]) => [i, x + '末'])], m.leave ?? ''))}</div>${F('メモ', inp('mm', m.memo, 'maxlength="200"'))}<p class="sub">${id ? 'フラグや退会の月を変えると、今月からの未入金の会費が作り直されます。' : '会費の開始の月から3月までの会費が作られます。'}</p>
    ${cs.length ? `<h2>徴収の記録</h2><p class="sub">入金の合計 ${yen(sum(cs.map((c) => c.paid)))}　未収 ${yen(sum(cs.map(owed)))}</p>${cs.map((c) => `<div class="line-row flat"><span>${M[c.month]}　${esc(plan(c.plan).name)}</span><span class="n">${yen(c.amount)}　<b>${stat(c)[0]}</b></span></div>`).join('')}` : ''}`, async () => {
      const name = $('#mn').value.trim();
      if (!name) stop('mn', '名前を入力してください');
      const member = { id, name, flags: ticked('mf'), start: +$('#mj').value, leave: $('#ml').value === '' ? null : +$('#ml').value, memo: $('#mm').value.trim() };
      if (member.leave !== null && member.leave !== m.leave
        && !await ask(`${name}を${M[member.leave]}末で退会にしますか`, ['その後の月の未入金の請求が消えます'], '退会にする')) return false;
      return commit('saveMember', { member }, name + (id ? 'を保存しました' : 'を追加しました'));
    });
  }

  function planDlg() {
    const ms = S.members.filter((m) => active(m, CUR));
    const cats = incomeCats('P');
    dlg(`<h2>徴収を追加</h2>${F('名前', inp('pn', '', 'placeholder="例：衣装代" maxlength="40"'))}<div class="two">${F('金額（円）', inp('pa', '', 'inputmode="numeric"'))}${F('徴収のしかた', sel('pk', [['once', '1回だけ'], ['monthly', '毎月']], 'once'))}${F('何月分（毎月なら開始月）', sel('pm', mons, CUR))}${F('部門', sel('pd', depts, 'P'))}</div>${F('集計する科目', sel('pc', opts(cats), '特別レッスン費'))}
    <h2>フラグで選ぶ</h2>${checks('pf', opts(S.flags), () => false)}
    <h2>一人ずつ選ぶ</h2><p class="sub">フラグで選んだあと、ここで足したり外したりできます。</p>${checks('pp', ms.map((m) => [m.id, m.name]), () => false)}
    <h2>フラグの人だけ金額を変える</h2><div class="two">${F('フラグ', sel('rf', [['', '使わない'], ...opts(S.flags)], ''))}${F('金額（円）', inp('ra', '', 'inputmode="numeric"'))}</div><p class="sumline n" id="ps"></p>`, async () => {
      const name = $('#pn').value.trim();
      const amount = num('pa');
      const members = ticked('pp');
      const altFlag = $('#rf').value;
      if (!name) stop('pn', '名前を入力してください');
      if (!(amount > 0)) stop('pa', '金額を入力してください');
      if (!members.length) stop('', '対象のメンバーを選んでください');
      if (altFlag && Number.isNaN(num('ra'))) stop('ra', 'フラグの人の金額を入力してください');
      const p = { name, amount, members, altFlag, alt: altFlag ? num('ra') : null, monthly: $('#pk').value === 'monthly', month: +$('#pm').value, dept: $('#pd').value, cat: $('#pc').value, flags: ticked('pf') };
      return commit('addPlan', { plan: p }, `${name}を${members.length}名に追加しました`, (r) => {
        Object.assign(U, { view: 'collect', table: false, plan: r.plans.find((x) => x.name === name)?.id || null, mi: p.month, flag: '', only: false });
      });
    }, '追加');
    planSum();
  }
  function planSum() {
    if (!$('#ps')) return;
    const ids = ticked('pp');
    const rf = $('#rf').value;
    $('#ps').textContent = `${ids.length}名　${$('#pk').value === 'monthly' ? '1か月 ' : '合計 '}${yen(sum(ids.map((i) => (rf && mem(i).flags.includes(rf) ? num('ra') : num('pa')) || 0)))}`;
  }

  function incomeDlg(id) {
    const i = id ? S.incomes.find((x) => x.id === id) : { month: CUR, dept: 'P', cat: '出演料', amount: '', from: '', memo: '', date: today(), method: '現金' };
    dlg(`<h2>${id ? '収入を直す' : '収入を追加'}</h2><div class="two">${F('何月分', sel('im', mons, i.month))}${F('金額（円）', inp('ia', i.amount, 'inputmode="numeric"'))}${F('部門', sel('id', depts, i.dept))}${F('科目', sel('ic', opts(incomeCats(i.dept)), i.cat))}${F('入金日', inp('it', i.date, 'type="date"'))}${F('受け取り方', sel('iw', METHODS, i.method))}</div>${F('相手・行事名', inp('if', i.from, 'maxlength="80"'))}${F('メモ', inp('ie', i.memo, 'maxlength="200"'))}<p class="sub">全員分をまとめた合計額でも入れられます。徴収の画面で入金を記録した分は、二重になるので入れないでください。</p>${id ? '<button type="button" class="text" data-a="delincome">この収入を消す</button>' : ''}`, () => {
      const amount = num('ia');
      if (!(amount > 0)) stop('ia', '金額を入力してください');
      return commit('saveIncome', { income: { id, month: +$('#im').value, amount, dept: $('#id').value, cat: $('#ic').value, date: $('#it').value, method: $('#iw').value, from: $('#if').value.trim(), memo: $('#ie').value.trim() } }, `収入 ${yen(amount)} を保存しました`);
    });
    $('#d').dataset.id = id || '';
  }

  // ── 操作 ──
  const reset = () => Object.assign(U, { plan: null, flag: '', only: false });
  const A = {
    reload() { failed = false; draw(); banner(''); load(); },
    undo() {
      const b = undo;
      $('#toast').hidden = true;
      undo = null;
      if (b && S) record(b.map(({ id, next }) => ({ c: S.charges.find((c) => c.id === id), next })).filter((x) => x.c), '元に戻しました', true);
    },
    close() { $('#d').close(); },
    back() { reset(); draw(); },
    flag(v) { U.flag = v; draw(); },
    only(v) { U.only = !!v; draw(); },
    table(v) { U.table = !!v; U.flag = ''; draw(); },
    mi(v) { U.mi = +v; draw(); },
    dept(v) { U.dept = v; draw(); },
    per(v) { U.per = v; draw(); },
    plan(v, b) { reset(); U.plan = v; U.mi = +b.dataset.m; draw(); scrollTo(0, 0); },
    async toggle(v) {
      const c = S.charges.find((x) => x.id === v);
      if (c.exempt) return chargeDlg(v);
      if (rest(c)) return record([{ c, next: paidNow(c) }], mem(c.member).name + 'を入金済みにしました');
      if (await askUnpay([c])) A.revert([v]);
    },
    async cell(v) {
      const cs = v.split(',').map((i) => S.charges.find((c) => c.id === i));
      const open = cs.filter(rest);
      if (open.length) return record(open.map((c) => ({ c, next: paidNow(c) })), mem(cs[0].member).name + 'を入金済みにしました');
      const paid = cs.filter((c) => c.paid && !c.exempt);
      if (!paid.length) return chargeDlg(cs[0].id);
      if (await askUnpay(paid)) A.revert(paid.map((c) => c.id));
    },
    revert(ids) {
      const cs = S ? S.charges.filter((c) => ids.includes(c.id) && c.paid) : [];
      if (cs.length) record(cs.map((c) => ({ c, next: unpaid(c) })), mem(cs[0].member).name + 'を未収に戻しました');
    },
    payall(v) { record(S.charges.filter((c) => c.member === v && owed(c)).map((c) => ({ c, next: paidNow(c) })), mem(v).name + 'の未収を入金済みにしました'); },
    async payshown() {
      const p = plan(U.plan);
      const mi = p.monthly ? U.mi : p.month;
      const find = () => S.charges.filter((c) => c.plan === p.id && c.month === mi && rest(c) && (!U.flag || mem(c.member).flags.includes(U.flag)));
      const cs = find();
      if (!await ask(`${cs.length}名を入金済みにしますか`, [`${p.name} ${M[mi]}分　合計 ${yen(sum(cs.map(rest)))}`, '受け取り方は現金、入金日は今日になります'], '入金済みにする') || !S) return;
      const list = find();
      record(list.map((c) => ({ c, next: paidNow(c) })), list.length + '名を入金済みにしました');
    },
    charge: chargeDlg,
    member: memberDlg,
    newmember() { memberDlg(); },
    newplan: planDlg,
    income: incomeDlg,
    newincome() { incomeDlg(); },
    async delincome() {
      const id = $('#d').dataset.id;
      const i = S.incomes.find((x) => x.id === id);
      if (!await ask('この収入を消しますか', [`${M[i.month]}　${i.from || i.cat}　${yen(i.amount)}`], '消す')) return;
      await run(() => commit('deleteIncome', { id }, '収入を消しました'));
    },
    async delplan() {
      const p = plan(U.plan);
      if (!await ask('この徴収を取り消しますか', [p.name, `${S.charges.filter((c) => c.plan === p.id).length}件の請求が消えます`], '取り消す')) return;
      sent = crypto.randomUUID();
      try { await commit('deletePlan', { id: p.id }, p.name + 'を取り消しました'); } catch (e) { banner(e.message, true); }
    },
    bulk() { U.bulk = !U.bulk; U.sel.clear(); draw(); },
    sel(v) { if (!U.sel.delete(v)) U.sel.add(v); draw(); },
    bon() { return A.setflag(true); },
    boff() { return A.setflag(false); },
    async setflag(on) {
      const flag = $('#bf').value;
      const ids = [...U.sel];
      if (!await ask(`${ids.length}名${on ? 'に「' + flag + '」をつけますか' : 'から「' + flag + '」を外しますか'}`, [...ids.map((i) => mem(i).name), '今月からの未入金の会費も合わせて変わります'], on ? 'つける' : '外す')) return;
      sent = crypto.randomUUID();
      banner('保存しています…');
      try {
        await commit('setFlag', { flag, ids, on }, ids.length + '名のフラグを変えました', () => U.sel.clear());
        banner('');
      } catch (e) { banner(e.message, true); }
    },
    newflag() {
      dlg(`<h2>フラグを新しく作る</h2>${F('名前', inp('fn', '', 'placeholder="例：遠征メンバー" maxlength="20"'))}`, () => {
        const name = $('#fn').value.trim();
        if (!name) stop('fn', '名前を入力してください');
        return commit('addFlag', { name }, `フラグ「${name}」を作りました`);
      }, '作る');
    },
  };

  /** 入力画面のボタンを止めて実行し、うまくいったら閉じる */
  async function run(fn) {
    const b = $('#dok');
    const text = b.textContent;
    b.disabled = true;
    b.textContent = '保存しています…';
    $('#de').hidden = true;
    try {
      if (await fn() !== false) $('#d').close();
    } catch (e) {
      $('#de').textContent = e.message;
      $('#de').hidden = false;
      $('#de').scrollIntoView({ block: 'nearest' });
    } finally { b.disabled = false; b.textContent = text; }
  }

  const root = [$('#v-book'), $('#d'), $('#toast')];
  root.forEach((n) => {
    n.addEventListener('click', (e) => {
      const b = e.target.closest('[data-a]');
      if (b) A[b.dataset.a](b.dataset.v, b);
      const t = e.target.closest('[data-tip]');
      if (t) $('#tip').textContent = t.dataset.tip;
    });
  });
  $('#v-book').addEventListener('pointerover', (e) => { const t = e.target.closest('[data-tip]'); if (t) $('#tip').textContent = t.dataset.tip; });
  $('#v-book').addEventListener('input', (e) => { if (e.target.id === 'q' && !e.isComposing) { U.q = e.target.value; draw(); } });
  $('#v-book').addEventListener('compositionend', (e) => { if (e.target.id === 'q') { U.q = e.target.value; draw(); } });
  $('#v-book').addEventListener('change', (e) => { if (e.target.id === 'bf') U.bf = e.target.value; });
  $('#d').addEventListener('submit', (e) => { e.preventDefault(); if (!$('#dok').disabled) run(onok); });
  $('#d').addEventListener('cancel', (e) => { if ($('#dok').disabled) e.preventDefault(); });
  $('#d').addEventListener('input', (e) => {
    const f = e.target.dataset.pf;
    if (f) {
      const on = ticked('pf');
      document.querySelectorAll('[data-pp]').forEach((x) => { const fl = mem(x.dataset.pp).flags; if (fl.includes(f)) x.checked = on.some((o) => fl.includes(o)); });
    }
    if (e.target.id === 'pd' || e.target.id === 'id') {
      const to = $(e.target.id === 'pd' ? '#pc' : '#ic');
      const keep = to.value;
      to.innerHTML = incomeCats(e.target.value).map((c) => `<option>${esc(c)}</option>`).join('');
      if (incomeCats(e.target.value).includes(keep)) to.value = keep;
    }
    planSum();
  });
  let width = 0;
  new ResizeObserver(() => { if (innerWidth !== width) { width = innerWidth; if (S) charts(); } }).observe(document.body);

  return {
    load,
    open(view) { reset(); Object.assign(U, { view, q: '', bulk: false }); U.sel.clear(); if (S) U.mi = CUR; draw(); if (!failed || !S) { failed = false; draw(); load(); } },
    busy: () => pending > 0,
    /** ログインが切れたとき、入力中の画面をいったん閉じる */
    park() { if ($('#d').open) { parked = true; $('#d').close(); } },
    resume() { if (parked) { parked = false; $('#d').showModal(); } },
  };
}
