# Notes

## Bounty facts (from the detail JSON / kit)

- `u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe`, $2 pot, 8 paid
  places (1st $0.64), deadline 2026-12-14T14:30Z, entry fee null (free).
- Harness `pumpfun-replay/v2`: 10 SOL paper, max 5 open positions, max
  order 100 bps of a mint's real SOL reserve per batch, 16 orders/batch,
  no shorts/leverage, 2-slot latency, fees ~95+30 bps curve plus
  base/priority, failed tx 200 bps. Final = 6h of chain data recorded
  after entries close; must finish above hold-cash (> 0 SOL) to be paid.
- Guardrails: round trip ≥ 0.01 SOL on ≥ 20 distinct coins, max drawdown
  ≤ 50%. Entries missing the bar rank below every entry that meets it.
- Dev window in the kit is a 24h sampled window (1,222 mints, 128,058
  events) — four times the final's length, so trade counts there do not
  transfer directly; pacing and the guardrail pace-check are calibrated
  to the 6h final (~54k slots).

## What the dev window taught (grade-local, process driver)

Baselines for scale: hold-cash 0; equal-weight −0.019 SOL (5 coins,
guardrails not met); kit pilot sniper −0.516; pilot reversion −3.20;
pilot momentum −9.60 (drawdown guardrail blown).

My first selective-momentum version (reserve ≥ 2.5 SOL, stake 0.55,
loose exits) lost −0.77 SOL over 104 coins — too many trades, each
paying the fee toll, win rate 23%. Systematic variants showed:

- Very early entries (reserve < 12 SOL, age < 1,800 slots) churn:
  −0.43 to −2.17 SOL depending on looseness. The crowd evidence is not
  yet real and the order cap keeps stakes dust-sized anyway.
- Mature/graduation-only entries (reserve ≥ 35) also lose (−0.97):
  the move is priced in and reversals are violent.
- Tight exits beat loose ones at every entry setting (take-profit
  1.18/1.45, stop 0.90, ~1,500-slot time stop): memecoin momentum
  decays in minutes, and giving a winner room mostly gives it back.
- The sweet spot was mid-life curves: age 300–5,400 slots, reserve
  8–45 SOL, buy-flow share ≥ 78%, paced entries. That took the dev
  result from −0.77 to roughly breakeven.
- Bigger stakes on that filtered set (0.35 SOL target, pyramiding
  winners to 0.7 SOL cost) improved dev PnL further (−0.037 → −0.014
  at fixed settings) because the filtered set's per-trade expectancy
  is close to zero and the winners need size to matter; drawdown
  stayed ~1.4%, far inside the 50% bar.

## Final configuration

As in `strategy.ts` PARAMS. One deliberate trade-off: the guardrail
pace-check relaxes entry filters when distinct mints fall behind the
pace a 6h window needs. On the 24h dev window that relaxation costs a
little (final dev grade −0.0249 SOL vs −0.0144 without it at the same
stake), but in the 6h final, missing the 20-coin bar ranks below every
entry that meets it, so insurance is worth more than the dev points.

## Final local grade

```
node cli/makefun.mjs grade-local --kit . \
  --bot ~/workspace/makefun/pump-fun-paper-sprint-6h-upload \
  --driver process --worktree
net PnL   -0.024867497 SOL (90% interval -0.168943685 .. 0.127677193)
trading   81 fills over 32 coins, 32 round trips, win rate 0.343750000,
          max drawdown 0.013995235, 1 rejected, 2 failed
fees      0.065152411 SOL curve + 0.008715000 SOL tx
guardrails met (32 coins with a round trip >= 0.01 SOL, drawdown ok)
action_log_sha256 0b1634f29e79c2a25ca0fc58de034cc1f25e7e8f536dfc82274bad39de96e05c
L1 regrade reproduced byte for byte
```

Stress copies: `--stress 5 --stress-jobs 5` was attempted and OOM-killed on this VM before producing results; not retried in parallel.

Determinism: the grader itself runs the bot twice and the regrade
reproduced byte for byte; the strategy reads no clock, environment or
randomness. Docker driver was unavailable on this machine (no docker),
so the process driver was used; the kit notes this changes
result_sha256 (node version), not the score.

Honest expectation: dev expectancy is approximately zero with a wide
interval; the entry is built to (a) always meet the guardrails,
(b) keep drawdown tiny, and (c) give the filtered winners enough size
that a good 6h window finishes above hold-cash, which is the paid bar.
