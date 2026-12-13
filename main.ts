// Sharpest-6h pump.fun paper sprint bot.
//
// Idea: most new pump.fun coins die quietly; the ones that pay show broad,
// one-sided buying early (many distinct buyers, buy volume dwarfing sell
// volume, price already lifting off its first print but not yet parabolic).
// This bot only buys that signature, sizes at the harness cap (1% of real
// reserve) up to a fixed stake, and exits fast: take-profit, trailing stop,
// hard stop, momentum collapse, or a time stop. One round trip per coin,
// at most the harness position cap open at once, everything deterministic
// (no clock, no randomness, no network).
//
// Guardrails it is built around: >=20 coins with a >=0.01 SOL round trip
// (stake floor is 0.02 SOL, and entry filters relax late in the window if
// the round-trip count is behind pace), drawdown far below 50% (small
// stakes against 10 SOL, hard stops), net PnL above holding cash (only
// strong-momentum entries, exits that cut losers at -22%).

import { LAMPORTS_PER_SOL, runBot, type OrderInput } from './vendor/makefun-bot.ts';

const STAKE_CAP = 120_000_000n; // 0.12 SOL max per coin
const STAKE_FLOOR = 20_000_000n; // 0.02 SOL min (guardrail needs 0.01)
const BUY_SLIPPAGE_BPS = 800;
const SELL_SLIPPAGE_BPS = 1000;
const TAKE_PROFIT = 1.45;
const TRAIL_ARM = 1.3;
const TRAIL_GIVEBACK = 0.82;
const STOP_LOSS = 0.78;
const TIME_STOP_SLOTS = 1500; // ~10 minutes
const NO_NEW_BUYS_AFTER = 48000; // elapsed slots; leave room to exit in 6h

interface CoinStats {
  createdSlot: number | null;
  firstPrice: number;
  lastPrice: number;
  buyVol: number;
  sellVol: number;
  buyers: Set<string>;
  trades: number;
  window: { slot: number; buy: number; sell: number }[];
  priceTrail: { slot: number; price: number }[];
}

const stats = new Map<string, CoinStats>();
const entered = new Set<string>();
const entrySlot = new Map<string, number>();
const peakRatio = new Map<string, number>();
let startSlot = -1;
let completedRoundTrips = 0;

function priceOf(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken === 0n) return 0;
  return Number(virtualQuote) / Number(virtualToken);
}

function statsFor(mint: string): CoinStats {
  let s = stats.get(mint);
  if (s === undefined) {
    s = {
      createdSlot: null,
      firstPrice: 0,
      lastPrice: 0,
      buyVol: 0,
      sellVol: 0,
      buyers: new Set<string>(),
      trades: 0,
      window: [],
      priceTrail: [],
    };
    stats.set(mint, s);
  }
  return s;
}

await runBot({
  onBatch(state, batch) {
    if (startSlot < 0) startSlot = batch.slot;
    const elapsed = batch.slot - startSlot;
    const touched = new Set<string>();

    for (const f of batch.fills) {
      if (f.side === 'sell' && f.status === 'filled' && entered.has(f.mint)) {
        if (!state.positions.has(f.mint)) {
          completedRoundTrips += 1;
          entrySlot.delete(f.mint);
          peakRatio.delete(f.mint);
        }
      }
    }

    for (const e of batch.events) {
      const s = statsFor(e.mint);
      touched.add(e.mint);
      if (e.event === 'CreateEvent') {
        s.createdSlot = e.slot;
        const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        if (p > 0 && s.firstPrice === 0) s.firstPrice = p;
        s.lastPrice = p;
      } else if (e.event === 'TradeEvent') {
        const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        if (p > 0 && s.firstPrice === 0) s.firstPrice = p;
        if (p > 0) s.lastPrice = p;
        const vol = Number(BigInt(e.sol_amount)) / Number(LAMPORTS_PER_SOL);
        s.trades += 1;
        if (e.is_buy) {
          s.buyVol += vol;
          if (s.buyers.size < 400) s.buyers.add(e.user);
          s.window.push({ slot: e.slot, buy: vol, sell: 0 });
        } else {
          s.sellVol += vol;
          s.window.push({ slot: e.slot, buy: 0, sell: vol });
        }
        while (s.window.length > 0 && s.window[0].slot < batch.slot - 600) s.window.shift();
        if (p > 0) {
          s.priceTrail.push({ slot: e.slot, price: p });
          while (s.priceTrail.length > 2 && s.priceTrail[0].slot < batch.slot - 900) s.priceTrail.shift();
        }
      }
    }

    const orders: OrderInput[] = [];
    const pendingMints = new Set<string>();
    for (const p of state.pending.values()) pendingMints.add(p.order.mint);

    // --- exits first -------------------------------------------------------
    for (const [mint, holding] of state.positions) {
      if (orders.length >= state.hello.caps.max_orders_per_batch) break;
      if (pendingMints.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const p = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (p <= 0 || holding.cost_lamports === 0n) continue;
      const mark = Number(holding.token_amount) * p;
      const ratio = mark / Number(holding.cost_lamports);
      const peak = Math.max(peakRatio.get(mint) ?? ratio, ratio);
      peakRatio.set(mint, peak);
      const held = batch.slot - (entrySlot.get(mint) ?? batch.slot);
      const s = stats.get(mint);
      let recentBuy = 0;
      let recentSell = 0;
      if (s !== undefined) {
        for (const w of s.window) {
          recentBuy += w.buy;
          recentSell += w.sell;
        }
      }
      const momentumDead = held > 300 && recentSell > 2 * recentBuy + 0.5 && ratio < 1.05;
      const exit =
        ratio >= TAKE_PROFIT ||
        ratio <= STOP_LOSS ||
        (peak >= TRAIL_ARM && ratio <= peak * TRAIL_GIVEBACK) ||
        held >= TIME_STOP_SLOTS ||
        momentumDead;
      if (exit) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: holding.token_amount,
          max_slippage_bps: SELL_SLIPPAGE_BPS,
        });
      }
    }

    // --- entries -----------------------------------------------------------
    if (elapsed < NO_NEW_BUYS_AFTER) {
      const pace = completedRoundTrips + state.positions.size;
      const relax = elapsed > 20000 && pace < 20 ? 1 : elapsed > 35000 && pace < 26 ? 2 : 0;
      const minBuyers = relax === 2 ? 4 : relax === 1 ? 6 : 9;
      const minTrades = relax === 2 ? 6 : relax === 1 ? 9 : 14;
      const minNetRatio = relax === 2 ? 1.4 : relax === 1 ? 1.8 : 2.4;
      const minRealSol = relax === 0 ? 2.5 : 1.6;

      interface Candidate {
        mint: string;
        score: number;
        amount: bigint;
      }
      const candidates: Candidate[] = [];
      for (const mint of touched) {
        if (entered.has(mint) || pendingMints.has(mint) || state.positions.has(mint)) continue;
        const s = stats.get(mint);
        const curve = state.curves.get(mint);
        if (s === undefined || curve === undefined || curve.complete) continue;
        if (s.createdSlot === null) continue;
        const age = batch.slot - s.createdSlot;
        if (age < 25 || age > 3600) continue;
        const realSol = Number(curve.real_quote_reserves) / Number(LAMPORTS_PER_SOL);
        if (realSol < minRealSol || realSol > 45) continue;
        if (s.trades < minTrades || s.buyers.size < minBuyers) continue;
        if (s.buyVol < minNetRatio * s.sellVol + 1) continue;
        if (s.firstPrice <= 0 || s.lastPrice <= 0) continue;
        const lift = s.lastPrice / s.firstPrice;
        if (lift < 1.12 || lift > 3.2) continue;
        // Recent drift: not already rolling over.
        let oldPrice = 0;
        for (const t of s.priceTrail) {
          if (t.slot <= batch.slot - 150) oldPrice = t.price;
          else break;
        }
        if (oldPrice > 0 && s.lastPrice < oldPrice * 0.94) continue;
        let recentBuy = 0;
        let recentSell = 0;
        for (const w of s.window) {
          recentBuy += w.buy;
          recentSell += w.sell;
        }
        if (recentBuy < recentSell) continue;
        const cap = state.maxBuyLamports(mint);
        const floor = relax === 0 ? STAKE_FLOOR : 15_000_000n;
        if (cap < floor) continue;
        const amount = cap < STAKE_CAP ? cap : STAKE_CAP;
        const score =
          Math.min(s.buyers.size, 60) +
          10 * Math.min(s.buyVol / (s.sellVol + 0.25), 6) +
          20 * Math.min(lift - 1, 1.5) +
          Math.min(recentBuy, 10);
        candidates.push({ mint, score, amount });
      }
      candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));

      let slots = state.hello.caps.max_open_positions - state.committedPositionCount();
      let free = state.freeCashLamports();
      const tx = state.txFeeLamports();
      for (const c of candidates) {
        if (slots <= 0 || orders.length >= state.hello.caps.max_orders_per_batch) break;
        if (free < c.amount + tx) continue;
        orders.push({
          side: 'buy',
          mint: c.mint,
          quote_lamports: c.amount,
          max_slippage_bps: BUY_SLIPPAGE_BPS,
        });
        entered.add(c.mint);
        entrySlot.set(c.mint, batch.slot);
        free -= c.amount + tx;
        slots -= 1;
      }
    }

    // Prune dead stats so memory stays bounded over 6 hours.
    if (stats.size > 4000) {
      for (const [mint, s] of stats) {
        if (state.positions.has(mint) || entered.has(mint)) continue;
        if (s.createdSlot !== null && batch.slot - s.createdSlot > 7200) stats.delete(mint);
        if (stats.size <= 3000) break;
      }
    }

    return orders;
  },
});
