// Event-time feature tracking for one bonding curve. A feature row is
// sampled after the last trade of a slot. Everything is a running count
// over the replay: no stored addresses, no coin-specific rules.

const HORIZONS = [6, 30, 140];
const BLANK = { q: 0, volume: 0, n: 0, buyers: 0, sold: 0, active: 0, whales: 0 };

// Feature order consumed by the regression forest in forest.json.
export const names = [
  'depth', 'age', 'gap', 'offHigh', 'peakAge', 'firstShare', 'freshness',
  'turnover', 'buyerCount', 'holderRatio', 'concentration', 'meanBuy',
  'netBreadth', 'sellerShare', 'impulse', 'burst', 'largeBuys', 'creatorLeft',
  ...HORIZONS.flatMap(h =>
    ['move', 'new', 'out', 'flow', 'slots', 'big', 'tape', 'share']
      .map(kind => kind + h)),
];

export class Flow {
  constructor(event) {
    this.birth = event.slot;
    this.creator = event.creator;
    this.q = 0;              // real quote reserves, in SOL
    this.peak = 0;
    this.peakAt = this.birth;
    this.volume = 0;
    this.sold = 0;
    this.buys = 0;
    this.n = 0;              // trades seen
    this.active = 0;         // slots with at least one trade
    this.whales = 0;         // buys of at least 1 SOL
    this.owners = 0;         // wallets holding a meaningful balance
    this.squares = 0;        // sum of squared balances, for concentration
    this.total = 0;          // summed wallet balances
    this.buyers = new Set();
    this.sellers = new Set();
    this.wallets = new Map();
    this.snapshots = [];
    this.slot = -1;
    this.initial = 0;
    this.first = 0;          // volume from first-time buyers
  }

  trade(event) {
    if (this.slot !== event.slot) {
      this.gap = this.slot < 0 ? 0 : event.slot - this.slot;
      this.before = this.q;
      this.slot = event.slot;
      this.active++;
      this.burst = 0;
    }
    const who = event.user;
    const value = Number(event.quote_amount) / 1e9;
    this.q = Number(event.real_quote_reserves) / 1e9;
    this.available = Number(event.real_quote_reserves);
    if (this.slot === this.birth) this.initial = this.q;
    if (this.q >= this.peak) {
      this.peak = this.q;
      this.peakAt = this.slot;
    }
    this.n++;
    this.burst++;
    this.volume += value;
    if (event.is_buy) {
      this.buys++;
      if (!this.buyers.has(who)) this.first += value;
      this.buyers.add(who);
      if (value >= 1) this.whales++;
    } else {
      this.sold += value;
      this.sellers.add(who);
    }
    // Track balances for concentration; rounding must never drive a
    // holding negative.
    const amount = Number(event.token_amount) / 1e12;
    const prev = this.wallets.get(who) || 0;
    const next = Math.max(0, prev + (event.is_buy ? amount : -amount));
    this.squares += next * next - prev * prev;
    this.total += next - prev;
    this.owners += Number(next > 0.001) - Number(prev > 0.001);
    this.wallets.set(who, next);
  }

  sample() {
    const slot = this.slot;
    const q = this.q;
    const buyerCount = this.buyers.size;
    const buyVolume = this.volume - this.sold;
    const row = [
      q,
      slot - this.birth,
      this.gap,
      (this.peak - q) / (30 + this.peak),
      slot - this.peakAt,
      this.initial / (q + 1),
      this.first / (buyVolume + 0.01),
      this.volume / (q + 1),
      buyerCount,
      this.owners / (buyerCount || 1),
      this.squares / (1 + this.total * this.total),
      buyVolume / (this.buys || 1),
      this.owners / (q + 2),
      this.sellers.size / (buyerCount || 1),
      (q - this.before) / (30 + this.before),
      this.burst,
      this.whales / (this.buys || 1),
      (this.wallets.get(this.creator) || 0) / (this.total + 1),
    ];

    // Differences against the snapshot at each look-back horizon. The
    // tape is walked from newest to oldest, so one cursor serves all
    // three horizons, and stale snapshots are dropped afterwards.
    const tape = this.snapshots;
    let i = tape.length - 1;
    for (const h of HORIZONS) {
      while (i >= 0 && tape[i].slot > slot - h) i--;
      const then = tape[i] || BLANK;
      const turnover = this.volume - then.volume;
      row.push(
        (q - then.q) / (30 + then.q),
        buyerCount - then.buyers,
        this.sold - then.sold,
        turnover,
        this.active - then.active,
        this.whales - then.whales,
        this.n - then.n,
        (q - then.q) / (turnover + 0.05),
      );
    }
    if (i > 0) tape.splice(0, i);
    tape.push({
      slot, q, volume: this.volume, n: this.n, buyers: buyerCount,
      sold: this.sold, active: this.active, whales: this.whales,
    });
    return row;
  }
}
