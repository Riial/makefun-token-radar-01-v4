# Token Radar v4

[![token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/powpowjinx1010/makefun-token-radar-01-v4/rank.svg)](https://make.fun/bounty/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/powpowjinx1010/makefun-token-radar-01-v4/reward.svg)](https://make.fun/bounty/token-radar-01)

Every rankable pre-token protocol in the sealed snapshot, ranked by what a token launch would be worth.

## Model (radar-4)

**Implied value = fitted value × lifetime odds**, both fitted on the snapshot's own figures — nothing is hardcoded by name.

- **Fitted value**: a quadratic curve of log market cap on log TVL through the 128 live-token protocols, plus a per-category log-residual effect shrunk n/(n+64) (only categories with ≥3 live tokens):
  `fitted = exp(10.0549 + 0.1893·ln(TVL) + 0.0088·(ln TVL)²) × exp(category effect)`
- **Lifetime odds**: the age-bucket token rate, interpolated toward the ≥3y cohort rate 0.7914 (n=163); unknown age counts as 365 days. "Has a token" means DefiLlama records a symbol (416 of 758).
- **The curve is refitted live in the browser** (`verify()` in `dashboard/app.js`): the strip at the top of the page prints the refitted coefficients and whether they match the build — 198/198 rows re-derived.

## Board

198 rows: the 40 watchlist protocols and 158 further rankable ones. The other 144 pre-token protocols — exchanges, bridges, staking receipts, versioned pools, wrapped products — are left out on purpose: they cannot launch a token of their own, and ranking them would put them on top of the board. Top row: Steakhouse Financial (#1), fitted $92,869,400 × odds 0.627 = $58,232,968.

Farm verdicts on the $10,000 / 7% plan (drop = deposit/TVL × implied × 7%, fees $2.95, 3.4 hours; FARM iff net > $92 and net/h > $25): **121 FARM / 77 MARGINAL / 0 SKIP**. Every row carries 6 concrete farm steps with cost and time; 1,188/1,188 unique.

## Evidence (held out, not in-sample)

- Leave-one-out median miss: pooled ×3.399, quad ×3.376, quad + category (shrink 64) **×3.358**.
- Walk-forward: before 2025 (64/31) ×2.80, before 2024-07 (52/43) ×3.71, before 2024-01 (44/51) ×2.59.
- 7-day growth was tested and stays out: LOO ×3.304 with growth vs ×3.358 without (a small gain), but walk-forward is mixed — worse on the 2025 and 2024-07 splits, better only on 2024-01 — and as an odds term it makes the held-out Brier worse (0.2218 vs 0.2187). 7d change is a board column only.
- Bootstrap (100 resamples of the 128 live tokens): the top 10 holds within a few places of its rank (Steakhouse #1 stays 1–3); the spread widens lower down (#19 moves 18–27). Read the top ranks as a stable ordering, the lower ones as approximate.

Full numbers, tables and provenance are on the dashboard's Method tab and in the build log (`main.ts` prints it; `build-log.json` in the output).

## Run

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

Node 22, standard library only. Two runs write the same bytes. The program writes `board.json`, `data.js`, `dashboard/`, `screenshots/` (4 images, 1440×900) and `dossier.json` (text 39,099 B of the 65,536 B cap, total ~0.97 MB of the 1.5 MB cap).
