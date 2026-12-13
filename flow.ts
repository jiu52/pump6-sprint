// Per-coin event-time state. A feature row is sampled once per active
// slot, after that slot's last recorded trade. Only running aggregates
// are kept; no addresses or mint identifiers are stored as rules.

const WINDOWS = [6, 30, 140];
const ZERO = { q: 0, volume: 0, n: 0, buyers: 0, sold: 0, active: 0, whales: 0 };

export const names = [
  'depth', 'age', 'gap', 'offHigh', 'peakAge', 'firstShare', 'freshness',
  'turnover', 'buyerCount', 'holderRatio', 'concentration', 'meanBuy',
  'netBreadth', 'sellerShare', 'impulse', 'burst', 'largeBuys', 'creatorLeft',
  ...WINDOWS.flatMap(w =>
    ['move', 'new', 'out', 'flow', 'slots', 'big', 'tape', 'share'].map(k => k + w)),
];

export class Flow {
  constructor(event) {
    this.birth = event.slot;
    this.creator = event.creator;
    this.q = 0;
    this.peak = 0;
    this.peakAt = this.birth;
    this.volume = 0;
    this.sold = 0;
    this.buys = 0;
    this.n = 0;
    this.active = 0;
    this.whales = 0;
    this.owners = 0;
    this.squares = 0;
    this.total = 0;
    this.buyers = new Set();
    this.sellers = new Set();
    this.wallets = new Map();
    this.snapshots = [];
    this.slot = -1;
    this.gap = 0;
    this.before = 0;
    this.burst = 0;
    this.initial = 0;
    this.first = 0;
    this.available = 0;
  }

  trade(event) {
    if (this.slot !== event.slot) {
      this.gap = this.slot < 0 ? 0 : event.slot - this.slot;
      this.before = this.q;
      this.slot = event.slot;
      this.active += 1;
      this.burst = 0;
    }
    const value = Number(event.quote_amount) / 1e9;
    this.q = Number(event.real_quote_reserves) / 1e9;
    this.available = Number(event.real_quote_reserves);
    if (this.slot === this.birth) this.initial = this.q;
    if (this.q >= this.peak) {
      this.peak = this.q;
      this.peakAt = this.slot;
    }
    this.n += 1;
    this.burst += 1;
    this.volume += value;
    if (event.is_buy) {
      this.buys += 1;
      if (!this.buyers.has(event.user)) this.first += value;
      this.buyers.add(event.user);
      if (value >= 1) this.whales += 1;
    } else {
      this.sold += value;
      this.sellers.add(event.user);
    }
    // Track token-balance concentration; clamp at zero so rounding in
    // the replay can never create a negative holding.
    const amount = Number(event.token_amount) / 1e12;
    const prev = this.wallets.get(event.user) || 0;
    const next = Math.max(0, prev + (event.is_buy ? amount : -amount));
    this.squares += next * next - prev * prev;
    this.total += next - prev;
    this.owners += Number(next > 0.001) - Number(prev > 0.001);
    this.wallets.set(event.user, next);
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
    const tape = this.snapshots;
    let i = tape.length - 1;
    for (const w of WINDOWS) {
      while (i >= 0 && tape[i].slot > slot - w) i -= 1;
      const old = tape[i] || ZERO;
      const turnover = this.volume - old.volume;
      row.push(
        (q - old.q) / (30 + old.q),
        buyerCount - old.buyers,
        this.sold - old.sold,
        turnover,
        this.active - old.active,
        this.whales - old.whales,
        this.n - old.n,
        (q - old.q) / (turnover + 0.05),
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
