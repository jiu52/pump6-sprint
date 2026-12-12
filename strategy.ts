import { Flow, names } from './flow.ts';
import trees from './forest.json' with { type: 'json' };

const SOL = 1_000_000_000;
const MIN_ORDER = 10_000_000;   // 0.01 SOL, the smallest qualifying trade
const FEATURE = Object.fromEntries(names.map((name, i) => [name, i]));

// A branch node is [feature index, left-branch upper bound, left, right];
// a leaf is a number and already includes shrinkage. Only slots that have
// completed are ever evaluated.
function forecast(row) {
  let total = 0;
  for (let node of trees) {
    while (typeof node !== 'number') {
      node = node[row[node[0]] <= node[1] ? 2 : 3];
    }
    total += node;
  }
  return total;
}

// Entry conviction as a position weight, or 0 for no trade. A setup must
// look like a pullback with fresh buyers, a short reversal, or a flush
// after the creator has mostly exited; a strong forecast with enough
// depth and buyer growth also qualifies.
function conviction(market, row) {
  const age = row[FEATURE.age];
  if (market.q < 18 || market.q > 79 || age < 25 || age >= 1300) return 0;
  const freshBuyers = row[FEATURE.new30];
  const pullback = freshBuyers >= 38 && row[FEATURE.offHigh] >= 0.05;
  const reversal = freshBuyers >= 26 && row[FEATURE.move6] <= -0.025;
  const creatorLeft = market.wallets.get(market.creator) || 0;
  const flush = market.q >= 30 && age >= 50
    && market.before - market.q >= 3 && creatorLeft <= 10;
  const score = forecast(row);
  if (score < -0.06) return 0;
  const forecastEntry = score >= 0.04 && freshBuyers >= 12 && market.q >= 22;
  if (!(pullback || reversal || flush || forecastEntry)) return 0;
  if (score >= 0.02) return 1.36;
  if (score >= -0.01) return 0.96;
  if (score >= -0.035) return 0.62;
  return 0.37;
}

class Market extends Flow {
  constructor(event) {
    super(event);
    this.mint = event.mint;
    this.offset = 0;        // own net curve flow, excluding fees
    this.closed = -Infinity;
    this.entry = null;
    this.opens = 0;         // core campaigns started
    this.paid = 0;
    this.core = false;
    this.exit = false;
    this.done = false;
    this.best = 1;          // best proceeds-to-cost ratio seen
    this.weight = 0;
  }

  fill(fill, request, slot) {
    if (fill.status !== 'filled') return;
    if (fill.side === 'buy') {
      if (this.entry === null) {
        this.entry = fill.slot;
        this.best = 1;
      }
      this.paid += Number(fill.quote_lamports);
      // Closing clears the token position but the cumulative change our
      // trades made to curve SOL survives; keep tracking it fee-free.
      this.offset += Number(fill.quote_lamports) - Number(fill.fee_lamports);
      if (request?.weight && !this.core) {
        this.core = true;
        this.weight = request.weight;
        this.opens++;
        this.entry = fill.slot;
      }
    } else {
      this.offset -= Number(fill.quote_lamports) + Number(fill.fee_lamports);
      this.closed = slot;
    }
  }

  flat() {
    this.entry = null;
    this.core = false;
    this.exit = false;
    this.paid = 0;
  }

  // Executable proceeds of selling the whole position now, including our
  // own price impact on the curve and both fee layers.
  value(position, mark, fee) {
    const tokens = Number(position.token_amount);
    const virtualTokens = Number(mark.virtual_token_reserves);
    const virtualQuote = Number(mark.virtual_quote_reserves);
    this.cost = Number(position.cost_lamports);
    this.reserve = Number(mark.real_quote_reserves);
    const gross = Math.min(
      this.reserve,
      Math.floor(virtualQuote * (tokens / (virtualTokens + tokens))),
    );
    const net = Math.max(
      0,
      gross - Math.ceil(gross * 0.0095) - Math.ceil(gross * 0.003) - fee,
    );
    this.ratio = net / (this.cost + fee);
    this.best = Math.max(this.best, this.ratio);
    return net;
  }
}

// On a thin curve a full sale can promise more than the real reserve
// holds; cap the token amount by inverting the constant-product formula.
function liquidAmount(position, mark) {
  const real = BigInt(mark.real_quote_reserves);
  const spread = BigInt(mark.virtual_quote_reserves) - real;
  if (spread <= 0n) return position.token_amount;
  const affordable = real * BigInt(mark.virtual_token_reserves) / spread;
  return affordable < BigInt(position.token_amount)
    ? affordable.toString()
    : position.token_amount;
}

export function createStrategy(hello) {
  const caps = hello.caps;
  const fee = Number(hello.fees.base_fee_lamports)
    + Number(hello.fees.priority_fee_lamports);
  const markets = new Map();
  const pending = new Map();
  const finished = new Set();   // coins with a closed qualifying round trip
  let peakEquity = Number(hello.capital.lamports);
  let halted = false;
  let sequence = 0;

  return batch => {
    const { slot, account } = batch;
    const held = new Map(account.positions.map(p => [p.mint, p]));
    const marks = new Map(batch.marks.map(m => [m.mint, m]));
    const active = new Set();

    for (const event of batch.events) {
      if (event.event === 'CreateEvent') {
        markets.set(event.mint, new Market(event));
      } else if (event.event === 'TradeEvent') {
        markets.get(event.mint).trade(event);
        active.add(event.mint);
      } else if (event.event === 'CompleteEvent') {
        markets.get(event.mint).done = true;
      }
    }

    for (const fill of batch.fills) {
      const market = markets.get(fill.mint);
      const request = pending.get(fill.mint);
      if (request?.id === fill.client_id) pending.delete(fill.mint);
      market.fill(fill, request, slot);
      if (fill.status === 'filled' && fill.side === 'sell'
          && !held.has(fill.mint)) {
        if (market.paid >= MIN_ORDER) finished.add(fill.mint);
        market.flat();
      }
    }

    // Pending buys count against both cash and open-position slots.
    let cash = Number(account.cash_lamports);
    let equity = cash;
    let freeSlots = caps.max_open_positions - held.size;
    for (const [mint, order] of pending) {
      cash -= order.buy + fee;
      if (order.buy && !held.has(mint)) freeSlots--;
    }
    for (const [mint, position] of held) {
      equity += markets.get(mint).value(position, marks.get(mint), fee);
    }
    peakEquity = Math.max(peakEquity, equity);
    const drawdown = 1 - equity / peakEquity;
    if (drawdown > 0.355) halted = true;
    const risk = Math.max(0.10, 1 - 2.6 * drawdown)
      * Math.min(1.8, peakEquity / (10 * SOL));

    const orders = [];
    // At most one outstanding request per mint; a failed exit stays armed
    // and is retried on a later batch.
    function submit(market, amount, weight, slippage, sell = false) {
      const mint = market.mint;
      if (orders.length >= caps.max_orders_per_batch || pending.has(mint)) {
        return;
      }
      if (!sell) {
        const reserve = held.has(mint)
          ? market.reserve
          : Math.max(0, market.available + market.offset);
        const cap = Math.floor(
          reserve * caps.max_order_bps_of_real_reserve / 10000);
        // Always keep 61% of peak equity in cash; core trades also keep
        // a 9 SOL reserve untouched.
        const keep = Math.max(peakEquity * 0.61, weight ? 9 * SOL : 0);
        amount = Math.floor(Math.min(amount, cap, cash - fee - keep));
        if (amount < MIN_ORDER || (!held.has(mint) && freeSlots <= 0)) return;
        if (!held.has(mint)) freeSlots--;
        cash -= amount + fee;
      } else if (amount === '0' || cash < fee) {
        return;
      }
      const id = 'o' + (++sequence);
      orders.push({
        side: sell ? 'sell' : 'buy',
        mint,
        client_id: id,
        max_slippage_bps: slippage,
        [sell ? 'token_amount' : 'quote_lamports']: String(amount),
      });
      pending.set(mint, { id, buy: sell ? 0 : amount, weight });
    }

    const budget = 3.6 * SOL * risk;

    // Manage open positions first: exits before entries.
    for (const [mint, position] of held) {
      const market = markets.get(mint);
      if (market.done || pending.has(mint)) continue;
      const age = slot - market.entry;
      const timeUp = age >= (market.core ? 210 : 8);
      const stopped = market.ratio < 0.76
        || market.ratio < market.best * 0.67
        || market.ratio > 2.5;
      if (halted || market.exit || timeUp || stopped) {
        market.exit = true;
        submit(market, liquidAmount(position, marks.get(mint)), 0, 10000, true);
      } else if (market.core && age < 55 && market.ratio > 0.9
          && market.ratio < 1.32 && market.q > 14.4) {
        // Build the core position up to its target weight early on.
        submit(market, budget * market.weight - market.cost,
          market.weight, 1100);
      }
    }

    // Then look for entries among coins that traded this slot.
    for (const mint of active) {
      const market = markets.get(mint);
      if (market.done) continue;
      const row = market.sample();
      if (halted || pending.has(mint) || market.core || market.exit
          || market.opens >= 2 || slot - market.closed < 3) {
        continue;
      }
      const weight = conviction(market, row);
      if (weight) {
        submit(market, budget * weight, weight, 1100);
      } else if (finished.size < 23 && !held.has(mint)
          && !finished.has(mint)
          && market.q >= 4 && market.q < 20 && market.buyers.size >= 3
          && market.q > market.before && slot - market.birth < 500) {
        // Small short-horizon sleeve: a rising, newly active curve, held
        // for a handful of slots, until enough coins have qualified.
        submit(market, 10_500_000, 0, 600);
      }
    }
    return orders;
  };
}
