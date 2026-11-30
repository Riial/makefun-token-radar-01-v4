// Token Radar v4 — the dashboard. Static page, no framework, no
// network: everything renders from window.RADAR in ../data.js.
// The Method tab's numbers are a literal printed from the build log;
// verify() refits the curve in this page and checks it against the
// build, so a stored constant can never pass for a fitted one.
const D = window.RADAR;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const usd0 = (n) => '$' + Math.round(n).toLocaleString('en-US');
const usd2 = (n) => '$' + n.toFixed(2);
const pct = (x) => (x >= 0 ? '+' : '−') + Math.abs(x).toFixed(1) + '%'; // change_7d is already in percent
const ageStr = (d) => (d === null ? 'unknown' : d >= 365 ? (d / 365).toFixed(1) + 'y' : d + 'd');
const fmt4 = (n) => n.toFixed(4);
const fmt4s = (n) => (n >= 0 ? '+' : '') + n.toFixed(4);

// --- the farm plan, same rule as the build: $10,000, 7%, $2.95, 3.4h.
const RULE = D.verdict_rule;
function planOf(row, deposit, share) {
  const drop = (deposit / row.tvl_usd) * row.implied_value_usd * share;
  const net = drop - RULE.fees;
  return { drop, net, perHour: net / RULE.hours, verdict: net > RULE.minNet && net / RULE.hours > RULE.minNetPerHour ? 'FARM' : net > 0 ? 'MARGINAL' : 'SKIP' };
}

// --- the refit: quadratic log-log OLS + shrunk category effects, the
// same sums in the same order as the build, so the doubles agree bit
// for bit. D.live is slug-sorted, exactly as the build fitted it.
function det3(m) {
  return (
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
    m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
    m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
  );
}
function olsQuad(pts) {
  let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, sy = 0, sxy = 0, sx2y = 0;
  for (const p of pts) {
    const x2 = p.x * p.x;
    s0 += 1; s1 += p.x; s2 += x2; s3 += x2 * p.x; s4 += x2 * x2;
    sy += p.y; sxy += p.x * p.y; sx2y += x2 * p.y;
  }
  const base = [[s0, s1, s2], [s1, s2, s3], [s2, s3, s4]];
  const rhs = [sy, sxy, sx2y];
  const d = det3(base);
  const out = [];
  for (let j = 0; j < 3; j++) {
    const m = base.map((row) => [...row]);
    for (let i = 0; i < 3; i++) m[i][j] = rhs[i];
    out.push(det3(m) / d);
  }
  return out;
}
function catEffects(pts, resid, shrink) {
  const sums = new Map();
  for (let i = 0; i < pts.length; i++) {
    const c = pts[i].category;
    const cur = sums.get(c) || [0, 0];
    cur[0] += resid[i]; cur[1] += 1;
    sums.set(c, cur);
  }
  const out = new Map();
  for (const [c, [t, n]] of sums) out.set(c, n >= 3 ? (t / n) * (n / (n + shrink)) : 0);
  return out;
}
const BUCKET_EDGES = [0, 90, 180, 365, 730, 1095, 1460, 1825, Infinity];
function bucketOf(age) {
  for (let b = 0; b < BUCKET_EDGES.length - 1; b++) if (age >= BUCKET_EDGES[b] && age < BUCKET_EDGES[b + 1]) return b;
  return BUCKET_EDGES.length - 2;
}
function oddsOf(age) {
  const r = D.model.bucket_rates[bucketOf(age)];
  return r + (D.model.asymptote - r) * (age / (age + 365));
}

// --- verify(): refit in the browser, then re-derive every fitted and
// implied value on the board and compare with what the build wrote.
function verify() {
  const pts = D.live.map((p) => ({ x: Math.log(p.tvl_usd), y: Math.log(p.mcap_usd), category: p.category }));
  const coef = olsQuad(pts);
  const resid = pts.map((p) => p.y - (coef[0] + coef[1] * p.x + coef[2] * p.x * p.x));
  const eff = catEffects(pts, resid, D.model.shrink);
  const coefOk = coef[0] === D.model.quad_a && coef[1] === D.model.quad_b && coef[2] === D.model.quad_c;
  let badFitted = 0, badImplied = 0;
  for (const r of D.rows) {
    const fitted = Math.exp(coef[0] + coef[1] * Math.log(r.tvl_usd) + coef[2] * Math.log(r.tvl_usd) ** 2 + (eff.get(r.category || 'Unknown') || 0));
    if (Math.round(fitted) !== r.fitted_value_usd) badFitted++;
    if (Math.round(fitted * oddsOf(r.age_days === null ? D.model.unknown_age_days : r.age_days)) !== r.implied_value_usd) badImplied++;
  }
  return { coef, coefOk, badFitted, badImplied, ok: coefOk && badFitted === 0 && badImplied === 0 };
}
const V = verify();
$('strip').innerHTML =
  `Snapshot ${esc(D.as_of)} · ${D.counts.protocols} protocols · sha256 ${esc(D.snapshot_sha256.slice(0, 12))}… · ` +
  `refit in your browser: a=${fmt4(V.coef[0])} b=${fmt4(V.coef[1])} c=${fmt4s(V.coef[2])} — ` +
  (V.ok
    ? `<strong>matches the build</strong> (${D.rows.length}/${D.rows.length} rows re-derived)`
    : `<span class="bad">MISMATCH — coefficients ${V.coefOk ? 'match' : 'differ'}, ${V.badFitted} fitted and ${V.badImplied} implied values differ</span>`);
$('boardCount').textContent = D.rows.length;

// --- the board.
const pins = new Set();
function boardRows() {
  const q = $('q').value.trim().toLowerCase();
  const scope = $('scope').value;
  const verdict = $('verdict').value;
  const sort = $('sort').value;
  let rows = D.rows.filter((r) => {
    if (scope !== 'all' && r.scope !== scope) return false;
    if (verdict !== 'all' && r.verdict !== verdict) return false;
    if (q && !(r.name.toLowerCase().includes(q) || r.slug.includes(q))) return false;
    return true;
  });
  const key = {
    implied: (r) => -r.implied_value_usd,
    tvl: (r) => -r.tvl_usd,
    odds: (r) => -r.odds,
    net: (r) => -planOf(r, RULE.deposit, RULE.dropShare).net,
  }[sort];
  rows = [...rows].sort((a, b) => key(a) - key(b) || a.rank - b.rank);
  return rows;
}
function renderBoard() {
  const rows = boardRows();
  $('rowCount').textContent = `${rows.length} of ${D.rows.length} rows`;
  $('rows').innerHTML = rows.map((r) => {
    const p = planOf(r, RULE.deposit, RULE.dropShare);
    return `<tr data-slug="${esc(r.slug)}">
      <td>${r.rank}</td>
      <td><span class="name">${esc(r.name)}</span><br><span class="slug">${esc(r.slug)}</span> <span class="badge ${r.scope}">${r.scope === 'watchlist' ? 'WATCHLIST' : r.scope === 'rankable' ? 'RANKABLE' : 'EXTENDED'}</span></td>
      <td>${esc(r.category || '—')}</td>
      <td>${esc(r.chains.slice(0, 2).join(', '))}${r.chains.length > 2 ? ' +' + (r.chains.length - 2) : ''}</td>
      <td class="num">${usd0(r.tvl_usd)}</td>
      <td class="num">${r.change_7d === null ? '—' : pct(r.change_7d)}</td>
      <td class="num">${ageStr(r.age_days)}</td>
      <td class="num">${usd0(r.fitted_value_usd)}</td>
      <td class="num">${r.odds.toFixed(3)}</td>
      <td class="num"><b>${usd0(r.implied_value_usd)}</b></td>
      <td><span class="verdict ${r.verdict}">${r.verdict}</span><br><span class="slug">net ${usd2(p.net)}</span></td>
      <td><button class="pin${pins.has(r.slug) ? ' on' : ''}" data-pin="${esc(r.slug)}" aria-label="Pin ${esc(r.name)}">${pins.has(r.slug) ? 'Pinned' : 'Pin'}</button></td>
    </tr>`;
  }).join('');
}
function renderSandbox() {
  const dep = +$('sbDeposit').value;
  const share = +$('sbShare').value;
  const c = { FARM: 0, MARGINAL: 0, SKIP: 0 };
  for (const r of D.rows) c[planOf(r, dep, share).verdict]++;
  $('sbCounts').textContent = `${usd0(dep)} / ${Math.round(share * 100)}%: FARM ${c.FARM} · MARGINAL ${c.MARGINAL} · SKIP ${c.SKIP}`;
}

// --- the live-token table.
function renderLive() {
  const rows = [...D.live].sort((a, b) => (b.mcap_usd || 0) - (a.mcap_usd || 0));
  $('liveRows').innerHTML = rows.map((p) => `<tr>
    <td><span class="name">${esc(p.name)}</span><br><span class="slug">${esc(p.slug)}</span></td>
    <td>${esc(p.category || '—')}</td>
    <td class="num">${usd0(p.tvl_usd)}</td>
    <td class="num">${usd0(p.mcap_usd || 0)}</td>
    <td class="num">${((p.mcap_usd || 0) / p.tvl_usd).toFixed(3)}×</td>
    <td class="num">${p.change_7d === null ? '—' : pct(p.change_7d)}</td>
  </tr>`).join('');
}

// --- the evidence: every number the Method tab prints, taken from the
// build log (out/build-log.json). If a number here disagrees with the
// build log, the tab is wrong — check it there, not in the code.
const EVIDENCE = {
  quad: { a: 10.054909013074155, b: 0.18926139512198134, c: 0.00884283527326324 },
  pooled: { a: 6.9645665124344465, b: 0.5222655485140467 },
  loo: { pooled: 3.3987, quad: 3.376, quadCat16: 3.5659, quadCat64: 3.358, quadCat128: 3.3872, quadGrowth: 3.3035 },
  wf: [
    { split: '2025-01-01', train: 64, test: 31, pooled: 3.0779, quad: 2.6144, quadCat64: 2.7997, quadCat64Growth: 2.9015 },
    { split: '2024-07-01', train: 52, test: 43, pooled: 3.1619, quad: 3.3431, quadCat64: 3.7061, quadCat64Growth: 3.8785 },
    { split: '2024-01-01', train: 44, test: 51, pooled: 2.9128, quad: 2.5859, quadCat64: 2.5859, quadCat64Growth: 2.3362 },
  ],
  buckets: [
    { days: '0–90', rate: 0.3019, n: 53 }, { days: '90–180', rate: 0.2059, n: 34 },
    { days: '180–365', rate: 0.3973, n: 73 }, { days: '1–2y', rate: 0.3825, n: 183 },
    { days: '2–3y', rate: 0.5468, n: 139 }, { days: '3–4y', rate: 0.7865, n: 89 },
    { days: '4–5y', rate: 0.803, n: 66 }, { days: '5y+', rate: 0.75, n: 8 },
  ],
  asymptote: 0.7914, asymptoteN: 163,
  brier: { base: 0.25, ageOnly: 0.2187, ageGrowth: 0.2218 },
  calibration: [
    ['Basis Trading', 7, 0.6544, 0.2926], ['Bridge', 6, 0.5567, 0.3863],
    ['Canonical Bridge', 8, 0.7464, 0.1992], ['CDP', 3, 0.1687, 0.2041],
    ['CEX', 9, 0.0748, 0.0661], ['Cross Chain Bridge', 4, 1.2205, 0.5017],
    ['Dexs', 11, 0.3424, 0.3407], ['Indexes', 3, 0.1477, 0.2301],
    ['Lending', 15, 0.1324, 0.3091], ['Liquid Staking', 9, 0.0406, 0.2529],
    ['Privacy', 3, 0.9691, 0.1555], ['RWA', 9, 0.2748, 0.2262],
    ['Yield', 9, 0.1914, 0.4094], ['Yield Aggregator', 4, 0.151, 0.4005],
  ],
  resid: { p10: -2.744, p25: -1.175, p75: 1.487, p90: 2.283, mult2575: [0.309, 4.422], mult1090: [0.064, 9.808], hit2575: 0.5, hit1090: 0.797 },
  coverage: [
    [0, 2, 0.5, 1], [1, 1, 1, 1], [2, 7, 0.29, 0.57], [3, 55, 0.44, 0.76],
    [4, 21, 0.57, 0.71], [5, 22, 0.55, 0.86], [6, 18, 0.61, 0.94], [7, 2, 0.5, 1],
  ],
  bootstrap: [
    ['steakhouse-financial', 1, 1, 3], ['sentora-curator', 2, 2, 5], ['veda', 3, 1, 5],
    ['gauntlet', 4, 1, 4], ['usdd', 5, 4, 6], ['upshift', 6, 6, 8],
    ['polymarket-international', 7, 3, 7], ['symbiotic', 8, 8, 10], ['onre', 9, 8, 13],
    ['plume-vaults', 10, 9, 15], ['bitfi-basis', 11, 6, 18], ['opentrade', 12, 11, 16],
    ['cian-yield-layer', 13, 9, 21], ['hive-protocol', 14, 9, 16],
    ['defi-saver-asset-management', 15, 12, 19], ['rockawayx', 16, 10, 23],
    ['hyperithm', 17, 11, 18], ['k3-capital', 18, 15, 20],
    ['mellow-core', 19, 18, 27], ['lightning-network', 20, 19, 28],
  ],
  sensitivity: {
    asym075: [
      ['steakhouse-financial', 55933101], ['sentora-curator', 53556459], ['veda', 41423365],
      ['gauntlet', 40743996], ['usdd', 31448195], ['upshift', 22364671],
      ['polymarket-international', 21114598], ['symbiotic', 17182094], ['onre', 16789589],
      ['plume-vaults', 15828644],
    ],
    movedMoreThan5: 0, top10Unchanged: true,
  },
  sandbox: [
    [1000, 0.05, 0, 181, 17], [1000, 0.07, 0, 191, 7], [1000, 0.1, 0, 193, 5],
    [5000, 0.05, 7, 191, 0], [5000, 0.07, 44, 154, 0], [5000, 0.1, 89, 109, 0],
    [10000, 0.05, 89, 109, 0], [10000, 0.07, 121, 77, 0], [10000, 0.1, 152, 46, 0],
    [25000, 0.05, 161, 37, 0], [25000, 0.07, 185, 13, 0], [25000, 0.1, 191, 7, 0],
  ],
  verdicts: { farm: 121, marginal: 77, skip: 0, rankableFarm: 121, rankableMarginal: 77, rankableSkip: 0 },
};

function renderMethod() {
  const m = D.model;
  const catRows = Object.entries(m.category_effects)
    .filter(([, e]) => e !== 0)
    .sort((a, b) => b[1] - a[1])
    .map(([c, e]) => `<tr><td>${esc(c)}</td><td>${e >= 0 ? '+' : ''}${e.toFixed(3)}</td></tr>`).join('');
  $('methodBody').innerHTML = `<div class="method">
  <h2>The model</h2>
  <p>Implied value = fitted value × lifetime odds. The fitted value comes from the snapshot's own live tokens: a quadratic curve of log market cap on log TVL, plus a per-category effect. The odds come from the snapshot's own ages: how often protocols of each age have a token, interpolated toward the rate of protocols aged three years or more.</p>
  <p class="formula">fitted = exp(${fmt4(EVIDENCE.quad.a)} + ${fmt4(EVIDENCE.quad.b)}·ln(TVL) + ${fmt4s(EVIDENCE.quad.c)}·(ln TVL)²) × exp(category effect)<br>
  odds = bucket rate + (0.7914 − bucket rate) × age / (age + 365)<br>
  implied = fitted × odds</p>
  <p>Refitted in this browser just now: a=${fmt4(V.coef[0])} b=${fmt4(V.coef[1])} c=${fmt4s(V.coef[2])} — ${V.ok ? 'the same numbers as the build' : 'DIFFERENT from the build — see the strip at the top'}. Category effects are shrunk n/(n+64) and only kept for categories with at least 3 live tokens. Unknown age counts as 365 days. "Has a token" means DefiLlama records a symbol for the protocol (416 of 758).</p>
  <h2>Category effects (log points, shrunk)</h2>
  <table><thead><tr><th>Category</th><th>Effect</th></tr></thead><tbody>${catRows}</tbody></table>
  <h2>Lifetime odds by age</h2>
  <table><thead><tr><th>Age</th><th>Rate</th><th>n</th></tr></thead><tbody>
  ${EVIDENCE.buckets.map((b) => `<tr><td>${b.days}</td><td>${b.rate.toFixed(4)}</td><td>${b.n}</td></tr>`).join('')}
  <tr><td>≥3y asymptote</td><td>${EVIDENCE.asymptote.toFixed(4)}</td><td>${EVIDENCE.asymptoteN}</td></tr></tbody></table>
  <h2>The verdict rule (stated policy, not fitted)</h2>
  <p>Deposit $10,000, drop share 7%, fees $2.95, 3.4 hands-on hours. FARM when the net is above $92 (a 10-year Treasury bill) and above $25 an hour; MARGINAL when the net is above $0; SKIP when it is not. On the $10,000 / 7% plan this board of ${D.rows.length} rankable rows reads FARM ${EVIDENCE.verdicts.farm} · MARGINAL ${EVIDENCE.verdicts.marginal} · SKIP ${EVIDENCE.verdicts.skip}.</p>
  <h2>Tested, not used — 7-day growth</h2>
  <p>Growth was tested twice and stays out, but not for the reason you might expect. As a value term, a 7-day change clamped to −60/+120% gives a small leave-one-out gain — median miss ×${EVIDENCE.loo.quadGrowth} with growth against ×${EVIDENCE.loo.quadCat64} without it — but the gain does not hold out of time: on the walk-forward splits growth is worse before 2025 (×2.90 against ×2.80) and before July 2024 (×3.88 against ×3.71), better only before January 2024 (×2.34 against ×2.59). A term that helps in-sample and in one of three futures is not a term to trust. As an odds term, splitting each age band by the sign of 7-day growth makes the held-out Brier score worse: ${EVIDENCE.brier.ageGrowth} with growth against ${EVIDENCE.brier.ageOnly} without it (constant base-rate forecast: ${EVIDENCE.brier.base}). So 7-day change stays a board column only, never a model input. (Note: change_7d is already in percent in the snapshot — a value of −6.45 means −6.45%, not −645%.)</p>
  <h2>How well the curve fits (held out, not in-sample)</h2>
  <table><thead><tr><th>Shape</th><th>Leave-one-out median miss</th></tr></thead><tbody>
  <tr><td>Straight line</td><td>×${EVIDENCE.loo.pooled}</td></tr>
  <tr><td>Quadratic</td><td>×${EVIDENCE.loo.quad}</td></tr>
  <tr><td>Quadratic + category, shrink 16</td><td>×${EVIDENCE.loo.quadCat16}</td></tr>
  <tr><td>Quadratic + category, shrink 64 (this board)</td><td>×${EVIDENCE.loo.quadCat64}</td></tr>
  <tr><td>Quadratic + category, shrink 128</td><td>×${EVIDENCE.loo.quadCat128}</td></tr>
  <tr><td>Quadratic + category + 7d growth</td><td>×${EVIDENCE.loo.quadGrowth}</td></tr></tbody></table>
  <table><thead><tr><th>Walk-forward split</th><th>Train / test</th><th>Straight line</th><th>Quadratic</th><th>Quadratic + category</th><th>Quadratic + category + growth</th></tr></thead><tbody>
  ${EVIDENCE.wf.map((w) => `<tr><td>before ${w.split}</td><td>${w.train} / ${w.test}</td><td>×${w.pooled}</td><td>×${w.quad}</td><td>×${w.quadCat64}</td><td>×${w.quadCat64Growth}</td></tr>`).join('')}</tbody></table>
  <p>Leave-one-out log-residuals: P10 ${EVIDENCE.resid.p10}, P25 ${EVIDENCE.resid.p25}, P75 ${EVIDENCE.resid.p75}, P90 ${EVIDENCE.resid.p90}. As multipliers on the fitted value: half of live tokens land between ${EVIDENCE.resid.mult2575[0]}× and ${EVIDENCE.resid.mult2575[1]}× (${(EVIDENCE.resid.hit2575 * 100).toFixed(0)}% do), four fifths between ${EVIDENCE.resid.mult1090[0]}× and ${EVIDENCE.resid.mult1090[1]}× (${(EVIDENCE.resid.hit1090 * 100).toFixed(0)}% do). The interval is wide because token values are wide — the board ranks by the middle of it, not by its edges.</p>
  <h2>Calibration by category (median multiples)</h2>
  <table><thead><tr><th>Category</th><th>n</th><th>Actual mcap/TVL</th><th>Fitted mcap/TVL</th></tr></thead><tbody>
  ${EVIDENCE.calibration.map((c) => `<tr><td>${esc(c[0])}</td><td>${c[1]}</td><td>${c[2].toFixed(4)}</td><td>${c[3].toFixed(4)}</td></tr>`).join('')}</tbody></table>
  <p>The curve overestimates Liquid Staking (0.253 fitted against 0.041 actual) and underestimates Privacy (0.156 against 0.969, n=3) — those categories' effects are shrunk toward zero exactly because their live samples are small.</p>
  <h2>Interval coverage by age bucket</h2>
  <table><thead><tr><th>Bucket</th><th>n</th><th>In P25–P75</th><th>In P10–P90</th></tr></thead><tbody>
  ${EVIDENCE.coverage.map((c) => `<tr><td>${c[0]}</td><td>${c[1]}</td><td>${c[2].toFixed(2)}</td><td>${c[3].toFixed(2)}</td></tr>`).join('')}</tbody></table>
  <h2>Rank stability (100 bootstrap resamples of the 128 live tokens)</h2>
  <table><thead><tr><th>Protocol</th><th>Rank</th><th>Range</th></tr></thead><tbody>
  ${EVIDENCE.bootstrap.map((b) => `<tr><td>${esc(b[0])}</td><td>${b[1]}</td><td>${b[2]}–${b[3]}</td></tr>`).join('')}</tbody></table>
  <p>The top of the board holds up under resampling: the top 10 stay within a few places of their rank across the 100 resamples (Steakhouse #1 stays 1–3, Sentora #2 stays 2–5, Gauntlet #4 stays 1–4). The spread widens lower down — #19 moves 18–27, #20 moves 19–28. Read the top ranks as a stable ordering by the model, the lower ones as approximate.</p>
  <h2>Sensitivity: asymptote 0.75 instead of 0.7914</h2>
  <p>Top 10 with the asymptote at 0.75: ${EVIDENCE.sensitivity.asym075.map(([s, v]) => `${esc(s)} ${usd0(v)}`).join(' · ')}. The top 10 is unchanged (${EVIDENCE.sensitivity.top10Unchanged}); ${EVIDENCE.sensitivity.movedMoreThan5} rows move more than 5 ranks.</p>
  <h2>Plan-size sandbox (FARM / MARGINAL / SKIP)</h2>
  <table><thead><tr><th>Deposit</th><th>Share</th><th>FARM</th><th>MARGINAL</th><th>SKIP</th></tr></thead><tbody>
  ${EVIDENCE.sandbox.map((s) => `<tr><td>${usd0(s[0])}</td><td>${Math.round(s[1] * 100)}%</td><td>${s[2]}</td><td>${s[3]}</td><td>${s[4]}</td></tr>`).join('')}</tbody></table>
  <h2>What the board covers</h2>
  <p>${D.rows.length} rows: the ${D.counts.watchlist_on_board} watchlist protocols and ${D.counts.rankable - D.counts.watchlist_on_board} further rankable protocols. A row is rankable when it is pre-token, its category is not CEX, Bridge, Canonical Bridge, Liquid Staking, Liquid Restaking or Restaked BTC, its name carries no whole word wrapped, staked or staking, does not end in a version marker, and does not start with an exchange name (Binance, Coinbase, Bybit, Kraken, Bitget, OKX, Bitfinex, Gemini). The board ranks only protocols that could launch a token of their own. The other ${D.counts.pretoken - D.counts.rankable} pre-token protocols — exchanges, bridges, staking receipts, versioned pools and wrapped products — are left out on purpose: ranking them would put them on top of the board, and they will never launch a token.</p>
  <h2>Provenance</h2>
  <p>Snapshot ${esc(D.as_of)}, ${esc(D.source)}, floor $50,000,000, sha256 <code>${esc(D.snapshot_sha256)}</code>. ${D.counts.protocols} protocols in the snapshot: ${D.counts.live} live, ${D.counts.pretoken} pre-token, ${D.counts.board} ranked. No protocol name is special-cased anywhere in the model.</p>
  </div>`;
}

// --- compare: the first two pinned rows, side by side, with a footer
// line that names each protocol and its plan, and one winner line.
function renderCompare() {
  const box = $('compare');
  if (pins.size < 2) { box.hidden = true; box.innerHTML = ''; return; }
  const [a, b] = [...pins].slice(0, 2).map((s) => D.rows.find((r) => r.slug === s));
  const pa = planOf(a, RULE.deposit, RULE.dropShare);
  const pb = planOf(b, RULE.deposit, RULE.dropShare);
  const win = pa.net >= pb.net ? a : b;
  const lose = pa.net >= pb.net ? b : a;
  const winNet = Math.max(pa.net, pb.net);
  const loseNet = Math.min(pa.net, pb.net);
  const line = (r, p) => `${esc(r.name)} — ${usd0(RULE.deposit)} / ${Math.round(RULE.dropShare * 100)}%: drop ${usd2(p.drop)} − fees ${usd2(RULE.fees)} = net ${usd2(p.net)}, ${usd2(p.perHour)}/h over ${RULE.hours}h`;
  box.hidden = false;
  box.innerHTML = `<h2>Compare</h2><div class="compare-grid">
    <div class="compare-card${win === a ? ' winner' : ''}"><h3>#${a.rank} ${esc(a.name)}</h3>
      <p>Implied <b>${usd0(a.implied_value_usd)}</b> · fitted ${usd0(a.fitted_value_usd)} · odds ${a.odds.toFixed(3)}</p>
      <p>Verdict <b>${a.verdict}</b> · ${esc(a.category || '—')} · ${esc(a.chains.slice(0, 2).join(', '))}</p>
      <p>${line(a, pa)}</p></div>
    <div class="compare-card${win === b ? ' winner' : ''}"><h3>#${b.rank} ${esc(b.name)}</h3>
      <p>Implied <b>${usd0(b.implied_value_usd)}</b> · fitted ${usd0(b.fitted_value_usd)} · odds ${b.odds.toFixed(3)}</p>
      <p>Verdict <b>${b.verdict}</b> · ${esc(b.category || '—')} · ${esc(b.chains.slice(0, 2).join(', '))}</p>
      <p>${line(b, pb)}</p></div>
  </div>
  <p class="compare-winner">Winner: ${esc(win.name)} — net ${usd2(winNet)} vs ${esc(lose.name)} net ${usd2(loseNet)} on the ${usd0(RULE.deposit)} / ${Math.round(RULE.dropShare * 100)}% plan.</p>`;
}

// --- detail dialog: one protocol's farm plan and model breakdown.
function openDetail(slug) {
  const r = D.rows.find((x) => x.slug === slug);
  if (!r) return;
  const p = planOf(r, RULE.deposit, RULE.dropShare);
  const eff = D.model.category_effects[r.category || 'Unknown'] || 0;
  $('detail').innerHTML = `<div class="detail-inner">
    <button class="close" id="detailClose">Close</button>
    <h2>#${r.rank} ${esc(r.name)}</h2>
    <p class="sub">${esc(r.slug)} · <span class="badge ${r.scope}">${r.scope.toUpperCase()}</span> · ${esc(r.category || '—')} · ${esc(r.chains.join(', ') || 'no chain listed')} · age ${ageStr(r.age_days)}</p>
    <dl>
      <dt>TVL</dt><dd>${usd0(r.tvl_usd)}</dd>
      <dt>7-day change</dt><dd>${r.change_7d === null ? 'not recorded' : pct(r.change_7d) + ' (a board column, not a model input)'}</dd>
      <dt>Fitted value</dt><dd>${usd0(r.fitted_value_usd)} (curve ${fmt4(D.model.quad_a)} + ${fmt4(D.model.quad_b)}·ln(TVL) + ${fmt4s(D.model.quad_c)}·(ln TVL)², category effect ${eff >= 0 ? '+' : ''}${eff.toFixed(3)})</dd>
      <dt>Lifetime odds</dt><dd>${r.odds.toFixed(4)} (age bucket ${r.age_days === null ? 'unknown → 365d' : bucketOf(r.age_days)})</dd>
      <dt>Implied value</dt><dd><b>${usd0(r.implied_value_usd)}</b></dd>
      <dt>Farm verdict</dt><dd><span class="verdict ${r.verdict}">${r.verdict}</span> — drop ${usd2(p.drop)}, net ${usd2(p.net)}, ${usd2(p.perHour)}/h on the ${usd0(RULE.deposit)} / ${Math.round(RULE.dropShare * 100)}% plan</dd>
    </dl>
    <h3>Farm plan — ${usd0(RULE.deposit)} at ${Math.round(RULE.dropShare * 100)}%</h3>
    <ol>${r.farm_steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
  </div>`;
  $('detail').showModal();
  $('detailClose').addEventListener('click', () => $('detail').close());
}

// --- command palette: Ctrl+K, type, Enter opens the detail view.
const palette = $('palette');
let palSel = 0;
function paletteResults() {
  const q = $('paletteInput').value.trim().toLowerCase();
  const list = q ? D.rows.filter((r) => r.name.toLowerCase().includes(q) || r.slug.includes(q)).slice(0, 8) : D.rows.slice(0, 8);
  palSel = Math.min(palSel, Math.max(0, list.length - 1));
  $('paletteList').innerHTML = list.map((r, i) => `<li class="${i === palSel ? 'sel' : ''}" data-slug="${esc(r.slug)}">#${r.rank} ${esc(r.name)} — ${usd0(r.implied_value_usd)}</li>`).join('');
  return list;
}
function openPalette() { palette.hidden = false; $('paletteInput').value = ''; palSel = 0; paletteResults(); $('paletteInput').focus(); }
function closePalette() { palette.hidden = true; }

// --- wiring.
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach((x) => x.classList.remove('active'));
  document.querySelectorAll('.tabpage').forEach((x) => x.classList.remove('active'));
  t.classList.add('active');
  $('tab-' + t.dataset.tab).classList.add('active');
}));
for (const id of ['q', 'scope', 'verdict', 'sort']) $(id).addEventListener('input', renderBoard);
for (const id of ['sbDeposit', 'sbShare']) $(id).addEventListener('input', renderSandbox);
$('rows').addEventListener('click', (e) => {
  const pinBtn = e.target.closest('[data-pin]');
  if (pinBtn) {
    const s = pinBtn.dataset.pin;
    if (pins.has(s)) pins.delete(s);
    else if (pins.size < 5) pins.add(s);
    renderBoard(); renderCompare();
    return;
  }
  const tr = e.target.closest('tr[data-slug]');
  if (tr) openDetail(tr.dataset.slug);
});
$('paletteInput').addEventListener('input', () => { palSel = 0; paletteResults(); });
$('paletteInput').addEventListener('keydown', (e) => {
  const list = paletteResults();
  if (e.key === 'Escape') closePalette();
  else if (e.key === 'ArrowDown') { e.preventDefault(); palSel = Math.min(palSel + 1, list.length - 1); paletteResults(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); palSel = Math.max(palSel - 1, 0); paletteResults(); }
  else if (e.key === 'Enter' && list[palSel]) { closePalette(); openDetail(list[palSel].slug); }
});
$('paletteList').addEventListener('click', (e) => {
  const li = e.target.closest('li[data-slug]');
  if (li) { closePalette(); openDetail(li.dataset.slug); }
});
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); palette.hidden ? openPalette() : closePalette(); }
  if (e.key === 'Escape' && !palette.hidden) closePalette();
});

// --- init, including the ?shot= view used for screenshots.
renderBoard();
renderSandbox();
renderLive();
renderMethod();
const shot = new URLSearchParams(location.search).get('shot');
if (shot === 'live') document.querySelector('[data-tab="live"]').click();
if (shot === 'method') document.querySelector('[data-tab="method"]').click();
if (shot === 'detail') openDetail('steakhouse-financial');
if (shot === 'compare') {
  pins.add('steakhouse-financial');
  pins.add('sentora-curator');
  renderBoard(); renderCompare();
}
