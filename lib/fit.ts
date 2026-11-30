// lib/fit.ts — the value curve: quad log-log OLS on the live-token set,
// shrunk per-category log-residual effects, and held-out evaluation
// (leave-one-out + walk-forward splits). Stdlib only, no I/O, no clock,
// no randomness: every function is pure, so two runs agree bit for bit.

/** One live-token observation: log TVL against log market cap. */
export interface FitPoint {
  x: number; // ln(tvl_usd)
  y: number; // ln(mcap_usd)
  category: string;
}

/** Median of a list of numbers (average of the two middles when even). */
export function median(values: number[]): number {
  const v = [...values].sort((p, q) => p - q);
  const n = v.length;
  if (n === 0) throw new Error('fit: median of an empty list');
  return n % 2 === 1 ? v[(n - 1) / 2]! : (v[n / 2 - 1]! + v[n / 2]!) / 2;
}

/** Typical miss: how many times too big or too small a prediction is. */
export function miss(predicted: number, actual: number): number {
  return Math.max(predicted / actual, actual / predicted);
}

/** Determinant of a 3x3 matrix, written out term by term (fixed order). */
function det3(m: number[][]): number {
  return (
    m[0]![0]! * (m[1]![1]! * m[2]![2]! - m[1]![2]! * m[2]![1]!) -
    m[0]![1]! * (m[1]![0]! * m[2]![2]! - m[1]![2]! * m[2]![0]!) +
    m[0]![2]! * (m[1]![0]! * m[2]![1]! - m[1]![1]! * m[2]![0]!)
  );
}

/**
 * Quadratic OLS of y on [1, x, x^2] by normal equations + Cramer.
 * Sums accumulate in row order; the browser refit in dashboard/app.js
 * uses the same accumulation and the same determinant order, so the
 * two agree bit for bit (both are IEEE-754 doubles).
 */
export function olsQuad(points: FitPoint[]): [number, number, number] {
  let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, sy = 0, sxy = 0, sx2y = 0;
  for (const p of points) {
    const x2 = p.x * p.x;
    s0 += 1;
    s1 += p.x;
    s2 += x2;
    s3 += x2 * p.x;
    s4 += x2 * x2;
    sy += p.y;
    sxy += p.x * p.y;
    sx2y += x2 * p.y;
  }
  const base = [
    [s0, s1, s2],
    [s1, s2, s3],
    [s2, s3, s4],
  ];
  const rhs = [sy, sxy, sx2y];
  const d = det3(base);
  const out: number[] = [];
  for (let j = 0; j < 3; j++) {
    const m = base.map((row) => [...row]);
    for (let i = 0; i < 3; i++) m[i]![j] = rhs[i]!;
    out.push(det3(m) / d);
  }
  return [out[0]!, out[1]!, out[2]!];
}

/** Pooled straight-line OLS of y on [1, x]. */
export function olsLin(points: FitPoint[]): [number, number] {
  let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const p of points) {
    n += 1;
    sx += p.x;
    sy += p.y;
    sxx += p.x * p.x;
    sxy += p.x * p.y;
  }
  const b = (n * sxy - sx * sy) / (n * sxx - sx * sx);
  return [(sy - b * sx) / n, b];
}

/** Log fitted value under a quad curve (no category effect yet). */
export function quadLog(coef: [number, number, number], x: number): number {
  return coef[0] + coef[1] * x + coef[2] * x * x;
}

/** Log fitted value under a straight-line curve. */
export function linLog(coef: [number, number], x: number): number {
  return coef[0] + coef[1] * x;
}

/**
 * Per-category mean log-residual, shrunk n/(n+shrink) and only for
 * categories with at least 3 live tokens; anything else gets 0.
 * `residuals[i]` is the log-residual of `points[i]`.
 */
export function categoryEffects(
  points: FitPoint[],
  residuals: number[],
  shrink: number,
): Map<string, number> {
  const sums = new Map<string, [number, number]>();
  for (let i = 0; i < points.length; i++) {
    const cat = points[i]!.category;
    const cur = sums.get(cat) ?? [0, 0];
    cur[0] += residuals[i]!;
    cur[1] += 1;
    sums.set(cat, cur);
  }
  const out = new Map<string, number>();
  for (const [cat, [total, n]] of sums) {
    out.set(cat, n >= 3 ? (total / n) * (n / (n + shrink)) : 0);
  }
  return out;
}

/** A fitted market cap: curve + (shrunk) category effect, exponentiated. */
export function fittedCap(
  coef: [number, number, number],
  effects: Map<string, number>,
  point: FitPoint,
): number {
  const eff = effects.get(point.category) ?? 0;
  return Math.exp(quadLog(coef, point.x) + eff);
}

/** Leave-one-out typical miss for a quad curve with shrunk category effects. */
export function looMissQuad(points: FitPoint[], shrink: number | null): number {
  const errs: number[] = [];
  for (let i = 0; i < points.length; i++) {
    const rest = points.filter((_, j) => j !== i);
    const coef = olsQuad(rest);
    const raw = rest.map((p) => quadLog(coef, p.x));
    const resid = rest.map((p, j) => p.y - raw[j]!);
    const eff = shrink === null ? new Map<string, number>() : categoryEffects(rest, resid, shrink);
    const held = points[i]!;
    const pred = Math.exp(quadLog(coef, held.x) + (eff.get(held.category) ?? 0));
    errs.push(miss(pred, Math.exp(held.y)));
  }
  return median(errs);
}

/** Leave-one-out typical miss for a straight-line curve (no category effect). */
export function looMissLin(points: FitPoint[]): number {
  const errs: number[] = [];
  for (let i = 0; i < points.length; i++) {
    const rest = points.filter((_, j) => j !== i);
    const coef = olsLin(rest);
    const held = points[i]!;
    errs.push(miss(Math.exp(linLog(coef, held.x)), Math.exp(held.y)));
  }
  return median(errs);
}

export interface SplitResult {
  miss: number;
  train: number;
  test: number;
}

/**
 * Walk-forward typical miss: fit on points with `listedAt` before the
 * split date, test on the rest. Points without a listed date sit out.
 */
export function wfMissQuad(
  points: (FitPoint & { listedAt: string | null })[],
  split: string,
  shrink: number | null,
): SplitResult {
  const train = points.filter((p) => p.listedAt !== null && p.listedAt < split);
  const test = points.filter((p) => p.listedAt !== null && p.listedAt >= split);
  const coef = olsQuad(train);
  const raw = train.map((p) => quadLog(coef, p.x));
  const resid = train.map((p, j) => p.y - raw[j]!);
  const eff = shrink === null ? new Map<string, number>() : categoryEffects(train, resid, shrink);
  const errs = test.map((p) =>
    miss(Math.exp(quadLog(coef, p.x) + (eff.get(p.category) ?? 0)), Math.exp(p.y)),
  );
  return { miss: median(errs), train: train.length, test: test.length };
}

/** Walk-forward typical miss for the straight-line curve. */
export function wfMissLin(
  points: (FitPoint & { listedAt: string | null })[],
  split: string,
): SplitResult {
  const train = points.filter((p) => p.listedAt !== null && p.listedAt < split);
  const test = points.filter((p) => p.listedAt !== null && p.listedAt >= split);
  const coef = olsLin(train);
  const errs = test.map((p) => miss(Math.exp(linLog(coef, p.x)), Math.exp(p.y)));
  return { miss: median(errs), train: train.length, test: test.length };
}

/**
 * Walk-forward typical miss for the quad curve with shrunk category
 * effects AND a 7-day growth multiplier. `change7d` is already in
 * percent (DefiLlama's unit), so it is clamped to -60/+120 percent and
 * divided by 100 — never multiplied by 100 first.
 */
export function wfMissQuadGrowth(
  points: (FitPoint & { listedAt: string | null; change7d: number | null })[],
  split: string,
  shrink: number,
): SplitResult {
  const train = points.filter((p) => p.listedAt !== null && p.listedAt < split);
  const test = points.filter((p) => p.listedAt !== null && p.listedAt >= split);
  const coef = olsQuad(train);
  const raw = train.map((p) => quadLog(coef, p.x));
  const resid = train.map((p, j) => p.y - raw[j]!);
  const eff = categoryEffects(train, resid, shrink);
  const errs = test.map((p) => {
    const g = p.change7d ?? 0;
    const mult = 1 + Math.min(120, Math.max(-60, g)) / 100;
    return miss(Math.exp(quadLog(coef, p.x) + (eff.get(p.category) ?? 0)) * mult, Math.exp(p.y));
  });
  return { miss: median(errs), train: train.length, test: test.length };
}

/** A quantile of sorted values by linear interpolation (same rule as the build log). */
export function quantile(sorted: number[], q: number): number {
  const idx = q * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.min(lo + 1, sorted.length - 1);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (idx - lo);
}
