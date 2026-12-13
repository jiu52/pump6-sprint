// Portfolio layer: position sizing, staged adds, trailing exits and
// drawdown controls for the six-hour replay. Deterministic, no wallet,
// no network, no runtime dependencies.
import { Flow, names } from './flow.ts';
import { Climate, Confirmation, TREND, conviction } from './signals.ts';

const SOL = 1_000_000_000;
const MIN_ORDER = 10_000_000;
const col = Object.fromEntries(names.map((name, i) => [name, i]));

// Realized proceeds are tracked per sleeve. Only a completed trend
// trade can unlock the larger trend allocation; floating gains never
// fund the fast budget.
export class Allocation {
  trend = 0;
  peak = 0;
  losses = 0;
  resume = 0;
  fast = 0;

  close(weight, change, slot) {
    if (weight === TREND) {
      this.trend += change;
      this.peak = Math.max(this.peak, this.trend);
      this.losses = change < 0 ? this.losses + 1 : 0;
      if (this.losses >= 2) {
        this.resume = slot + 10_000;
        this.losses = 0;
      }
    } else if (weight) {
      this.fast += change;
    }
  }

  get strong() {
    return this.trend >= 0.24 && this.trend >= 0.6 * this.peak;
  }

  get fastLimit() {
    return SOL * Math.max(0, 3.2 + this.fast);
  }
}

class Market extends Flow {
  constructor(event) {
    super(event);
    this.mint = event.mint;
    this.offset = 0;
    this.closed = -Infinity;
    this.entry = null;
    this.opens = 0;
    this.paid = 0;
    this.core = false;
    this.exit = false;
    this.done = false;
    this.best = 1;
    this.weight = 0;
    this.net = 0;
  }

  fill(fill, request, slot) {
    this.net -= Number(fill.tx_fee_lamports || 0);
    if (fill.status !== 'filled') return;
    if (fill.side === 'buy') {
      if (this.entry === null) {
        this.entry = fill.slot;
        this.best = 1;
      }
      this.net -= Number(fill.quote_lamports);
      this.paid += Number(fill.quote_lamports);
      // Curve flows excluding fees survive a close, so later entries
      // see the reserve net of our own earlier impact.
      this.offset += Number(fill.quote_lamports) - Number(fill.fee_lamports);
      if (request?.weight && !this.core) {
        this.core = true;
        this.startQ = this.q;
        this.top = this.q;
        this.lastAdd = fill.slot;
        this.addBuyers = this.buyers.size;
        this.adds = 0;
        this.weight = request.weight;
        this.opens += 1;
        this.entry = fill.slot;
      } else if (this.core) {
        this.lastAdd = fill.slot;
        this.addBuyers = this.buyers.size;
        this.adds += 1;
      }
    } else {
      this.net += Number(fill.quote_lamports);
      this.offset -= Number(fill.quote_lamports) + Number(fill.fee_lamports);
      this.closed = slot;
    }
  }

  flat() {
    this.entry = null;
    this.core = false;
    this.exit = false;
    this.net = 0;
    this.paid = 0;
  }

  value(position, mark, fee) {
    // Executable proceeds include our own curve impact on the way out.
    const tokens = Number(position.token_amount);
    const vt = Number(mark.virtual_token_reserves);
    const vq = Number(mark.virtual_quote_reserves);
    this.cost = Number(position.cost_lamports);
    this.reserve = Number(mark.real_quote_reserves);
    const gross = Math.min(this.reserve, Math.floor(vq * (tokens / (vt + tokens))));
    const net = Math.max(0,
      gross - Math.ceil(gross * 0.0095) - Math.ceil(gross * 0.003) - fee);
    this.ratio = net / (this.cost + fee);
    this.best = Math.max(this.best, this.ratio);
    return net;
  }
}

// With thin quoted liquidity a full sale can exceed the real reserve;
// cap the token amount by inverting the constant-product sell formula.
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
  const fee = Number(hello.fees.base_fee_lamports) +
    Number(hello.fees.priority_fee_lamports);
  const markets = new Map();
  const pending = new Map();
  const finished = new Set();
  const climate = new Climate();
  const confirmation = new Confirmation();
  const allocation = new Allocation();
  let high = Number(hello.capital.lamports);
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
      const t = markets.get(fill.mint);
      const request = pending.get(fill.mint);
      if (request?.id === fill.client_id) pending.delete(fill.mint);
      t.fill(fill, request, slot);
      if (fill.status === 'filled' && fill.side === 'sell' && !held.has(fill.mint)) {
        if (t.paid >= MIN_ORDER) finished.add(fill.mint);
        if (t.core) allocation.close(t.weight, t.net / SOL, slot);
        t.flat();
      }
    }

    for (const mint of active) {
      const t = markets.get(mint);
      t.row = t.sample();
      climate.observe(t);
    }
    confirmation.update(slot);
    const heat = climate.multiplier(slot);

    let cash = Number(account.cash_lamports);
    let equity = cash;
    let free = caps.max_open_positions - held.size;
    for (const [mint, order] of pending) {
      cash -= order.buy + fee;
      if (order.buy && !held.has(mint)) free -= 1;
    }
    for (const [mint, position] of held) {
      equity += markets.get(mint).value(position, marks.get(mint), fee);
    }
    high = Math.max(high, equity);
    const loss = 1 - equity / high;
    if (loss > 0.355) halted = true;
    const risk = Math.max(0.10, 1 - 2.6 * loss) * Math.min(4, high / (10 * SOL));
    const probing = confirmation.history.length < 5;
    const gate = confirmation.enabled && slot >= allocation.resume &&
      (!probing || (finished.size >= 20 && loss < 0.08));
    // The fast sleeve protects its cash floor, including cash already
    // earmarked for other buys. After realized fast losses it sizes
    // down and demands a profitable exit quote before adding.
    const cautious = allocation.fast < -0.25;
    const floor = allocation.strong ? 7 : 6.7;
    const earned = Math.max(0, allocation.trend);
    const confidence = Math.min(1, 0.08 + earned * 0.9);
    // Outstanding buys count as deployed; a pending sell frees no
    // cash until it actually fills.
    let deployed = 0;
    for (const [mint, position] of held) {
      if (markets.get(mint).weight !== TREND) deployed += Number(position.cost_lamports);
    }
    for (const order of pending.values()) {
      if (order.weight !== TREND) deployed += order.buy;
    }

    const orders = [];
    function submit(t, amount, weight, slippage, sell = false) {
      const mint = t.mint;
      if (orders.length >= caps.max_orders_per_batch || pending.has(mint)) return;
      if (!sell) {
        const reserve = held.has(mint) ? t.reserve : Math.max(0, t.available + t.offset);
        const cap = Math.floor(reserve * caps.max_order_bps_of_real_reserve / 10000);
        const fast = weight && weight !== TREND;
        if (fast) amount = Math.min(amount, allocation.fastLimit - deployed);
        const reserveSOL = fast ? 8 : weight ? (probing ? 9 : floor) : 0;
        const keep = Math.max(high * 0.61, reserveSOL * SOL);
        amount = Math.floor(Math.min(amount, cap, cash - fee - keep));
        if (amount < MIN_ORDER || (!held.has(mint) && free <= 0)) return;
        if (fast) deployed += amount;
        if (!held.has(mint)) free -= 1;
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

    // Adds wait for fresh demand to confirm the first order. The
    // trailing peak follows the external curve, so our own buys
    // cannot lift it.
    const budget = 4.5 * SOL * risk * heat * (cautious ? 0.4 : 1);
    for (const [mint, position] of held) {
      const t = markets.get(mint);
      if (t.done || pending.has(mint)) continue;
      const age = slot - t.entry;
      if (t.core) t.top = Math.max(t.top, t.q);
      const running = t.core && t.best >= 1.65;
      const trend = t.core && t.weight === TREND;
      const maxAge = trend ? (running ? 520 : 225) : running ? 117 : (t.core ? 36 : 8);
      const trail = trend ? (running ? 0.74 : 0.67) : 0.74;
      const retreat = t.core ? ((30 + t.q) / (30 + t.top)) ** 2 : 1;
      if (halted || t.exit || age >= maxAge ||
          t.ratio < (trend ? 0.76 : 0.69) || retreat < trail ||
          t.ratio > 3.7 || (running && age >= 40 && slot - t.slot > 60)) {
        t.exit = true;
        submit(t, liquidAmount(position, marks.get(mint)), 0, 10000, true);
      } else if (trend) {
        const fresh = t.row[col.new30];
        const activeFlow = slot - t.slot <= 4 && fresh >= 6;
        const confirmed = t.row[col.new6] >= 1 ||
          (t.row[col.move6] >= 0 && fresh >= 10) || t.q > t.startQ * 1.065;
        if (gate && activeFlow && confirmed && age < 75 &&
            t.ratio > 0.91 && t.ratio < 1.32 && t.q >= 14) {
          const scale = t.adds === 0 || t.ratio >= 0.98 ? 1 : 0.42;
          const target = (allocation.strong ? 12 : 3) * confidence *
            SOL * risk * heat * (running ? 1.25 : 1) * scale;
          const ceiling = probing ? Math.min(target, 0.6 * SOL) : target;
          submit(t, ceiling - t.cost, TREND, 1100);
        }
      } else if (t.core && active.has(mint) && age < 19 &&
                 slot - t.lastAdd >= 1 &&
                 t.ratio > (cautious ? 1.025 : 0.97) && t.ratio < 1.8 &&
                 t.q >= 12 && t.buyers.size > t.addBuyers &&
                 t.row[col.new30] >= 12) {
        submit(t, budget * t.weight - t.cost, t.weight, 1000);
      }
    }

    for (const mint of active) {
      const t = markets.get(mint);
      if (t.done || halted || pending.has(mint) || t.core || t.exit ||
          t.opens >= 3 || slot - t.closed < 3) continue;
      const weight = conviction(t, confirmation, gate);
      if (weight === TREND) {
        const probe = 0.6 * Math.min(1, 3 * confidence) * SOL * risk * heat;
        submit(t, probing ? Math.min(probe, 0.6 * SOL) : probe, TREND, 1100);
      } else if (weight) {
        const initial = (cautious ? 0.19 : 0.45) * SOL * weight * heat * risk;
        submit(t, Math.min(initial, budget * weight), weight, 980);
      } else if (finished.size < 23 && !held.has(mint) && !finished.has(mint) &&
                 t.q >= 4 && t.q < 20 && t.buyers.size >= 3 &&
                 t.q > t.before && slot - t.birth < 500) {
        // Small qualifying round trips on rising curves until enough
        // distinct coins are finished.
        submit(t, 10_500_000, 0, 600);
      }
    }

    return orders;
  };
}
