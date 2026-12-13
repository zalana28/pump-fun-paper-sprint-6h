# Pump.fun Paper Sprint: Sharpest 6h Trader Wins

[![make.fun bounty](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/zalana28/pump-fun-paper-sprint-6h/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/zalana28/pump-fun-paper-sprint-6h/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)

A selective crowd-momentum paper-trading bot for the make.fun
[pumpfun-replay/v2](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
harness: 10 SOL of paper money, pump.fun bonding-curve mints replayed from
chain data recorded after entries close, ranked on net PnL after fees.
Nothing here trades real funds or signs anything.

## Strategy

Only pay the ~1.25% round-trip fee toll when a curve already shows a broad
crowd pushing it up, and only once the curve has enough real SOL behind it
that the harness's 1%-of-reserve order cap allows a meaningful stake:

- **Entry evidence** — real SOL reserve in an 8–45 SOL band, coin age
  300–5,400 slots, at least 8 distinct buyers, slot-decayed buy flow at
  least 78% of total flow, no single buyer dominating, creator not dumping,
  price up versus its first print and over the last ~250 slots but not
  parabolic, and close to its peak. Candidates are scored and paced
  (one new entry per 1,200 slots) so a 6h sprint takes ~30 trades, not 300.
- **Sizing** — 0.35 SOL target stake, capped by the harness order cap;
  winners that keep attracting SOL are pyramided (adds while value/cost
  ≥ 1.12 and the entry evidence still holds, total cost ≤ 0.7 SOL).
- **Exits** — hard stop at value/cost 0.90, staged take-profits at 1.18 and
  1.45 (half each), a trailing stop armed at 1.12 that exits on a fall to
  88% of peak ratio, momentum-fade and stale-curve exits, and time stops.
- **Guardrails** — a pace check against the 20-distinct-mints bar gradually
  widens the entry filter if distinct mints fall behind, and an equity
  brake stops new entries below 72% of peak equity (drawdown bar is 50%).

The bot is deterministic: it reads only the hello/batch stream — no clock,
no randomness, no network — so the two grading executions agree.

## Layout

- `main.ts` — entrypoint the grader runs (`node /bot/main.ts`)
- `strategy.ts` — the strategy
- `vendor/makefun-bot.ts` — the kit's SDK shim, vendored byte for byte
- `NOTES.md` — rationale and local grade results

## Local grade (dev window)

`grade-local --driver process --worktree`: net PnL **−0.0249 SOL** over
81 fills / 32 coins / 32 round trips, win rate 34.4%, max drawdown 1.40%,
guardrails met, regrade reproduced byte for byte. The dev window is a
24h sample; the final is a fresh 6h window, so this is a sanity check,
not a forecast. See `NOTES.md` for the tuning path.

MIT licensed.
