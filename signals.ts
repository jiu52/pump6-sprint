// Signal layer: an offline tree ensemble scores each launch, a broad
// market filter scales exposure, and a confirmation tracker checks
// whether recent model opportunities actually worked on this tape.
import { names } from './flow.ts';
import trees from './forest.json' with { type: 'json' };

const col = Object.fromEntries(names.map((name, i) => [name, i]));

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

// Watch each qualifying launch once and read its reserve change 120
// slots later. A coin that goes silent still reports its last depth.
export class Climate {
  pending = [];
  sample = [];

  observe(market) {
    if (market.observed || market.q < 12 || market.buyers.size < 16 ||
        market.slot - market.birth > 600) return;
    market.observed = true;
    this.pending.push({ market, depth: market.q, due: market.slot + 120 });
  }

  multiplier(slot) {
    while (this.pending.length && this.pending[0].due <= slot) {
      const { market, depth } = this.pending.shift();
      const move = (market.q - depth) / (30 + depth);
      this.sample.push({ slot, change: Math.max(-0.18, Math.min(0.25, move)) });
    }
    while (this.sample.length &&
           (this.sample.length > 10 || slot - this.sample[0].slot > 30000)) {
      this.sample.shift();
    }
    const mean = this.sample.reduce((s, x) => s + x.change, 0) /
      (this.sample.length + 2);
    if (mean < -0.045) return 0.42;
    if (mean < -0.014) return 0.73;
    if (mean > 0.025) return 1.23;
    return 1;
  }
}

// The curve-price ratio here is only a proxy for signal quality; it
// never feeds the official PnL calculation.
export class Confirmation {
  pending = [];
  history = [];
  enabled = false;

  watch(market) {
    if (market.tracked) return;
    market.tracked = true;
    this.pending.push({ market, depth: market.q, due: market.slot + 140 });
  }

  update(slot) {
    while (this.pending.length && this.pending[0].due <= slot) {
      const { market, depth } = this.pending.shift();
      const gain = ((30 + market.q) / (30 + depth)) ** 2 * 0.975 - 1;
      this.history.push(Math.min(0.65, Math.max(-0.5, gain)));
    }
    while (this.history.length > 14) this.history.shift();
    const n = this.history.length;
    const mean = this.history.reduce((a, b) => a + b, 0) / (n + 2);
    const winners = this.history.filter(v => v > 0.04).length;
    this.enabled = n >= 5
      ? mean > 0.025
      : n >= 3 && mean > 0.05 && winners >= 2;
  }
}

export const TREND = 2;

// Returns TREND for a trend entry, a positive weight for a fast entry,
// or 0 for no trade.
export function conviction(t, confirmation, gate = confirmation.enabled) {
  const row = t.row;
  const q = t.q;
  const age = row[col.age];
  const fresh = row[col.new30];
  if (q < 12 || q > 72 || age < 3 || age > 1400) return 0;
  const score = forecast(row);

  const reversal = (fresh >= 38 && row[col.offHigh] >= 0.05) ||
    (fresh >= 26 && row[col.move6] <= -0.025);
  const flush = age > 50 && (t.wallets.get(t.creator) || 0) <= 10 &&
    t.before - q >= 3 && q >= 30;
  const strongModel = score >= 0.04 && fresh >= 12 && q >= 22;
  if (age >= 25 && age < 1300 && q >= 18 && score >= -0.06 &&
      (reversal || flush || strongModel)) {
    confirmation.watch(t);
    if (gate) return TREND;
  }

  // Fast setups: shorter holds, smaller caps, no re-entry after exit.
  const burst = q >= 32 && fresh >= 26 && row[col.new6] >= 12;
  const dip = fresh >= 38 && row[col.move6] < -0.025;
  const broad = (burst || dip) && row[col.concentration] < 0.16;
  // Early demand can justify a probe before normal burst depth, with
  // the model vetoing weak early signals.
  const early = age <= 70 && q >= 18 && fresh >= 22 &&
    row[col.new6] >= 12 && score > -0.085;
  if (t.opens || (!broad && !early) || score < -1) return 0;
  if (score >= 0.015) return 1.28;
  if (score >= -0.035) return 0.89;
  return 0.63;
}
