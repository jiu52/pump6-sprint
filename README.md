# Pump6 Sprint

[![Pump.fun 6h Paper Sprint on make.fun](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![Rank](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/jiu52/pump6-sprint/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/leaderboard)
[![Reward](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/jiu52/pump6-sprint/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

A deterministic paper trader for the
[make.fun six-hour replay](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3).
No wallet, no network client, no external services, no runtime
dependencies.

## Run

Node.js 22.18 or later, started as `node main.ts` at the repository
root. The harness speaks `agent-fun/replay/v2` over UTF-8 JSON lines:
the bot reads one hello, answers each batch with exactly one reply
carrying the matching sequence number, and exits on the done message.
Amounts on the wire are decimal strings in lamports or token base
units.

With the [official development kit](https://make.fun/c/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/kit)
unpacked at `../kit`, from the repository root:

```sh
node ../kit/cli/makefun.mjs grade-local --kit ../kit --bot . --driver process --json
node ../kit/cli/makefun.mjs grade-local --kit ../kit --bot . --driver process --stress 10
```

## Decisions

`flow.ts` maintains an event-time view of each curve, sampled after the
last trade of a slot: depth, concentration, the creator's remaining
inventory, net reserve changes, new buyers, sales and activity over 6,
30 and 140 slots. Wallets are counted as they appear in the replay;
there are no stored addresses and no mint-specific rules.

`strategy.ts` enters on a pullback with many new buyers, a short
reversal, or a flush after the creator's inventory has fallen; a
strong forecast with enough depth and buyer growth also qualifies. A
separate short-horizon sleeve buys 0.0105 SOL on rising, newly active
curves while fewer than 23 distinct round trips of at least 0.01 SOL
have closed, normally holding eight slots. The competition requires
20 qualifying coins, drawdown of at most 50%, and positive net PnL
for a prize.

`forest.json` holds 90 shallow regression trees with shrinkage,
trained offline; `flow.ts` exports their input order as `names`. A
split stores the feature index, threshold and both children, and the
leaf sum scores entry quality and sets the position tier. The fit
targets clipped curve-price changes at several horizons after a
two-slot delay, with a downside penalty. Realised paper PnL comes
from the official engine, which models persistent price impact, curve
fees, transaction costs, failures and forced closes.

Training used the public 24-hour development replay plus five settled
public replays from December 1-5, 2026, so the development score is
in-sample; no history from the final window was available. The five
historical kits are [Dec 1 AM](https://make.fun/c/u-eager-stork-76-8871-2-dash-9-hour-solana-373a0877/kit?phase=final),
[Dec 1 PM](https://make.fun/c/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/kit?phase=final),
[Dec 3 AM](https://make.fun/c/u-rapid-coyote-25-6981-pump-fun-sprint-net-61f798ac/kit?phase=final),
[Dec 3 PM](https://make.fun/c/u-you-hi-six-hours-of-pump-fun-best-pnl-wins-122b9c36/kit?phase=final)
and [Dec 5](https://make.fun/c/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/kit?phase=final).
Dates are UTC.

## Risk limits

- Pending buys count against cash and open-position slots; at most
  one outstanding order per mint; buys respect the harness's 1%
  per-batch real-reserve limit.
- Size scales down with drawdown. Every purchase keeps at least 61%
  of peak marked equity in cash, and core entries/adds also keep
  9 SOL in reserve, pending buys included. Past an estimated 35.5%
  drawdown, trading latches off and liquidation is requested.
- Core positions build over at most 55 slots, at most two campaigns
  per coin. Exits trigger after 210 slots, on an estimated 24% loss,
  a 33% fall from the best proceeds-to-cost ratio, or a ratio above
  2.5.
- Slippage limits are 6% for small initial trades and 11% for core
  trades. Exits prioritise liquidation, accept the available price
  and retry; gaps, thin liquidity or failed transactions can carry a
  loss through a stop.

Reference capital is 10 simulated SOL. Performance depends heavily on
which launches occur, and historical replays do not predict a future
rank or return.

## License

[MIT](LICENSE)
