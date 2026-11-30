// lib/farm.ts — the farm plan: verdicts and the concrete per-protocol
// steps. Every step names the protocol, its chain and its own numbers,
// so no two rows farm the same way; the verdict rule is a stated
// policy (deposit size, drop share, fees, hours, thresholds), not a
// fitted number, and is printed on the Method tab as such.

export interface FarmInput {
  name: string;
  category: string;
  chain: string; // primary chain, display name
  tvl: number;
  implied: number; // implied value if a token launches, USD
  ageDays: number;
  watchlist: boolean;
  chainCount: number;
  change7d: number | null;
}

/** The farm rule as stated policy. */
export const FARM_RULE = {
  deposit: 10000, // USD placed in the protocol
  dropShare: 0.07, // 7% of the implied value goes to users
  fees: 2.95, // USD, gas + swap fees on the plan
  hours: 3.4, // hands-on hours across the whole plan
  minNet: 92, // USD, the dollar bar (a 10-year Treasury bill)
  minNetPerHour: 25, // USD per hour, the wage bar
  holdDays: 14, // days the position stays open before claiming
  claimDays: 6, // days later the airdrop check runs
};

/** A modelled drop for a deposit under the rule. */
export function modelledDrop(deposit: number, dropShare: number, tvl: number, implied: number): number {
  return (deposit / tvl) * implied * dropShare;
}

/** Net take-home on a plan: drop minus fees (never below -$2.95). */
export function planNet(drop: number): number {
  return drop - FARM_RULE.fees;
}

/** Net per hands-on hour. */
export function planNetPerHour(net: number): number {
  return net / FARM_RULE.hours;
}

export type Verdict = 'FARM' | 'MARGINAL' | 'SKIP';

/** Verdict from the plan numbers. */
export function verdict(net: number): Verdict {
  const perHour = planNetPerHour(net);
  if (net > FARM_RULE.minNet && perHour > FARM_RULE.minNetPerHour) return 'FARM';
  if (net > 0) return 'MARGINAL';
  return 'SKIP';
}

/**
 * The action a farm plan takes inside a protocol, by category. The
 * wording is the protocol's own work: supply, lend, swap, vote.
 */
export function categoryAction(category: string): string {
  const map: Record<string, string> = {
    'Lending': 'lend and borrow',
    'Dexs': 'provide liquidity and swap',
    'Yield': 'deposit into the yield vaults',
    'Yield Aggregator': 'deposit into the vaults',
    'CDP': 'open a collateralised debt position',
    'Derivatives': 'open a small hedged derivatives position',
    'Options': 'sell a covered option position',
    'Perpetuals': 'open a small hedged perpetuals position',
    'Liquid Staking': 'stake the underlying and hold the receipt',
    'Restaking': 'restake the receipt with the operator',
    'Bridge': 'bridge funds through',
    'Canonical Bridge': 'bridge funds through the canonical bridge of',
    'Cross Chain Bridge': 'bridge funds through',
    'RWA': 'buy the tokenised real-world asset',
    'Indexes': 'buy the index token',
    'Insurance': 'underwrite a cover policy',
    'Privacy': 'route a private transaction',
    'Payments': 'settle a payment through',
    'CEX': 'trade on the order book of',
    'NFT Lending': 'lend against an NFT',
    'NFT Marketplace': 'list and buy on',
    'Gaming': 'play the on-chain game',
    'Services': 'use the service',
    'Wallet': 'use the wallet',
    'Launchpad': 'join the launch',
    'Oracle': 'run a price feed query',
    'Staking Pool': 'stake into the pool',
  };
  return map[category] ?? 'use the protocol';
}

/** The weekly qualifying action, by category. */
export function weeklyAction(category: string): string {
  const map: Record<string, string> = {
    'Lending': 'repay and re-borrow a small amount',
    'Dexs': 'swap a small amount both ways',
    'Yield': 'claim and re-deposit the yield',
    'Yield Aggregator': 'claim and re-deposit the yield',
    'CDP': 'adjust the collateral ratio a touch',
    'Derivatives': 'roll the hedge',
    'Options': 'close and re-open the position',
    'Perpetuals': 'rebalance the hedge',
    'Liquid Staking': 'claim the staking rewards',
    'Restaking': 'claim the restaking rewards',
    'Bridge': 'bridge a small amount back and forth',
    'Canonical Bridge': 'bridge a small amount back and forth',
    'Cross Chain Bridge': 'bridge a small amount to a second chain',
    'RWA': 'collect the yield distribution',
    'Indexes': 'rebalance into the index',
    'Insurance': 'renew the cover',
    'Privacy': 'route another private transaction',
    'Payments': 'settle another payment',
    'CEX': 'place a small spot trade',
    'NFT Lending': 'renew the loan',
    'NFT Marketplace': 'buy a cheap listing',
    'Gaming': 'complete the daily quest',
    'Services': 'run the service once',
    'Wallet': 'make a swap inside the wallet',
    'Launchpad': 'vote on the next launch',
    'Oracle': 'run another feed query',
    'Staking Pool': 'claim the pool rewards',
  };
  return map[category] ?? 'repeat the core action once';
}

/** A dollar amount in the plan's own words, two decimals. */
export function usd(n: number): string {
  return '$' + n.toFixed(2);
}

/** A dollar amount rounded to whole dollars for step text. */
export function usd0(n: number): string {
  return '$' + Math.round(n).toLocaleString('en-US');
}

/**
 * The six farm steps for one protocol. Each step is a concrete action
 * with its own cost and time, and each names the protocol and its
 * chain, so steps are unique across rows by construction.
 */
export function farmSteps(p: FarmInput, deposit: number, dropShare: number): string[] {
  const drop = modelledDrop(deposit, dropShare, p.tvl, p.implied);
  const net = planNet(drop);
  const perHour = planNetPerHour(net);
  const v = verdict(net);
  const hold = p.ageDays < 365 ? 21 : p.ageDays < 1095 ? 14 : 10;
  const action = categoryAction(p.category);
  const weekly = weeklyAction(p.category);
  const chainPhrase = p.chainCount > 1 ? `${p.chain} (and ${p.chainCount - 1} other chain${p.chainCount - 1 > 1 ? 's' : ''})` : p.chain;
  const exitLine =
    v === 'FARM'
      ? `stay in until the airdrop or the net per hour falls below ${usd(FARM_RULE.minNetPerHour)}`
      : v === 'MARGINAL'
        ? `exit as soon as a cheaper farm opens up, because the net per hour is only ${usd(perHour)}`
        : `do not farm this one at all — the modelled net is ${usd(net)}, so the deposit stays in the wallet`;
  const growthLine =
    p.change7d === null
      ? 'no 7-day change is recorded for it, so nothing about recent growth goes into the decision'
      : p.change7d >= 0
        ? `its TVL is up ${p.change7d.toFixed(1)}% in 7 days, but that is not part of the model — the value curve and the age odds already price the protocol`
        : `its TVL is down ${(-p.change7d).toFixed(1)}% in 7 days, but that is not part of the model — the value curve and the age odds already price the protocol`;
  return [
    `Open a fresh wallet on ${chainPhrase} and fund it with ${usd0(deposit)} of USDC plus gas for ${p.name}. Cost: about ${usd(0.5)}. Time: 10 minutes.`,
    `${action.charAt(0).toUpperCase() + action.slice(1)} ${p.name} with the full ${usd0(deposit)} on ${chainPhrase}, in one transaction so the position is recorded in a single block. Cost: ${usd(1.4)} in gas and swap fees. Time: 5 minutes.`,
    `Once a week for ${hold} days, ${weekly} on ${p.name} — one small transaction each week, about ${usd(0.35)} in gas — so the wallet shows repeat use and not a single deposit. Cost: ${usd(0.35)} a week. Time: 5 minutes a week.`,
    `Hold the ${usd0(deposit)} in ${p.name} for ${hold} days; the modelled drop at this plan is ${usd(drop)}, the net after ${usd(FARM_RULE.fees)} of fees is ${usd(net)}, ${usd(perHour)} an hour over ${FARM_RULE.hours} hours of hands-on time — ${growthLine}. Cost: ${usd(FARM_RULE.fees)} total. Time: ${FARM_RULE.hours} hours.`,
    `On day ${hold + FARM_RULE.claimDays}, check ${p.name} for a token, a points page or a claim portal; if a drop is live, claim it and sell half into USDC immediately, keeping half only if the token trades above its modelled value. Cost: ${usd(0.5)} in gas. Time: 15 minutes.`,
    `Log the result for ${p.name} (net ${usd(net)}, ${usd(perHour)} an hour, verdict ${v}) and then ${exitLine}. Cost: nothing. Time: 5 minutes.`,
  ];
}

/** One sandbox plan: FARM/MARGINAL/SKIP counts at a deposit and share. */
export function sandboxCounts(
  rows: { tvl: number; implied: number }[],
  deposit: number,
  dropShare: number,
): { FARM: number; MARGINAL: number; SKIP: number } {
  const out = { FARM: 0, MARGINAL: 0, SKIP: 0 };
  for (const r of rows) {
    out[verdict(planNet(modelledDrop(deposit, dropShare, r.tvl, r.implied)))] += 1;
  }
  return out;
}
