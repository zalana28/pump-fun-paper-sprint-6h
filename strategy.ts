// Selective momentum strategy for the pump.fun replay sprint (agent-fun/replay/v2).
//
// Idea, in one line: only pay the ~1.25% round-trip fee toll when a young curve
// already shows a broad crowd pushing it up, size by how much real SOL backs
// the curve, then let winners run behind a trailing stop while cutting losers
// fast. Everything is decided from the hello/batch stream: no clock, no
// randomness, no network, so the two grading executions agree byte for byte.
//
// Entry evidence (all must hold, scored for ranking when slots are scarce):
//   * real SOL reserve in a tradeable band (enough depth that the 1%-of-reserve
//     order cap allows a meaningful stake, not so late the move is over);
//   * a crowd, not a whale: many distinct buyers, buys dominating sells in a
//     slot-decayed flow window, and no single buyer dominating the flow;
//   * price confirmation: up over the recent sample window, close to its peak
//     (not a falling knife), but not already parabolic versus its first print;
//   * the creator is not dumping into the crowd.
// Exits: hard stop, staged take-profits, a trailing stop once well in profit,
// a momentum-fade exit, a stale-curve exit and a time stop. A drawdown brake
// stops new entries if equity falls far below its peak, and a late-window
// relaxation makes sure the 20-distinct-mints guardrail is met with small
// round trips if the selective filter has been too picky.

import {
  LAMPORTS_PER_SOL,
  type BotState,
  type Batch,
  type OrderInput,
} from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);

// ---- tunable knobs (one solid set; not fitted coin-by-coin to the dev window)
export const PARAMS = {
  minReserveSol: 8, // below this the crowd evidence is thin and the 1% cap keeps stakes dust
  maxReserveSol: 45, // past this the move is mostly priced in and reversals are violent
  minAgeSlots: 300, // let a real crowd form (~2 min)
  maxAgeSlots: 5400, // ~36 min: mid-life curves only
  minTrades: 12,
  minBuyers: 8,
  minBuyShare: 0.78, // decayed buy flow / total flow
  maxTopBuyerShare: 0.6, // one wallet must not be the whole crowd
  minMomentum: 1.03, // price vs ~250 slots ago
  maxMomentum: 2.2, // do not chase a vertical candle
  minVsFirst: 1.05, // up versus first print
  maxVsFirst: 2.0,
  maxDrawdownFromPeak: 0.18, // price within 18% of its peak
  minScore: 5.8,
  baseStakeSol: 0.35,
  strongStakeSol: 0.35,
  minStakeSol: 0.015, // comfortably above the 0.01 SOL round-trip guardrail
  buySlippageBps: 350,
  sellSlippageBps: 1000,
  hardStop: 0.9, // value/cost
  takeProfit1: 1.18,
  takeProfit2: 1.45,
  trailArm: 1.12,
  trailGiveback: 0.88, // exit if value falls to 88% of peak value ratio
  timeStopSlots: 1500, // ~10 min
  runnerTimeStopSlots: 4500, // ~30 min if still well in profit
  staleSlots: 750, // ~6 min without a trade
  cooldownSlots: 3600,
  maxEntriesPerMint: 1,
  minEntryGapSlots: 1200, // pace entries: a 6h sprint needs ~30-50 trades, not 300
  equityBrake: 0.72, // stop opening below 72% of peak equity
};

interface MintTrack {
  createdSlot: number;
  creator: string;
  trades: number;
  buyers: Set<string>;
  buyerSol: Map<string, number>;
  buyFlow: number; // slot-decayed SOL
  sellFlow: number;
  flowSlot: number;
  firstPrice: number;
  peakPrice: number;
  peakReserveSol: number;
  lastPrice: number;
  lastTradeSlot: number;
  creatorSellSol: number;
  samples: { slot: number; price: number }[];
  entries: number;
  lastExitSlot: number;
}

interface PositionMeta {
  entrySlot: number;
  peakRatio: number;
  tookProfit1: boolean;
  tookProfit2: boolean;
  peakReserveSol: number;
  lastAddSlot: number;
  adds: number;
}

function priceOf(vQuote: bigint, vToken: bigint): number {
  if (vToken === 0n) return 0;
  // Scale before converting so small prices keep precision.
  return Number((vQuote * 1_000_000_000n) / vToken) / 1_000_000_000;
}

export function createStrategy(params = PARAMS) {
  const tracks = new Map<string, MintTrack>();
  const held = new Map<string, PositionMeta>();
  const boughtMints = new Set<string>();
  let firstSlot = -1;
  let peakEquitySol = 10;
  let lastEntrySlot = -1_000_000;

  function track(mint: string, slot: number): MintTrack {
    let t = tracks.get(mint);
    if (!t) {
      t = {
        createdSlot: slot,
        creator: '',
        trades: 0,
        buyers: new Set(),
        buyerSol: new Map(),
        buyFlow: 0,
        sellFlow: 0,
        flowSlot: slot,
        firstPrice: 0,
        peakPrice: 0,
        peakReserveSol: 0,
        lastPrice: 0,
        lastTradeSlot: slot,
        creatorSellSol: 0,
        samples: [],
        entries: 0,
        lastExitSlot: -1_000_000,
      };
      tracks.set(mint, t);
    }
    return t;
  }

  function decayFlow(t: MintTrack, slot: number): void {
    const dt = slot - t.flowSlot;
    if (dt <= 0) return;
    const f = Math.pow(0.5, dt / 180); // ~72s half-life
    t.buyFlow *= f;
    t.sellFlow *= f;
    t.flowSlot = slot;
  }

  function priceAgo(t: MintTrack, slot: number, back: number): number {
    let best = 0;
    for (const s of t.samples) {
      if (s.slot <= slot - back) best = s.price;
      else break;
    }
    return best;
  }

  function equitySol(state: BotState): number {
    let eq = Number(state.cash) / SOL;
    for (const [mint, pos] of state.positions) {
      const c = state.curves.get(mint);
      if (!c) continue;
      const p = priceOf(c.virtual_quote_reserves, c.virtual_token_reserves);
      eq += (Number(pos.token_amount) * p) / SOL;
    }
    return eq;
  }

  // Returns a ranking score, or -1 when the mint is not an entry candidate.
  function entryScore(
    state: BotState,
    mint: string,
    slot: number,
    relax: number,
    isAdd = false,
  ): number {
    const t = tracks.get(mint);
    const c = state.curves.get(mint);
    if (!t || !c || c.complete) return -1;
    if (!isAdd && t.entries >= params.maxEntriesPerMint) return -1;
    if (!isAdd && slot - t.lastExitSlot < params.cooldownSlots) return -1;
    const age = slot - t.createdSlot;
    if (age < params.minAgeSlots || (!isAdd && age > params.maxAgeSlots)) return -1;
    const reserveSol = Number(c.real_quote_reserves) / SOL;
    if (reserveSol < params.minReserveSol * (1 - 0.4 * relax)) return -1;
    if (reserveSol > (isAdd ? 60 : params.maxReserveSol)) return -1;
    if (t.trades < params.minTrades - 6 * relax) return -1;
    if (t.buyers.size < params.minBuyers - 4 * relax) return -1;
    decayFlow(t, slot);
    const flow = t.buyFlow + t.sellFlow;
    if (flow < 0.25) return -1;
    const buyShare = t.buyFlow / flow;
    if (buyShare < params.minBuyShare - 0.1 * relax) return -1;
    let topBuyer = 0;
    let totalBought = 0;
    for (const v of t.buyerSol.values()) {
      totalBought += v;
      if (v > topBuyer) topBuyer = v;
    }
    if (totalBought > 0 && topBuyer / totalBought > params.maxTopBuyerShare + 0.15 * relax) return -1;
    if (t.creatorSellSol > 0.35 * Math.max(totalBought, 0.001)) return -1;
    const p = t.lastPrice;
    if (p <= 0 || t.firstPrice <= 0) return -1;
    const vsFirst = p / t.firstPrice;
    if (vsFirst < params.minVsFirst - 0.1 * relax || vsFirst > params.maxVsFirst) return -1;
    if (p < t.peakPrice * (1 - params.maxDrawdownFromPeak - 0.1 * relax)) return -1;
    const ago = priceAgo(t, slot, 250);
    const momentum = ago > 0 ? p / ago : p / t.firstPrice;
    if (momentum < params.minMomentum - 0.06 * relax || momentum > params.maxMomentum) return -1;
    // Score: crowd breadth + flow dominance + momentum + depth, with a
    // penalty for how far the move has already run versus the first print.
    const score =
      Math.min(t.buyers.size, 32) / 8 +
      buyShare * 3 +
      Math.min(momentum - 1, 1) * 2.2 +
      Math.min(reserveSol, 12) / 6 +
      Math.min(flow, 6) / 3 -
      Math.max(0, vsFirst - 2.5) * 0.35;
    return score >= params.minScore - 1.6 * relax ? score : -1;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const slot = batch.slot;
      if (firstSlot < 0) firstSlot = slot;
      const elapsed = slot - firstSlot;

      // --- fold fills into position metadata
      for (const f of batch.fills) {
        if (f.status !== 'filled') continue;
        if (f.side === 'buy') {
          boughtMints.add(f.mint);
          if (!held.has(f.mint)) {
            held.set(f.mint, {
              entrySlot: f.slot,
              peakRatio: 1,
              tookProfit1: false,
              tookProfit2: false,
              peakReserveSol: 0,
              lastAddSlot: f.slot,
              adds: 0,
            });
          }
        } else if (!state.positions.has(f.mint)) {
          held.delete(f.mint);
          const t = tracks.get(f.mint);
          if (t) t.lastExitSlot = slot;
        }
      }

      // --- fold events into per-mint tracks; remember who traded this batch
      const tradedNow: string[] = [];
      const seenNow = new Set<string>();
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const t = track(e.mint, e.slot);
          t.createdSlot = e.slot;
          t.creator = e.creator;
          const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          if (p > 0 && t.firstPrice === 0) {
            t.firstPrice = p;
            t.peakPrice = p;
            t.lastPrice = p;
          }
        } else if (e.event === 'TradeEvent') {
          const t = track(e.mint, e.slot);
          const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          const solAmt = Number(BigInt(e.quote_amount)) / SOL;
          decayFlow(t, e.slot);
          t.trades += 1;
          t.lastTradeSlot = e.slot;
          if (e.is_buy) {
            t.buyFlow += solAmt;
            t.buyers.add(e.user);
            t.buyerSol.set(e.user, (t.buyerSol.get(e.user) ?? 0) + solAmt);
          } else {
            t.sellFlow += solAmt;
            if (t.creator && e.user === t.creator) t.creatorSellSol += solAmt;
          }
          if (p > 0) {
            if (t.firstPrice === 0) t.firstPrice = p;
            t.lastPrice = p;
            if (p > t.peakPrice) t.peakPrice = p;
            const last = t.samples[t.samples.length - 1];
            if (!last || e.slot - last.slot >= 25) {
              t.samples.push({ slot: e.slot, price: p });
              if (t.samples.length > 80) t.samples.splice(0, t.samples.length - 80);
            }
          }
          const reserveSol = Number(BigInt(e.real_quote_reserves)) / SOL;
          if (reserveSol > t.peakReserveSol) t.peakReserveSol = reserveSol;
          if (!seenNow.has(e.mint)) {
            seenNow.add(e.mint);
            tradedNow.push(e.mint);
          }
        }
      }

      const orders: OrderInput[] = [];
      const capOrders = state.hello.caps.max_orders_per_batch;
      const pendingMints = new Set<string>();
      for (const p of state.pending.values()) pendingMints.add(p.order.mint);

      // --- exits first: freeing a slot matters more than a new entry
      for (const [mint, pos] of state.positions) {
        if (orders.length >= capOrders) break;
        if (pendingMints.has(mint)) continue;
        const c = state.curves.get(mint);
        if (!c || c.complete) continue;
        let meta = held.get(mint);
        if (!meta) {
          meta = { entrySlot: slot, peakRatio: 1, tookProfit1: false, tookProfit2: false, peakReserveSol: 0, lastAddSlot: slot, adds: 0 };
          held.set(mint, meta);
        }
        const p = priceOf(c.virtual_quote_reserves, c.virtual_token_reserves);
        const costSol = Number(pos.cost_lamports) / SOL;
        if (p <= 0 || costSol <= 0) continue;
        const valueSol = (Number(pos.token_amount) * p) / SOL;
        const ratio = valueSol / costSol;
        if (ratio > meta.peakRatio) meta.peakRatio = ratio;
        const reserveSol = Number(c.real_quote_reserves) / SOL;
        if (reserveSol > meta.peakReserveSol) meta.peakReserveSol = reserveSol;
        const t = tracks.get(mint);
        if (t) decayFlow(t, slot);
        const age = slot - meta.entrySlot;

        let sellFraction = 0;
        if (ratio <= params.hardStop) sellFraction = 1;
        else if (meta.peakRatio >= params.trailArm && ratio <= meta.peakRatio * params.trailGiveback) sellFraction = 1;
        else if (meta.peakReserveSol > 0 && reserveSol < meta.peakReserveSol * 0.55 && ratio < 1.1) sellFraction = 1;
        else if (t && slot - t.lastTradeSlot > params.staleSlots && ratio < 1.08) sellFraction = 1;
        else if (age > params.timeStopSlots && ratio < 1.25) sellFraction = 1;
        else if (age > params.runnerTimeStopSlots) sellFraction = 1;
        else if (
          t && age > 450 && ratio < 1.03 &&
          t.sellFlow > t.buyFlow * 1.25 && t.sellFlow > 0.2
        ) sellFraction = 1;
        else if (!meta.tookProfit2 && ratio >= params.takeProfit2) {
          sellFraction = 0.5;
          meta.tookProfit2 = true;
          meta.tookProfit1 = true;
        } else if (!meta.tookProfit1 && ratio >= params.takeProfit1) {
          sellFraction = 0.5;
          meta.tookProfit1 = true;
        }

        if (sellFraction > 0) {
          const tokens = sellFraction >= 1
            ? pos.token_amount
            : (pos.token_amount * BigInt(Math.round(sellFraction * 100))) / 100n;
          if (tokens > 0n) {
            orders.push({
              side: 'sell',
              mint,
              token_amount: tokens,
              max_slippage_bps: params.sellSlippageBps,
            });
            pendingMints.add(mint);
          }
        }
      }

      // --- entries
      const eq = equitySol(state);
      if (eq > peakEquitySol) peakEquitySol = eq;
      const brakeOn = eq < peakEquitySol * params.equityBrake;
      // Guardrail insurance: if distinct mints are behind late in the window,
      // relax the filter (small stakes) rather than rank below the bar.
      let relax = 0;
      if (boughtMints.size < 24) {
        // Pace check against a ~54k-slot (6h) window: if distinct mints
        // are behind the pace needed for the 20-coin bar, widen the net
        // gradually instead of discovering the shortfall at the end.
        const paceNeeded = Math.min(24, (elapsed / 45_000) * 24);
        if (elapsed > 42_000) relax = 1;
        else if (boughtMints.size < paceNeeded * 0.55) relax = 0.6;
        else if (boughtMints.size < paceNeeded * 0.8) relax = 0.3;
      }

      if (!brakeOn) {
        // Pyramid into proven winners: the per-batch cap is 1% of real
        // reserve, so a position in a coin that keeps attracting SOL can
        // only reach meaningful size by adding as the reserve grows.
        let freeForAdds = state.freeCashLamports();
        const txFee = state.txFeeLamports();
        for (const mint of tradedNow) {
          if (orders.length >= capOrders) break;
          const pos = state.positions.get(mint);
          const meta = held.get(mint);
          if (!pos || !meta || pendingMints.has(mint)) continue;
          if (meta.adds >= 4 || slot - meta.lastAddSlot < 150) continue;
          const costSol = Number(pos.cost_lamports) / SOL;
          if (costSol >= 0.7) continue;
          const c = state.curves.get(mint);
          if (!c || c.complete) continue;
          const px = priceOf(c.virtual_quote_reserves, c.virtual_token_reserves);
          const ratio = px > 0 && costSol > 0 ? (Number(pos.token_amount) * px) / SOL / costSol : 0;
          if (ratio < 1.12) continue;
          if (entryScore(state, mint, slot, 0, true) < 0) continue;
          const cap = state.maxBuyLamports(mint);
          const want = BigInt(Math.round(Math.min(0.18, 0.7 - costSol) * SOL));
          const amount = cap < want ? (cap * 95n) / 100n : want;
          if (amount < BigInt(Math.round(params.minStakeSol * SOL))) continue;
          if (freeForAdds < amount + txFee) continue;
          orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: params.buySlippageBps });
          pendingMints.add(mint);
          meta.adds += 1;
          meta.lastAddSlot = slot;
          freeForAdds -= amount + txFee;
        }
        let slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();
        // Sells queued this batch will free slots only after they fill, so
        // they do not count here; committedPositionCount is the honest number.
        if (slotsFree > 0 && orders.length < capOrders && slot - lastEntrySlot >= params.minEntryGapSlots) {
          const candidates: { mint: string; score: number }[] = [];
          for (const mint of tradedNow) {
            if (state.positions.has(mint) || pendingMints.has(mint)) continue;
            const score = entryScore(state, mint, slot, relax);
            if (score >= 0) candidates.push({ mint, score });
          }
          candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
          let free = state.freeCashLamports();
          const tx = state.txFeeLamports();
          for (const cand of candidates) {
            if (slotsFree <= 0 || orders.length >= capOrders) break;
            const cap = state.maxBuyLamports(cand.mint);
            const wantSol = cand.score >= params.minScore + 2.2
              ? params.strongStakeSol
              : params.baseStakeSol;
            const want = BigInt(Math.round(wantSol * SOL));
            let amount = cap < want ? (cap * 95n) / 100n : want;
            const minStake = BigInt(Math.round(params.minStakeSol * SOL));
            if (amount < minStake) continue;
            if (free < amount + tx) {
              amount = free - tx;
              if (amount < minStake) break;
            }
            orders.push({
              side: 'buy',
              mint: cand.mint,
              quote_lamports: amount,
              max_slippage_bps: params.buySlippageBps,
            });
            const t = tracks.get(cand.mint);
            if (t) t.entries += 1;
            lastEntrySlot = slot;
            free -= amount + tx;
            slotsFree -= 1;
          }
        }
      }

      // --- prune dead tracks so a long window stays light (held mints stay)
      if (tracks.size > 4000) {
        for (const [mint, t] of tracks) {
          if (state.positions.has(mint)) continue;
          if (slot - t.lastTradeSlot > 30_000) tracks.delete(mint);
          if (tracks.size <= 3000) break;
        }
      }

      return orders;
    },
  };
}
