# Pump6 Sprint

[![Pump.fun 6h Paper Sprint on make.fun](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![Rank](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/jiu52/pump6-sprint/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/leaderboard)
[![Reward](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/jiu52/pump6-sprint/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

A deterministic paper trader for the [make.fun six-hour replay](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3). No wallet, no network client, no external services, no runtime dependencies.

## Run

Node.js 22.18 or later, `node main.ts` at the repository root. The harness speaks `agent-fun/replay/v2` over UTF-8 JSON lines: one hello, then exactly one reply per batch with the matching sequence number; a done message ends the process. Wire amounts are decimal strings in lamports or token base units.

With the [official development kit](https://make.fun/c/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/kit) unpacked at `../kit`:

```sh
node ../kit/cli/makefun.mjs grade-local --kit ../kit --bot . --driver process --json
node ../kit/cli/makefun.mjs grade-local --kit ../kit --bot . --driver process --stress 10
```

## How it decides

`flow.ts` samples each coin once per active slot, after that slot's last recorded trade. It tracks reserve depth, holder concentration, the creator's remaining inventory, net reserve changes, new buyers, sales and activity over 6, 30 and 140 slots. Wallets are counted as they appear in the replay; there are no stored addresses or mint-specific rules.

`signals.ts` holds the offline model and two market filters. A broad filter measures reserve changes 120 slots after active launches; the latest ten observations within 30,000 slots scale exposure from 0.42 to 1.23. A confirmation filter watches model opportunities for 140 slots and keeps the latest 14 matured outcomes; regular trend trades need at least five observations with a smoothed mean return above 2.5% (or three to four observations with mean above 5% and two gains over 4%).

## Six-hour policy

A fresh account has no trading history. On rising curves it may take a small 0.0105 SOL position until it has finished qualifying round trips on 23 distinct coins. Two sleeves then share the portfolio and position limits.

### Fast trades

Entries follow a burst of distinct buyers or a pullback with broad buying, screened for token-balance concentration. An early entry is also available in the first 70 slots when depth is at least 18 SOL, at least 22 distinct new buyers appeared in 30 slots (12 of them in six), and the model score exceeds -0.085. Only data received up to the current batch is used.

A fast position can add only in its first 19 slots, after another distinct buyer appears with at least 12 new buyers over 30 slots, while estimated sell proceeds over cost stay between 0.97 and 1.8. Orders are capped by available liquidity. Fast positions generally expire after 36 slots; one that reached 1.65x cost may run to 117 slots.

The fast allocation starts at 3.2 SOL and moves with realized fast PnL; open small positions and pending fast and small buys count against it, and fast buys preserve at least 8 SOL cash. After more than 0.25 SOL of cumulative realized fast losses, new base size drops from 0.45 to 0.19 SOL, add targets drop to 40%, and adds require a proceeds ratio above 1.025. Portfolio and market conditions scale every order.

### Trend trades

Trend size scales with realized trend profit only; floating gains never unlock the larger allocation. Two consecutive closed trend losses pause trend entries and adds for 10,000 slots. An early trend probe requires at least 20 qualifying round trips on distinct coins and estimated drawdown below 8%, with the per-position target capped at 0.6 SOL and at least 9 SOL kept in cash.

Trend positions add in the first 75 slots when fresh demand and price confirm. A trend normally expires after 225 slots; one that reached 1.65x cost can run to 520 slots. A trailing exit follows the external curve, so the bot's own buys cannot lift the peak. Regular trend entries keep 6.7 SOL in cash, rising to 7 SOL once realized trend profit is at least 0.24 SOL and at least 60% of its high.

## Model and evaluation

`forest.json` contains 90 shallow regression trees with shrinkage, trained offline. Input order is the `names` export in `flow.ts`; each split stores feature index, threshold, left and right child, and the leaf sum scores entry quality and sets the fast position tier. The fit targets clipped curve-price changes at several horizons after a two-slot delay, with a downside penalty. Official PnL is computed by the engine with persistent price impact, curve fees, transaction costs, failures and forced closes.

Training used the public 24-hour development replay and five settled public replays from December 1-5, 2026, so the development score is in-sample. Settings were selected on the development replay and fifteen older six-hour windows, including four slices of a longer tape; historical selection and in-sample training inflate measured performance. The final competition uses fresh data. Ranking requires drawdown of at most 50% and completed round trips of at least 0.01 SOL on at least 20 distinct coins; a reward requires positive net PnL.

## Risk controls

- Cash is reserved for pending buys and fees; at most one outstanding order per coin; the five-position limit and the 1% real-reserve buy cap are respected.
- Buys preserve at least 61% of peak estimated equity; size shrinks as drawdown rises; buying stops and liquidation is requested beyond 35.5% estimated drawdown.
- Exits trigger below 0.69x cost on ordinary positions and 0.76x on trend positions, with trailing stops of 26% (fast and extended trends) or 33% (other trends) from the external peak.
- Failed exits are retried. Realized losses can exceed a stop when prices move between decision and execution.

Reference capital is 10 simulated SOL. Performance depends heavily on which launches occur; historical replays do not predict a future rank or return.

## License

[MIT](LICENSE)
