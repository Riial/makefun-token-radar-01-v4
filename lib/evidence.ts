// lib/evidence.ts — the evidence audit: the numbers the Method tab
// prints next to the model, computed from the same fitted values the
// board uses. A mulberry32 stream (fixed seed) makes the bootstrap
// deterministic; no clock, no randomness from Math.random anywhere.

import { quantile } from './fit.ts';

/** mulberry32: a tiny deterministic PRNG from a fixed seed. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface LiveRow {
  slug: string;
  category: string;
  age: number;
  tvl: number;
  mcap: number;
  fitted: number; // fitted cap from the curve + category effect
  change7d: number | null;
}

/** Per-category calibration: median actual multiple vs median fitted multiple. */
export function calibration(
  rows: LiveRow[],
): { category: string; n: number; actual: number; fitted: number }[] {
  const groups = new Map<string, LiveRow[]>();
  for (const r of rows) {
    const g = groups.get(r.category) ?? [];
    g.push(r);
    groups.set(r.category, g);
  }
  const out: { category: string; n: number; actual: number; fitted: number }[] = [];
  for (const [category, g] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (g.length < 3) continue;
    const actuals = g.map((r) => r.mcap / r.tvl).sort((a, b) => a - b);
    const fitteds = g.map((r) => r.fitted / r.tvl).sort((a, b) => a - b);
    const mid = (v: number[]): number =>
      v.length % 2 === 1 ? v[(v.length - 1) / 2]! : (v[v.length / 2 - 1]! + v[v.length / 2]!) / 2;
    out.push({ category, n: g.length, actual: mid(actuals), fitted: mid(fitteds) });
  }
  return out;
}

/** Log-residual quantiles of the fitted curve on the live tokens. */
export function residualQuantiles(rows: LiveRow[]): { p10: number; p25: number; p75: number; p90: number } {
  const resid = rows.map((r) => Math.log(r.mcap / r.fitted)).sort((a, b) => a - b);
  return {
    p10: quantile(resid, 0.1),
    p25: quantile(resid, 0.25),
    p75: quantile(resid, 0.75),
    p90: quantile(resid, 0.9),
  };
}

/** Coverage of the interval multipliers by age bucket (live tokens). */
export function coverageByBucket(
  rows: LiveRow[],
  bucketOf: (age: number) => number,
): { bucket: number; n: number; p25p75: number; p10p90: number }[] {
  const q = residualQuantiles(rows);
  const lo25 = Math.exp(q.p25);
  const hi75 = Math.exp(q.p75);
  const lo10 = Math.exp(q.p10);
  const hi90 = Math.exp(q.p90);
  const buckets = new Map<number, { n: number; in2575: number; in1090: number }>();
  for (const r of rows) {
    const b = bucketOf(r.age);
    const cur = buckets.get(b) ?? { n: 0, in2575: 0, in1090: 0 };
    const mult = r.mcap / r.fitted;
    cur.n += 1;
    if (mult >= lo25 && mult <= hi75) cur.in2575 += 1;
    if (mult >= lo10 && mult <= hi90) cur.in1090 += 1;
    buckets.set(b, cur);
  }
  return [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([bucket, c]) => ({
      bucket,
      n: c.n,
      p25p75: c.in2575 / c.n,
      p10p90: c.in1090 / c.n,
    }));
}

/**
 * Bootstrap rank ranges: resample the 128 live-token residuals with
 * replacement, refit the curve, re-rank the board, and record each
 * top-20 row's rank range across 100 resamples.
 */
export function bootstrapRankRanges(
  rows: { slug: string; tvl: number; category: string; ageDays: number }[],
  live: LiveRow[],
  quad: (resampled: LiveRow[]) => (tvl: number, category: string) => number,
  odds: (ageDays: number) => number,
  seed: number,
  resamples: number,
): { slug: string; rank: number; lo: number; hi: number }[] {
  const rng = mulberry32(seed);
  const n = live.length;
  const base = rows
    .map((r) => ({ slug: r.slug, implied: quad(live)(r.tvl, r.category) * odds(r.ageDays) }))
    .sort((a, b) => b.implied - a.implied);
  const baseRank = new Map(base.map((r, i) => [r.slug, i + 1]));
  const ranges = new Map<string, number[]>();
  for (let k = 0; k < resamples; k++) {
    const sampled: LiveRow[] = [];
    for (let i = 0; i < n; i++) sampled.push(live[Math.floor(rng() * n)]!);
    const fit = quad(sampled);
    const ranked = rows
      .map((r) => ({ slug: r.slug, implied: fit(r.tvl, r.category) * odds(r.ageDays) }))
      .sort((a, b) => b.implied - a.implied);
    for (let i = 0; i < ranked.length; i++) {
      const list = ranges.get(ranked[i]!.slug) ?? [];
      list.push(i + 1);
      ranges.set(ranked[i]!.slug, list);
    }
  }
  return base.slice(0, 20).map((r) => {
    const rs = ranges.get(r.slug)!.sort((a, b) => a - b);
    return { slug: r.slug, rank: baseRank.get(r.slug)!, lo: rs[0]!, hi: rs[rs.length - 1]! };
  });
}

/**
 * Sensitivity: re-rank with the asymptote at 0.75 instead of the
 * refitted value, and count how many rows move more than 5 ranks.
 */
export function sensitivityAsym(
  rows: { slug: string; fitted: number; ageDays: number }[],
  oddsAt: (ageDays: number, asymptote: number) => number,
  refittedAsym: number,
): { top10: { slug: string; implied: number }[]; movedMoreThan5: number; top10Unchanged: boolean } {
  const rankWith = (asym: number): { slug: string; implied: number }[] =>
    rows
      .map((r) => ({ slug: r.slug, implied: r.fitted * oddsAt(r.ageDays, asym) }))
      .sort((a, b) => b.implied - a.implied);
  const ref = rankWith(refittedAsym);
  const alt = rankWith(0.75);
  const altRank = new Map(alt.map((r, i) => [r.slug, i + 1]));
  let moved = 0;
  for (let i = 0; i < ref.length; i++) {
    if (Math.abs(altRank.get(ref[i]!.slug)! - (i + 1)) > 5) moved += 1;
  }
  const top10Unchanged =
    ref.slice(0, 10).map((r) => r.slug).join(',') === alt.slice(0, 10).map((r) => r.slug).join(',');
  return { top10: alt.slice(0, 10), movedMoreThan5: moved, top10Unchanged };
}
