// Dip-rebound paper bot for the make.fun pump.fun 6h replay.
//
// Idea: a coin that once held >= 10 SOL of real reserve proved real demand.
// If it later trades 35-85% below that peak reserve while still holding
// >= 5 SOL, and buyers are returning (net inflow, several distinct buyers,
// latest trade a buy, creator never sold), the dip reads as exhaustion,
// not death. Buy the rebound in stages, exit in layers.
//
// Guardrail: tiny probe round trips on liquid coins keep the distinct-coin
// count pacing toward the 20-coin minimum without blocking main entries.
// Deterministic: decisions use only protocol data and the slot clock.
import { runBot, LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';
import type { BotState, Batch, OrderInput } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);
const sol = (x: number) => BigInt(Math.round(x * SOL));

// ---- entry filter -------------------------------------------------------
const PEAK_MIN = 10; // SOL of real reserve once held
const DIP_LO = 0.15; // reserve now at least 15% of peak (dip <= 85%)
const DIP_HI = 0.65; // reserve now at most 65% of peak (dip >= 35%)
const RESERVE_MIN = 5; // SOL still in the curve
const FLOW_WINDOW = 60; // slots of trade flow examined
const FLOW_MIN = 0.2; // SOL net inflow over the window
const FLOW_BUYS = 2; // at least this many buys...
const FLOW_BUYERS = 2; // ...from at least this many distinct buyers

// ---- sizing and exits ---------------------------------------------------
const FIRST_BUY = 0.08; // SOL probe of conviction
const ADD_BUY = 0.2; // SOL per scale-in add (the 1% reserve cap binds first)
const ADD_CADENCE = 1; // slots between adds: pyramid fast into runners
const POSITION_MAX = 1.5; // SOL per coin, all-in
const ADD_MIN_RATIO = 0.95; // only add while value >= 95% of cost
const TAKE_PART = 0.4; // sell 40% at the first target
const TAKE_AT = 1.2; // +20% value/cost
const TRAIL_ARM = 1.25; // trailing stop arms at +25%
const TRAIL_GIVE = 0.9; // exit 10% below the best ratio seen
const STOP_AT = 0.88; // hard stop-loss at -12%
const TIME_STOP = 300; // slots, then leave regardless
const EQUITY_FLOOR = 8.7; // SOL: no new main positions below this equity

// ---- guardrail probes ---------------------------------------------------
const PROBE_BUY = 0.012; // SOL, just over the 0.01 round-trip minimum
const PROBE_RESERVE = 8; // only probe coins holding at least this
const PROBE_TARGET = 26; // pace toward 26 distinct coins (minimum is 20)
const PROBE_SPAN = 5 * 3600 / 0.4; // 5 hours of slots (0.4 s per slot)
const SLIPPAGE_BPS = 3000;

interface Flow { slot: number; sol: number; buy: boolean; user: string }
interface Coin {
  peak: number; // peak real reserve, SOL
  creator: string;
  creatorSold: boolean;
  flow: Flow[];
  lastBuy: boolean;
  entered: boolean; // main entry already used
  probed: boolean;
}
interface Pos {
  entrySlot: number;
  spent: number; // SOL committed (buys sent)
  bestRatio: number;
  tookPart: boolean;
  exiting: boolean;
  lastAdd: number;
  probe: boolean;
  probeSold: boolean;
}

const coins = new Map<string, Coin>();
const positions = new Map<string, Pos>();
const roundTripped = new Set<string>();
let firstSlot = -1;

function coinOf(mint: string): Coin {
  let c = coins.get(mint);
  if (!c) {
    c = { peak: 0, creator: '', creatorSold: false, flow: [], lastBuy: false, entered: false, probed: false };
    coins.set(mint, c);
  }
  return c;
}

function observe(batch: Batch): void {
  for (const e of batch.events) {
    if (e.event === 'CreateEvent') {
      coinOf(e.mint).creator = e.creator;
    } else if (e.event === 'TradeEvent') {
      const c = coinOf(e.mint);
      if (!c.creator) c.creator = e.creator;
      const reserve = Number(BigInt(e.real_quote_reserves)) / SOL;
      if (reserve > c.peak) c.peak = reserve;
      if (!e.is_buy && e.user === c.creator) c.creatorSold = true;
      c.lastBuy = e.is_buy;
      c.flow.push({ slot: e.slot, sol: Number(BigInt(e.quote_amount)) / SOL, buy: e.is_buy, user: e.user });
      while (c.flow.length && c.flow[0].slot < batch.slot - FLOW_WINDOW) c.flow.shift();
    }
  }
  for (const f of batch.fills) {
    if (f.status !== 'filled') continue;
    const p = positions.get(f.mint);
    if (f.side === 'sell' && p?.probe) {
      roundTripped.add(f.mint);
      p.probeSold = true;
    }
  }
}

// Liquidation value of a holding at current curve reserves, in SOL.
// Constant-product: selling T tokens into (vt, vq) returns vq*T/(vt+T),
// before the ~1.25% curve fees, which we shave off here.
function valueSol(state: BotState, mint: string): number | null {
  const curve = state.curves.get(mint);
  const held = state.positions.get(mint);
  if (!curve || !held || held.token_amount === 0n) return null;
  const vt = Number(curve.virtual_token_reserves);
  const vq = Number(curve.virtual_quote_reserves) / SOL;
  const t = Number(held.token_amount);
  return (vq * t) / (vt + t) * 0.9875;
}

function equitySol(state: BotState): number {
  let eq = Number(state.cash) / SOL;
  for (const mint of state.positions.keys()) eq += valueSol(state, mint) ?? 0;
  return eq;
}

// ---- decisions ----------------------------------------------------------

function reboundSignal(state: BotState, mint: string, c: Coin): boolean {
  const curve = state.curves.get(mint);
  if (!curve || curve.complete || c.entered || c.creatorSold || !c.lastBuy) return false;
  const reserve = Number(curve.real_quote_reserves) / SOL;
  if (c.peak < PEAK_MIN || reserve < RESERVE_MIN) return false;
  const frac = reserve / c.peak;
  if (frac < DIP_LO || frac > DIP_HI) return false;
  let net = 0, buys = 0;
  const buyers = new Set<string>();
  for (const f of c.flow) {
    net += f.buy ? f.sol : -f.sol;
    if (f.buy) { buys++; buyers.add(f.user); }
  }
  return net >= FLOW_MIN && buys >= FLOW_BUYS && buyers.size >= FLOW_BUYERS;
}

function onBatch(state: BotState, batch: Batch): OrderInput[] {
  if (firstSlot < 0) firstSlot = batch.slot;
  observe(batch);
  const caps = state.hello.caps;
  const orders: OrderInput[] = [];
  let free = state.freeCashLamports();
  const tx = state.txFeeLamports();
  const room = () => orders.length < caps.max_orders_per_batch;
  const pendingMints = new Set<string>();
  for (const p of state.pending.values()) pendingMints.add(p.order.mint);

  const buy = (mint: string, amountSol: number): boolean => {
    const cap = state.maxBuyLamports(mint);
    let amount = sol(amountSol);
    if (amount > cap) amount = cap;
    if (amount < sol(0.01) || !room() || free < amount + tx) return false;
    orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: SLIPPAGE_BPS });
    free -= amount + tx;
    return true;
  };
  const sellAll = (mint: string, frac = 1): boolean => {
    const held = state.positions.get(mint);
    if (!held || held.token_amount === 0n || !room()) return false;
    let tokens = held.token_amount;
    if (frac < 1) tokens = (tokens * BigInt(Math.round(frac * 100))) / 100n;
    if (tokens === 0n) return false;
    orders.push({ side: 'sell', mint, token_amount: tokens, max_slippage_bps: SLIPPAGE_BPS });
    free -= tx;
    return true;
  };

  // 1) exits and scale-ins on open main positions; probe exits.
  for (const [mint, p] of positions) {
    const held = state.positions.get(mint);
    if (!held || held.token_amount === 0n) {
      if (!pendingMints.has(mint)) positions.delete(mint);
      continue;
    }
    if (pendingMints.has(mint)) continue;
    const curve = state.curves.get(mint);
    if (!curve || curve.complete) continue;
    if (p.probe) {
      if (!p.probeSold && batch.slot > p.entrySlot + 2) sellAll(mint);
      continue;
    }
    const value = valueSol(state, mint);
    const cost = Number(held.cost_lamports) / SOL;
    if (value === null || cost <= 0) continue;
    const ratio = value / cost;
    if (ratio > p.bestRatio) p.bestRatio = ratio;
    const c = coinOf(mint);
    const reserve = Number(curve.real_quote_reserves) / SOL;
    const aged = batch.slot - p.entrySlot >= TIME_STOP;
    if (c.creatorSold || ratio <= STOP_AT || aged ||
        (p.bestRatio >= TRAIL_ARM && ratio <= p.bestRatio * TRAIL_GIVE)) {
      if (sellAll(mint)) p.exiting = true;
      continue;
    }
    if (!p.tookPart && ratio >= TAKE_AT) {
      if (sellAll(mint, TAKE_PART)) p.tookPart = true;
      continue;
    }
    // scale in only while the trade is holding its value, at a cadence
    // the curve fees cannot eat: one add per ADD_CADENCE slots at most
    if (!p.exiting && p.spent < POSITION_MAX && ratio >= ADD_MIN_RATIO &&
        reserve >= RESERVE_MIN && batch.slot - p.lastAdd >= ADD_CADENCE) {
      const add = Math.min(ADD_BUY, POSITION_MAX - p.spent);
      if (buy(mint, add)) { p.spent += add; p.lastAdd = batch.slot; }
    }
  }

  // 2) new main entries on rebound signals, best dip first.
  const committed = state.committedPositionCount() +
    orders.filter(o => o.side === 'buy' && !state.positions.has(o.mint)).length;
  let slotsFree = caps.max_open_positions - committed;
  if (slotsFree > 0 && equitySol(state) >= EQUITY_FLOOR) {
    const cands: { mint: string; frac: number }[] = [];
    for (const [mint, c] of coins) {
      if (positions.has(mint) || pendingMints.has(mint)) continue;
      if (reboundSignal(state, mint, c)) {
        const reserve = Number(state.curves.get(mint)!.real_quote_reserves) / SOL;
        cands.push({ mint, frac: reserve / c.peak });
      }
    }
    cands.sort((a, b) => a.frac - b.frac);
    for (const { mint } of cands) {
      if (slotsFree <= 0) break;
      if (buy(mint, FIRST_BUY)) {
        coinOf(mint).entered = true;
        positions.set(mint, { entrySlot: batch.slot, spent: FIRST_BUY, bestRatio: 0, tookPart: false, exiting: false, lastAdd: batch.slot, probe: false, probeSold: false });
        slotsFree--;
      }
    }
  }

  // 3) guardrail probes: pace distinct round-tripped coins toward target.
  const elapsed = batch.slot - firstSlot;
  const paceWanted = Math.min(PROBE_TARGET, Math.floor((elapsed / PROBE_SPAN) * PROBE_TARGET) + 2);
  const distinct = roundTripped.size +
    [...positions.values()].filter(p => p.probe && !p.probeSold).length;
  if (distinct < paceWanted && slotsFree > 1) {
    for (const [mint, c] of coins) {
      if (distinct >= paceWanted || slotsFree <= 1) break;
      if (c.probed || c.entered || positions.has(mint) || pendingMints.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      if (Number(curve.real_quote_reserves) / SOL < PROBE_RESERVE) continue;
      if (buy(mint, PROBE_BUY)) {
        c.probed = true;
        positions.set(mint, { entrySlot: batch.slot, spent: PROBE_BUY, bestRatio: 0, tookPart: false, exiting: false, lastAdd: batch.slot, probe: true, probeSold: false });
        slotsFree--;
      }
    }
  }
  return orders;
}

await runBot({ onBatch });
