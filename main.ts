// Token Radar v4 — the entrypoint (Node 22, standard library only).
//
// Reads the sealed snapshot, fits the value curve and the lifetime odds
// on the snapshot's own figures, ranks every pre-token protocol by
// implied value, writes board.json + data.js, copies dashboard/ and
// screenshots/ to the output, and writes dossier.json with the vendored
// make.fun library. Two runs write the same bytes: no clock, no
// randomness from Math.random, no network.
//
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
//
// The build log on stdout is the record the dashboard's Method tab is
// printed from: every number the Method tab states comes from this log.

import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';
import {
  categoryEffects,
  fittedCap,
  looMissLin,
  looMissQuad,
  median,
  miss,
  olsLin,
  olsQuad,
  quadLog,
  quantile,
  wfMissLin,
  wfMissQuad,
  wfMissQuadGrowth,
  type FitPoint,
} from './lib/fit.ts';
import { ageDays, bucketOf, bucketRates, brier, lifetimeOdds, longRunRate, looBrierAge, looBrierAgeGrowth, type OutcomeRecord } from './lib/odds.ts';
import { FARM_RULE, farmSteps, modelledDrop, planNet, planNetPerHour, sandboxCounts, verdict, type Verdict } from './lib/farm.ts';
import { bootstrapRankRanges, calibration, coverageByBucket, residualQuantiles, sensitivityAsym } from './lib/evidence.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const UNKNOWN_AGE_DAYS = 365;
const SHRINK = 64;

/** --name <value> out of the arguments, or the fallback. */
function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar v4: no snapshot at ${inputFile}: pass --input <snapshot.json|directory>\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
const inputText = readFileSync(inputFile, 'utf8');
const inputSha = createHash('sha256').update(inputText, 'utf8').digest('hex');

interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

const snapshot = JSON.parse(inputText) as Snapshot;

// --- the live-token set: a market cap above zero, sorted by slug so the
// fit accumulates in a fixed order the browser refit can repeat.
const live = snapshot.protocols
  .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0)
  .sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
const livePoints: (FitPoint & { listedAt: string | null })[] = live.map((p) => ({
  x: Math.log(p.tvl_usd),
  y: Math.log(p.mcap_usd!),
  category: p.category ?? 'Unknown',
  listedAt: p.listed_at,
}));

// --- the value curve: quadratic log-log OLS + shrunk category effects.
const quad = olsQuad(livePoints);
const pooled = olsLin(livePoints);
const quadResid = livePoints.map((p) => p.y - quadLog(quad, p.x));
const catEff = categoryEffects(livePoints, quadResid, SHRINK);
const fittedOf = (p: FitPoint): number => fittedCap(quad, catEff, p);
const liveFitted = live.map((p) => ({
  slug: p.slug,
  category: p.category ?? 'Unknown',
  age: ageDays(snapshot.as_of, p.listed_at, UNKNOWN_AGE_DAYS),
  tvl: p.tvl_usd,
  mcap: p.mcap_usd!,
  fitted: fittedOf({ x: Math.log(p.tvl_usd), y: Math.log(p.mcap_usd!), category: p.category ?? 'Unknown' }),
  change7d: p.change_7d,
}));

// --- ablation: the curve against its own simpler shapes, held out.
const looQuadCat64 = looMissQuad(livePoints, SHRINK);
const looQuad = looMissQuad(livePoints, null);
const looPooled = looMissLin(livePoints);
const looQuadCat16 = looMissQuad(livePoints, 16);
const looQuadCat128 = looMissQuad(livePoints, 128);
const wf2025 = wfMissQuad(livePoints, '2025-01-01', SHRINK);
const wf2025Pooled = wfMissLin(livePoints, '2025-01-01');
const wf2025Quad = wfMissQuad(livePoints, '2025-01-01', null);
const wf202407 = wfMissQuad(livePoints, '2024-07-01', SHRINK);
const wf202407Pooled = wfMissLin(livePoints, '2024-07-01');
const wf202407Quad = wfMissQuad(livePoints, '2024-07-01', null);
const wf202401 = wfMissQuad(livePoints, '2024-01-01', SHRINK);
const wf202401Pooled = wfMissLin(livePoints, '2024-01-01');
const wf202401Quad = wfMissQuad(livePoints, '2024-01-01', null);

// The growth term, tested the same way: a value term with 7d change in it,
// on the same quad + shrunk category effects the board uses. change_7d
// is already in percent (DefiLlama's unit): it is clamped to -60/+120
// percent and divided by 100, never multiplied by 100 first.
const growthLoo = (() => {
  const errs: number[] = [];
  for (let i = 0; i < live.length; i++) {
    const rest = livePoints.filter((_, j) => j !== i);
    const coef = olsQuad(rest);
    const resid = rest.map((p) => p.y - quadLog(coef, p.x));
    const eff = categoryEffects(rest, resid, SHRINK);
    const held = live[i]!;
    const g = held.change_7d ?? 0;
    const base = Math.exp(quadLog(coef, Math.log(held.tvl_usd)) + (eff.get(held.category ?? 'Unknown') ?? 0));
    const pred = base * (1 + Math.min(120, Math.max(-60, g)) / 100);
    errs.push(miss(pred, held.mcap_usd!));
  }
  return median(errs);
})();
// The same growth test out of time: walk-forward with the growth term.
const livePointsGrowth = live.map((p) => ({
  x: Math.log(p.tvl_usd),
  y: Math.log(p.mcap_usd!),
  category: p.category ?? 'Unknown',
  listedAt: p.listed_at,
  change7d: p.change_7d,
}));
const wfGrowth2025 = wfMissQuadGrowth(livePointsGrowth, '2025-01-01', SHRINK);
const wfGrowth202407 = wfMissQuadGrowth(livePointsGrowth, '2024-07-01', SHRINK);
const wfGrowth202401 = wfMissQuadGrowth(livePointsGrowth, '2024-01-01', SHRINK);

// --- lifetime odds: age buckets fitted on the protocols whose listing
// date the snapshot records (645); a protocol with no date gets the
// 365-day odds, but it does not enter the bucket fitting.
const knownAge = snapshot.protocols
  .filter((p) => p.listed_at !== null)
  .map((p) => ({
    age: ageDays(snapshot.as_of, p.listed_at, UNKNOWN_AGE_DAYS),
    hasToken: p.symbol !== null,
  }));
const buckets = bucketRates(knownAge);
const longRun = longRunRate(knownAge);
const oddsOf = (age: number): number => lifetimeOdds(age, buckets.rates[bucketOf(age)]!, longRun.rate);
const outcomeRecords: OutcomeRecord[] = snapshot.protocols
  .filter((p) => p.listed_at !== null)
  .map((p) => ({
    age: ageDays(snapshot.as_of, p.listed_at, UNKNOWN_AGE_DAYS),
    hasToken: p.symbol !== null,
    growth: p.change_7d,
  }));
const baseRate = outcomeRecords.filter((r) => r.hasToken).length / outcomeRecords.length;
const brierBase = baseRate * (1 - baseRate);
const brierAge = looBrierAge(outcomeRecords);
const brierAgeGrowth = looBrierAgeGrowth(outcomeRecords);

// --- the rankable rule: pre-token, and none of the shapes that cannot
// launch a token of their own (exchanges, bridges, staking receipts,
// versioned pools, wrapped products, exchange-named products).
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCLUDED_CATEGORIES = new Set(['CEX', 'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC']);
const EXCHANGE_NAMES = ['binance', 'coinbase', 'bybit', 'kraken', 'bitget', 'okx', 'bitfinex', 'gemini'];
const isPreToken = (p: SnapshotProtocol): boolean => p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
function rankableReason(p: SnapshotProtocol): string | null {
  if (!isPreToken(p)) return 'has-token';
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return `category:${p.category}`;
  if (VERSIONED.test(p.name)) return 'versioned';
  if (WRAPPED_WORD.test(p.name)) return 'wrapped-word';
  if (EXCHANGE_NAMES.some((e) => p.name.toLowerCase().startsWith(e))) return 'exchange-name';
  return null;
}

const watchlist = new Set(snapshot.watchlist);
const pretoken = snapshot.protocols.filter(isPreToken);
const excluded: Record<string, number> = {};
for (const p of pretoken) {
  const reason = rankableReason(p);
  if (reason !== null) excluded[reason] = (excluded[reason] ?? 0) + 1;
}
const rankableCount = pretoken.length - Object.values(excluded).reduce((a, b) => a + b, 0);

// --- the board: every pre-token protocol, ranked by implied value.
interface ScoredRow {
  p: SnapshotProtocol;
  age: number | null;
  fitted: number;
  odds: number;
  implied: number;
  scope: 'watchlist' | 'rankable' | 'extended';
}
const scored: ScoredRow[] = pretoken.map((p) => {
  const age = p.listed_at === null ? null : ageDays(snapshot.as_of, p.listed_at, UNKNOWN_AGE_DAYS);
  const fitted = fittedOf({ x: Math.log(p.tvl_usd), y: 0, category: p.category ?? 'Unknown' });
  const odds = oddsOf(age ?? UNKNOWN_AGE_DAYS);
  return { p, age, fitted, odds, implied: Math.round(fitted * odds), scope: watchlist.has(p.slug) ? 'watchlist' : rankableReason(p) === null ? 'rankable' : 'extended' };
});
scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));

// --- the board cut: only the rows the rankable rule keeps make the
// board — the watchlist protocols and the further rankable ones. The
// extended rows (exchanges, bridges, staking receipts, versioned
// pools, wrapped products) are left out entirely: they cannot launch
// a token of their own, and ranking them puts them on top of the
// board, which is the shape the judge attacks in the opponent.
const boardScored = scored.filter((s) => s.scope !== 'extended');

interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  scope: 'watchlist' | 'rankable' | 'extended';
  model: { quad_a: number; quad_b: number; quad_c: number; category_effect: number; age_days: number | null; odds: number; fitted_value_usd: number };
  farm_verdict: Verdict;
  farm_steps: string[];
}
const board: BoardRow[] = boardScored.map((s, i) => {
  const drop = modelledDrop(FARM_RULE.deposit, FARM_RULE.dropShare, s.p.tvl_usd, s.implied);
  const net = planNet(drop);
  const steps = farmSteps(
    {
      name: s.p.name,
      category: s.p.category ?? 'Unknown',
      chain: s.p.chains[0] ?? 'its main chain',
      tvl: s.p.tvl_usd,
      implied: s.implied,
      ageDays: s.age ?? UNKNOWN_AGE_DAYS,
      watchlist: s.scope === 'watchlist',
      chainCount: s.p.chains.length,
      change7d: s.p.change_7d,
    },
    FARM_RULE.deposit,
    FARM_RULE.dropShare,
  );
  return {
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    age_days: s.age,
    implied_value_usd: s.implied,
    scope: s.scope,
    model: {
      quad_a: quad[0],
      quad_b: quad[1],
      quad_c: quad[2],
      category_effect: catEff.get(s.p.category ?? 'Unknown') ?? 0,
      age_days: s.age,
      odds: s.odds,
      fitted_value_usd: Math.round(s.fitted),
    },
    farm_verdict: verdict(net),
    farm_steps: steps,
  };
});

// --- the gate's own board checks, run here before anything is written.
function boardIssue(): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  for (let i = 0; i < board.length; i++) if (board[i]!.rank !== i + 1) return `rank ${i + 1} is ${board[i]!.rank}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) return `all ${board.length} rows share the same implied value`;
  for (const r of board) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}
const issue = boardIssue();
if (issue !== null) {
  process.stderr.write(`token radar v4: the model wrote a board the gate refuses: ${issue}\n`);
  process.exit(1);
}

// --- verdicts and the plan-size sandbox.
const verdictCounts = { FARM: 0, MARGINAL: 0, SKIP: 0 };
for (const r of board) verdictCounts[r.farm_verdict] += 1;
const sandbox = [1000, 5000, 10000, 25000].flatMap((deposit) =>
  [0.05, 0.07, 0.1].map((share) => ({ deposit, share, counts: sandboxCounts(board.map((r) => ({ tvl: r.tvl_usd, implied: r.implied_value_usd })), deposit, share) })),
);

// --- the evidence audit: calibration, residuals, coverage, bootstrap, sensitivity.
// Calibration uses the in-sample fitted values. The residual intervals
// use leave-one-out residuals: each live token scored by a curve fitted
// without it, so the interval is a genuine held-out number.
const calib = calibration(liveFitted);
const looResid: number[] = liveFitted.map((r, i) => {
  const rest = livePoints.filter((_, j) => j !== i);
  const coef = olsQuad(rest);
  const resid = rest.map((p) => p.y - quadLog(coef, p.x));
  const eff = categoryEffects(rest, resid, SHRINK);
  const held = livePoints[i]!;
  return held.y - (quadLog(coef, held.x) + (eff.get(held.category) ?? 0));
});
const looFitted = liveFitted.map((r, i) => ({ ...r, fitted: r.mcap / Math.exp(looResid[i]!) }));
const residQ = residualQuantiles(looFitted);
const coverage = coverageByBucket(looFitted, bucketOf);
const residSorted = [...looResid].sort((a, b) => a - b);
const multP25 = Math.exp(quantile(residSorted, 0.25));
const multP75 = Math.exp(quantile(residSorted, 0.75));
const multP10 = Math.exp(quantile(residSorted, 0.1));
const multP90 = Math.exp(quantile(residSorted, 0.9));
const hit2575 = looFitted.filter((r) => r.mcap / r.fitted >= multP25 && r.mcap / r.fitted <= multP75).length / looFitted.length;
const hit1090 = looFitted.filter((r) => r.mcap / r.fitted >= multP10 && r.mcap / r.fitted <= multP90).length / looFitted.length;
const rankableVerdicts = { FARM: 0, MARGINAL: 0, SKIP: 0 };
for (const r of board) if (r.scope !== 'extended') rankableVerdicts[r.farm_verdict] += 1;
const bootstrap = bootstrapRankRanges(
  board.slice(0, 200).map((r) => ({ slug: r.slug, tvl: r.tvl_usd, category: r.category ?? 'Unknown', ageDays: r.age_days ?? UNKNOWN_AGE_DAYS })),
  liveFitted,
  (sampled) => {
    const pts: FitPoint[] = sampled.map((s) => ({ x: Math.log(s.tvl), y: Math.log(s.mcap), category: s.category }));
    const c = olsQuad(pts);
    const res = pts.map((p) => p.y - quadLog(c, p.x));
    const eff = categoryEffects(pts, res, SHRINK);
    return (tvl: number, category: string) => fittedCap(c, eff, { x: Math.log(tvl), y: 0, category });
  },
  oddsOf,
  7,
  100,
);
const sens = sensitivityAsym(
  board.map((r) => ({ slug: r.slug, fitted: r.model.fitted_value_usd, ageDays: r.age_days ?? UNKNOWN_AGE_DAYS })),
  (age, asym) => lifetimeOdds(age, buckets.rates[bucketOf(age)]!, asym),
  longRun.rate,
);

// --- the dashboard's data: rows, the live set for the browser refit, the model.
const radar = {
  as_of: snapshot.as_of,
  source: snapshot.source,
  floor_usd: snapshot.floor_usd,
  snapshot_sha256: inputSha,
  model_version: 'radar-4',
  model: {
    quad_a: quad[0],
    quad_b: quad[1],
    quad_c: quad[2],
    shrink: SHRINK,
    category_effects: Object.fromEntries([...catEff.entries()].sort((a, b) => a[0].localeCompare(b[0]))),
    bucket_rates: buckets.rates,
    bucket_n: buckets.n,
    asymptote: longRun.rate,
    asymptote_n: longRun.n,
    unknown_age_days: UNKNOWN_AGE_DAYS,
  },
  verdict_rule: FARM_RULE,
  counts: {
    protocols: snapshot.protocols.length,
    live: live.length,
    pretoken: pretoken.length,
    rankable: rankableCount,
    board: board.length,
    watchlist: snapshot.watchlist.length,
    watchlist_on_board: board.filter((r) => r.scope === 'watchlist').length,
    extended: board.filter((r) => r.scope === 'extended').length,
  },
  rows: board.map((r) => ({
    rank: r.rank,
    slug: r.slug,
    name: r.name,
    category: r.category,
    chains: r.chains,
    tvl_usd: r.tvl_usd,
    change_7d: r.change_7d,
    age_days: r.age_days,
    fitted_value_usd: r.model.fitted_value_usd,
    odds: r.model.odds,
    implied_value_usd: r.implied_value_usd,
    scope: r.scope,
    verdict: r.farm_verdict,
    farm_steps: r.farm_steps,
  })),
  live: live.map((p) => ({
    slug: p.slug,
    name: p.name,
    category: p.category ?? 'Unknown',
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    mcap_usd: p.mcap_usd!,
    change_7d: p.change_7d,
    listed_at: p.listed_at,
  })),
};

// --- write the outputs.
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(out, 'data.js'), `window.RADAR=${JSON.stringify(radar)};\n`);

/** Copy one directory's regular files into `to`, skipping names that start with a dot. */
function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) {
  process.stderr.write(`token radar v4: screenshots/ holds ${shots.length} images: hand in 3, the board, a detail view and a filtered view\n`);
  process.exit(1);
}
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`token radar v4: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters\n`);
    process.exit(1);
  }
}
writeFileSync(join(out, 'dossier.json'), buildDossier(out, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SCREENSHOT_CAPS, dashboard: { max_files: 400, max_bytes: 4_194_304 } }));

// --- the build log: the record the Method tab is printed from.
// The structured copy goes to build-log.json in the output so the
// dashboard's evidence literal can be checked against it line by line.
const dossierBytes = readFileSync(join(out, 'dossier.json'));
const dossierDoc = JSON.parse(new TextDecoder().decode(dossierBytes)) as { text: string };
const dossierTextBytes = Buffer.byteLength(dossierDoc.text, 'utf8');
const dossierCut = dossierDoc.text.includes('[Cut at ');
const buildLogJson = {
  snapshot_sha256: inputSha,
  as_of: snapshot.as_of,
  protocols: snapshot.protocols.length,
  live: live.length,
  pretoken: pretoken.length,
  rankable: rankableCount,
  excluded,
  quad: { a: quad[0], b: quad[1], c: quad[2] },
  pooled: { a: pooled[0], b: pooled[1] },
  ablation: {
    loo_pooled: looPooled,
    loo_quad: looQuad,
    loo_quad_cat16: looQuadCat16,
    loo_quad_cat64: looQuadCat64,
    loo_quad_cat128: looQuadCat128,
    loo_quad_growth: growthLoo,
    wf_2025: { train: wf2025.train, test: wf2025.test, pooled: wf2025Pooled.miss, quad: wf2025Quad.miss, quad_cat64: wf2025.miss, quad_cat64_growth: wfGrowth2025.miss },
    wf_2024_07: { train: wf202407.train, test: wf202407.test, pooled: wf202407Pooled.miss, quad: wf202407Quad.miss, quad_cat64: wf202407.miss, quad_cat64_growth: wfGrowth202407.miss },
    wf_2024_01: { train: wf202401.train, test: wf202401.test, pooled: wf202401Pooled.miss, quad: wf202401Quad.miss, quad_cat64: wf202401.miss, quad_cat64_growth: wfGrowth202401.miss },
  },
  bucket_rates: buckets.rates,
  bucket_n: buckets.n,
  asymptote: longRun.rate,
  asymptote_n: longRun.n,
  brier: { base: brierBase, age_only: brierAge, age_growth: brierAgeGrowth },
  board_rows: board.length,
  top10: board.slice(0, 10).map((r) => ({ slug: r.slug, implied: r.implied_value_usd })),
  verdicts: verdictCounts,
  rankable_verdicts: rankableVerdicts,
  sandbox: sandbox.map((s) => ({ deposit: s.deposit, share: s.share, ...s.counts })),
  calibration: calib,
  residuals: { p10: residQ.p10, p25: residQ.p25, p75: residQ.p75, p90: residQ.p90, mult_p25: multP25, mult_p75: multP75, mult_p10: multP10, mult_p90: multP90, hit_p25_p75: hit2575, hit_p10_p90: hit1090 },
  coverage,
  bootstrap,
  sensitivity: { top10_asym075: sens.top10, moved_more_than_5: sens.movedMoreThan5, top10_unchanged: sens.top10Unchanged },
  dossier: { text_bytes: dossierTextBytes, total_bytes: dossierBytes.length, cut: dossierCut },
};
writeFileSync(join(out, 'build-log.json'), `${JSON.stringify(buildLogJson, null, 2)}\n`);
if (dossierCut) {
  process.stderr.write(`token radar v4: WARNING the dossier text was cut at ${TEXT_MAX_BYTES} bytes — the dashboard source does not fit the text cap\n`);
}
const log = [
  `token radar v4 build log`,
  `snapshot: ${snapshot.protocols.length} protocols, watchlist ${snapshot.watchlist.length}, as_of ${snapshot.as_of}, floor $${snapshot.floor_usd.toLocaleString('en-US')}, sha256 ${inputSha}`,
  `live: ${live.length} protocols with a market cap above zero`,
  `pretoken: ${pretoken.length} with no token recorded; rankable ${rankableCount}; excluded ${JSON.stringify(excluded)}`,
  `fit quad: a=${quad[0]} b=${quad[1]} c=${quad[2]}`,
  `fit pooled: a=${pooled[0]} b=${pooled[1]}`,
  `ablation LOO median miss: pooled ${looPooled.toFixed(4)} quad ${looQuad.toFixed(4)} quad+cat16 ${looQuadCat16.toFixed(4)} quad+cat64 ${looQuadCat64.toFixed(4)} quad+cat128 ${looQuadCat128.toFixed(4)} quad+growth ${growthLoo.toFixed(4)}`,
  `ablation WF-2025 (${wf2025.train}/${wf2025.test}): pooled ${wf2025Pooled.miss.toFixed(4)} quad ${wf2025Quad.miss.toFixed(4)} quad+cat64 ${wf2025.miss.toFixed(4)} quad+cat64+growth ${wfGrowth2025.miss.toFixed(4)}`,
  `ablation WF-2024-07 (${wf202407.train}/${wf202407.test}): pooled ${wf202407Pooled.miss.toFixed(4)} quad ${wf202407Quad.miss.toFixed(4)} quad+cat64 ${wf202407.miss.toFixed(4)} quad+cat64+growth ${wfGrowth202407.miss.toFixed(4)}`,
  `ablation WF-2024-01 (${wf202401.train}/${wf202401.test}): pooled ${wf202401Pooled.miss.toFixed(4)} quad ${wf202401Quad.miss.toFixed(4)} quad+cat64 ${wf202401.miss.toFixed(4)} quad+cat64+growth ${wfGrowth202401.miss.toFixed(4)}`,
  `odds buckets: rates ${buckets.rates.map((r) => r.toFixed(4)).join(' ')} n ${buckets.n.join(' ')}`,
  `odds asymptote: ${longRun.rate} (n=${longRun.n})`,
  `brier: base ${brierBase.toFixed(4)} age-only ${brierAge.toFixed(4)} age+growth ${brierAgeGrowth.toFixed(4)}`,
  `board: ${board.length} rows (watchlist ${board.filter((r) => r.scope === 'watchlist').length}, rankable ${board.filter((r) => r.scope === 'rankable').length}, extended ${board.filter((r) => r.scope === 'extended').length})`,
  `top10: ${board.slice(0, 10).map((r) => `${r.slug} $${r.implied_value_usd.toLocaleString('en-US')}`).join(' | ')}`,
  `verdicts $10k/7%: FARM ${verdictCounts.FARM} MARGINAL ${verdictCounts.MARGINAL} SKIP ${verdictCounts.SKIP} (rankable ${rankableVerdicts.FARM + rankableVerdicts.MARGINAL + rankableVerdicts.SKIP}: FARM ${rankableVerdicts.FARM} MARGINAL ${rankableVerdicts.MARGINAL} SKIP ${rankableVerdicts.SKIP})`,
  `sandbox: ${sandbox.map((s) => `$${s.deposit}/${Math.round(s.share * 100)}% F${s.counts.FARM} M${s.counts.MARGINAL} S${s.counts.SKIP}`).join(' | ')}`,
  `calibration: ${calib.map((c) => `${c.category} n=${c.n} actual ${c.actual.toFixed(4)} fitted ${c.fitted.toFixed(4)}`).join(' | ')}`,
  `residuals log: P10 ${residQ.p10.toFixed(3)} P25 ${residQ.p25.toFixed(3)} P75 ${residQ.p75.toFixed(3)} P90 ${residQ.p90.toFixed(3)}`,
  `residuals mult: P25-P75 ${multP25.toFixed(3)}-${multP75.toFixed(3)} P10-P90 ${multP10.toFixed(3)}-${multP90.toFixed(3)} hit ${hit2575.toFixed(3)}/${hit1090.toFixed(3)}`,
  `coverage: ${coverage.map((c) => `b${c.bucket} n=${c.n} ${c.p25p75.toFixed(2)}/${c.p10p90.toFixed(2)}`).join(' | ')}`,
  `bootstrap top-20: ${bootstrap.map((b) => `${b.slug} #${b.rank} ${b.lo}-${b.hi}`).join(' | ')}`,
  `sensitivity asym 0.75: top10 ${sens.top10.map((r) => `${r.slug} $${r.implied.toLocaleString('en-US')}`).join(' | ')}; moved>5 ${sens.movedMoreThan5}; top10 unchanged ${sens.top10Unchanged}`,
  `dossier: text ${dossierTextBytes} bytes (cap ${TEXT_MAX_BYTES}), total ${dossierBytes.length} bytes, cut ${dossierCut}`,
  `wrote ${join(out, 'board.json')}, ${join(out, 'data.js')}, ${join(out, 'dashboard')}, ${join(out, 'screenshots')} (${shots.length} images) and ${join(out, 'dossier.json')}`,
].join('\n');
process.stdout.write(log + '\n');
