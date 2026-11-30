// lib/odds.ts — lifetime odds: the probability a protocol ever records
// a token, as a function of its age. The curve is an interpolation from
// the age-bucket rate toward the >=3y cohort rate, with the cohort rate
// refitted at runtime. Nothing here looks at growth: 7d change was
// tested as an odds input and made held-out prediction worse (see
// evidence.ts / the Method tab), so it is a board column only.

/** Age buckets in days, left-closed, right-open (last bucket unbounded). */
export const BUCKET_EDGES = [0, 90, 180, 365, 730, 1095, 1460, 1825, Infinity];

/** Bucket index for an age in days. */
export function bucketOf(ageDays: number): number {
  for (let b = 0; b < BUCKET_EDGES.length - 1; b++) {
    if (ageDays >= BUCKET_EDGES[b]! && ageDays < BUCKET_EDGES[b + 1]!) return b;
  }
  return BUCKET_EDGES.length - 2;
}

/** Number of days between two YYYY-MM-DD dates (floor). */
export function ageDays(asOf: string, listedAt: string | null, fallbackDays: number): number {
  if (!listedAt) return fallbackDays;
  const a = Date.parse(asOf + 'T00:00:00Z');
  const l = Date.parse(listedAt + 'T00:00:00Z');
  const days = Math.floor((a - l) / 86400000);
  return days < 0 ? 0 : days;
}

/** Per-bucket token rates, fitted at runtime from the whole snapshot. */
export function bucketRates(
  protocols: { age: number; hasToken: boolean }[],
): { rates: number[]; n: number[] } {
  const sums = Array.from({ length: BUCKET_EDGES.length - 1 }, () => 0);
  const counts = Array.from({ length: BUCKET_EDGES.length - 1 }, () => 0);
  for (const p of protocols) {
    const b = bucketOf(p.age);
    sums[b] += p.hasToken ? 1 : 0;
    counts[b] += 1;
  }
  return { rates: sums.map((s, b) => s / counts[b]!), n: counts };
}

/** The >=3y cohort rate: tokens among protocols aged 3 years or more. */
export function longRunRate(
  protocols: { age: number; hasToken: boolean }[],
): { rate: number; n: number } {
  let tokens = 0;
  let n = 0;
  for (const p of protocols) {
    if (p.age >= 1095) {
      n += 1;
      if (p.hasToken) tokens += 1;
    }
  }
  return { rate: tokens / n, n };
}

/** Lifetime odds for a protocol of a given age (in days). */
export function lifetimeOdds(ageDays_: number, rate: number, asymptote: number): number {
  return rate + (asymptote - rate) * (ageDays_ / (ageDays_ + 365));
}

/** One outcome record for Brier scoring. */
export interface OutcomeRecord {
  age: number;
  hasToken: boolean;
  growth: number | null; // 7d change, fraction; null when the snapshot has none
}

/**
 * Brier score of a probability forecast: mean squared error against the
 * 0/1 outcome. Lower is better; the constant forecast of the base rate
 * scores baseRate * (1 - baseRate).
 */
export function brier(records: OutcomeRecord[], predict: (r: OutcomeRecord) => number): number {
  let total = 0;
  for (const r of records) {
    const p = predict(r);
    total += (p - (r.hasToken ? 1 : 0)) ** 2;
  }
  return total / records.length;
}

/**
 * Leave-one-out Brier of the age-bucket odds: each record is scored by
 * the rates fitted on all the others (same coarse buckets the Method
 * tab prints, five bands), so the score is a genuine held-out number.
 */
export function looBrierAge(records: OutcomeRecord[]): number {
  const coarse = (age: number): number =>
    age < 182 ? 0 : age < 365 ? 1 : age < 730 ? 2 : age < 1095 ? 3 : 4;
  let total = 0;
  for (let i = 0; i < records.length; i++) {
    const rest = records.filter((_, j) => j !== i);
    const sums = [0, 0, 0, 0, 0];
    const counts = [0, 0, 0, 0, 0];
    for (const r of rest) {
      const c = coarse(r.age);
      sums[c] += r.hasToken ? 1 : 0;
      counts[c] += 1;
    }
    const p = sums[coarse(records[i]!.age)]! / counts[coarse(records[i]!.age)]!;
    total += (p - (records[i]!.hasToken ? 1 : 0)) ** 2;
  }
  return total / records.length;
}

/**
 * The growth test, same shape as looBrierAge but with the sign of 7d
 * growth split inside each age band: does knowing whether a protocol
 * grew or shrank in the last week improve the held-out token forecast?
 * Groups with fewer than 5 records fall back to the band rate.
 */
export function looBrierAgeGrowth(records: OutcomeRecord[]): number {
  const coarse = (age: number): number =>
    age < 182 ? 0 : age < 365 ? 1 : age < 730 ? 2 : age < 1095 ? 3 : 4;
  const group = (r: OutcomeRecord): number => {
    if (r.growth === null) return coarse(r.age) * 2 + 1;
    return coarse(r.age) * 2 + (r.growth >= 0 ? 0 : 1);
  };
  let total = 0;
  for (let i = 0; i < records.length; i++) {
    const rest = records.filter((_, j) => j !== i);
    const sums = new Map<number, number>();
    const counts = new Map<number, number>();
    for (const r of rest) {
      const g = group(r);
      sums.set(g, (sums.get(g) ?? 0) + (r.hasToken ? 1 : 0));
      counts.set(g, (counts.get(g) ?? 0) + 1);
    }
    const held = records[i]!;
    const g = group(held);
    let p: number;
    if ((counts.get(g) ?? 0) >= 5) {
      p = sums.get(g)! / counts.get(g)!;
    } else {
      const band = coarse(held.age);
      let s = 0;
      let c = 0;
      for (const r of rest) {
        if (coarse(r.age) === band) {
          s += r.hasToken ? 1 : 0;
          c += 1;
        }
      }
      p = s / c;
    }
    total += (p - (held.hasToken ? 1 : 0)) ** 2;
  }
  return total / records.length;
}
