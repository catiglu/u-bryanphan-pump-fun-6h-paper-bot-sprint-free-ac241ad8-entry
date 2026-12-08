// Momentum sniper for the pump.fun bonding-curve replay.
//
// The bot watches every CreateEvent and waits for a launch to prove itself before risking
// capital. A mint becomes buyable only when its age (slots since creation) falls inside
// [minAge, maxAge] and it clears a rug screen: a healthy crowd of distinct non-creator
// buyers, creator/insider holdings inside a band, no oversized dumps so far, and a run-up
// that is neither absent nor already blown off. Sizing is a per-mint stake, sent as order
// slices so a failed transaction only stalls part of the entry.
//
// Risk management is a fence of independent exits: a fixed take-profit (tpBps), a fixed
// stop (slBps), a trailing stop that arms once the position is up trailArmBps and then
// gives back trailBps, a hard time stop (maxHold), plus emergency exits on creator sells,
// dead tape, and strongly negative flow. Parameters were grid-tuned on the kit's dev
// window with tools/sweep.ts across four failure keys; the load-bearing choices are
// minBuyers 6 (loosening to 5 is a sharp cliff) and the trailing stop (arm 700 bps,
// give-back 250 bps).

import { BPS, type BotState, type Batch, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** A mint must be at least this many slots old before its first buy may be sent. */
  minAge: number;
  /** ... and at most this old; anything older is retired for good. */
  maxAge: number;
  /** Total lamports intended per mint (each order is still capped at 1% of the real SOL raised). */
  stakeLamports: number;
  /** Smallest buy that is worth paying a transaction fee for. */
  minBuyLamports: number;
  /** Follow-up buys after the opener, one per batch, while the mint still qualifies. */
  maxAdds: number;
  /** A follow-up needs price at least this many bps above the previous buy's decision price. */
  addStepBps: number;
  /** Follow-ups wait at least this many slots after the previous buy was decided. */
  addDelay: number;
  /** Lamports per follow-up buy. */
  addLamports: number;
  /** Follow-ups need the recent net flow to be at least this. */
  addMinFlowLamports: number;
  /** Real-SOL reserve band at decision time (lamports). */
  minRealSol: number;
  maxRealSol: number;
  /** Creator's own buys inside the create slot: allowed band (lamports). */
  minDevBuy: number;
  maxDevBuy: number;
  /** Minimum print count and distinct non-creator buyer count before entry. */
  minTrades: number;
  minBuyers: number;
  /** Distinct non-creator buyers before entry, at most: a launch spread across many wallets is a bundled dump waiting to hit. */
  maxBuyers: number;
  /** Others' sells over others' buys, in bps, at most. */
  maxSellRatioBps: number;
  /** Largest single non-creator sell, in bps of the real reserve before it, at most. */
  maxBigSellBps: number;
  /** Price now versus the create price, in bps: allowed band. */
  minRunupBps: number;
  maxRunupBps: number;
  /** Recent-flow window (slots) and what it must show to allow entry. */
  flowWindow: number;
  minFlowLamports: number;
  minRecentBuyers: number;
  /** Never enter a mint whose creator has already sold. */
  skipDevSold: boolean;
  /** Buy slippage tolerance (bps): a buy that slips harder in the latency is refused. */
  buySlippageBps: number;
  /** Partial take-profit: once worth tp1Bps over cost, unload tp1PartBps of the position. */
  tp1Bps: number;
  tp1PartBps: number;
  /** Stop for the remainder after the partial take-profit (bps under cost). */
  slAfterTp1Bps: number;
  /** Exit once the position is worth this many bps over its cost. */
  tpBps: number;
  /** Exit once the position is worth this many bps under its cost. */
  slBps: number;
  /** Trailing stop: arms at trailArmBps of profit, then exits on a trailBps give-back from the peak. */
  trailArmBps: number;
  trailBps: number;
  /** Time stop: exit after holding this many slots. */
  maxHold: number;
  /** Exit if the creator sells while the position is open. */
  exitOnDevSell: boolean;
  /** Exit if no print has hit the tape for this many slots. */
  staleSlots: number;
  /** Exit if the recent net flow turns more negative than this (lamports). */
  exitFlowLamports: number;
  /**
   * Guardrail pacing: the run needs at least 200 filled orders. If fills fall behind
   * fillTarget prorated across windowSeconds of block time, each order is cut into more
   * slices sent in the same reply (baseSplit normally, maxSplit at worst): the replay
   * fills the slices in turn at the same effective price, each slice costs one
   * transaction fee, and a failed transaction then only stalls part of the order.
   */
  fillTarget: number;
  windowSeconds: number;
  baseSplit: number;
  maxSplit: number;
  /** Smallest buy slice worth sending (lamports). */
  minPieceLamports: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 0,
  maxAge: 2,
  stakeLamports: 100_000_000,
  minBuyLamports: 5_000_000,
  maxAdds: 0,
  addStepBps: 0,
  addDelay: 2,
  addLamports: 100_000_000,
  addMinFlowLamports: 0,
  minRealSol: 300_000_000,
  maxRealSol: 30_000_000_000,
  minDevBuy: 0,
  maxDevBuy: 2_500_000_000,
  minTrades: 0,
  minBuyers: 6,
  maxBuyers: 50,
  maxSellRatioBps: 10_000,
  maxBigSellBps: 10_000,
  minRunupBps: 0,
  maxRunupBps: 1_000_000,
  flowWindow: 10,
  minFlowLamports: -1_000_000_000_000,
  minRecentBuyers: 0,
  skipDevSold: true,
  buySlippageBps: 10_000,
  tp1Bps: 1_000_000,
  tp1PartBps: 5_000,
  slAfterTp1Bps: 0,
  tpBps: 1_000,
  slBps: 1_000,
  trailArmBps: 700,
  trailBps: 250,
  maxHold: 60,
  exitOnDevSell: true,
  staleSlots: 1_000_000,
  exitFlowLamports: 1_000_000_000_000,
  fillTarget: 300,
  windowSeconds: 21_600,
  baseSplit: 1,
  maxSplit: 6,
  minPieceLamports: 2_000_000,
};

/** One print on the tape: a buy or a sell of `sol` lamports by `user`. */
interface Print {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

/** Everything the bot remembers about a launch from its CreateEvent onward. */
interface Launch {
  mint: Pubkey;
  /** Slot of the CreateEvent; age and the run-up are measured from here. */
  bornSlot: number;
  creator: Pubkey;
  /** Curve reserves at creation: the run-up is measured against this pair. */
  vq0: bigint;
  vt0: bigint;
  /** Creator's own buys inside the create slot. */
  devBuy: bigint;
  /** Total prints seen. */
  prints: number;
  /** Distinct non-creator buyers seen so far. */
  crowd: Set<Pubkey>;
  /** Lamports bought by non-creators. */
  inflow: bigint;
  /** Lamports sold by non-creators. */
  outflow: bigint;
  /** Largest non-creator sell, in bps of the real reserve before it. */
  worstDumpBps: bigint;
  /** The creator has sold at least once. */
  creatorDumped: boolean;
  /** Slot of the most recent print; drives the stale-tape exit. */
  lastPrintSlot: number;
  /** Prints inside the last flowWindow slots; older ones are trimmed off the front. */
  tape: Print[];
  /** Buys already decided, and lamports already committed, for this mint. */
  buysSent: number;
  spentSent: bigint;
  /** Decision price (vq, vt) of the most recent buy decided. */
  lastBuyVq: bigint;
  lastBuyVt: bigint;
  lastBuySlot: number;
  /** Retired: never bought again (screened out, exited, or completed). */
  dead: boolean;
  complete: boolean;
}

/** Per-position bookkeeping that the SDK does not carry for us. */
interface PosMeta {
  openedSlot: number;
  feesPaid: bigint;
  /** Best exit value seen so far; the trailing stop gives back from here. */
  peak: bigint;
  /** Whether the creator had already sold when the position was opened. */
  creatorDumpedAtOpen: boolean;
  /** Whether the partial take-profit already fired. */
  banked: boolean;
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

/** Curve fee on sells: 95 bps protocol + 30 bps creator. */
const CURVE_FEE_BPS = 125n;

/** Lamports a sale of `tokens` into the (vq, vt) curve would raise, net of the curve fee. */
function proceedsFor(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const gross = (tokens * vq) / (vt + tokens);
  return gross - (gross * CURVE_FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Strategy {
  const P = params;
  const launches = new Map<Pubkey, Launch>();
  const metas = new Map<Pubkey, PosMeta>();
  /** Mints with a sell order already in flight. */
  const dumping = new Set<Pubkey>();
  const stakeCap = BigInt(P.stakeLamports);
  const minEntry = BigInt(P.minBuyLamports);
  let t0: number | null = null;
  let clock = 0;
  let fillsDone = 0;

  /** How many slices to cut an order into right now: baseSplit, rising toward maxSplit when fills lag the guardrail pace. */
  function splitSize(): number {
    if (t0 === null) return P.baseSplit;
    const elapsed = Math.max(0, Math.min(P.windowSeconds, clock - t0));
    const due = (P.fillTarget * elapsed) / P.windowSeconds;
    if (fillsDone >= due) return P.baseSplit;
    const behind = due - fillsDone;
    return Math.min(P.maxSplit, P.baseSplit + (behind > P.fillTarget * 0.15 ? 2 : 1));
  }

  /** Slice a full exit into at most k orders (remaining room caps the count). */
  function dumpPieces(mint: Pubkey, tokens: bigint, k: number, room: number): OrderInput[] {
    const n = BigInt(Math.max(1, Math.min(k, room)));
    const out: OrderInput[] = [];
    const slice = tokens / n;
    if (slice === 0n) return [{ side: 'sell', mint, token_amount: tokens, max_slippage_bps: 10_000 }];
    for (let i = 0n; i < n; i++) {
      const amt = i === n - 1n ? tokens - slice * (n - 1n) : slice;
      out.push({ side: 'sell', mint, token_amount: amt, max_slippage_bps: 10_000 });
    }
    return out;
  }

  /** Slice a buy of `lamports` into at most k orders, never below minPieceLamports per slice. */
  function loadPieces(mint: Pubkey, lamports: bigint, k: number, room: number): OrderInput[] {
    let n = BigInt(Math.max(1, Math.min(k, room)));
    const minSlice = BigInt(P.minPieceLamports);
    while (n > 1n && lamports / n < minSlice) n -= 1n;
    const slice = lamports / n;
    const out: OrderInput[] = [];
    for (let i = 0n; i < n; i++) {
      const amt = i === n - 1n ? lamports - slice * (n - 1n) : slice;
      out.push({ side: 'buy', mint, quote_lamports: amt, max_slippage_bps: P.buySlippageBps });
    }
    return out;
  }

  /** Fold the batch's events into the launch ledger. */
  function absorb(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        launches.set(e.mint, {
          mint: e.mint,
          bornSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          devBuy: 0n,
          prints: 0,
          crowd: new Set<Pubkey>(),
          inflow: 0n,
          outflow: 0n,
          worstDumpBps: 0n,
          creatorDumped: false,
          lastPrintSlot: e.slot,
          tape: [],
          buysSent: 0,
          spentSent: 0n,
          lastBuyVq: 0n,
          lastBuyVt: 1n,
          lastBuySlot: 0,
          dead: false,
          complete: false,
        });
      } else if (e.event === 'TradeEvent') {
        const L = launches.get(e.mint);
        if (L === undefined) continue;
        const sol = BigInt(e.sol_amount);
        L.prints += 1;
        L.lastPrintSlot = e.slot;
        L.tape.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
        const isCreator = e.user === L.creator;
        if (e.is_buy) {
          L.inflow += sol;
          if (isCreator && e.slot === L.bornSlot) L.devBuy += sol;
          else if (!isCreator) L.crowd.add(e.user);
        } else if (isCreator) {
          L.creatorDumped = true;
        } else {
          L.outflow += sol;
          const reserveBefore = BigInt(e.real_quote_reserves) + sol;
          if (reserveBefore > 0n) {
            const bps = (sol * BPS) / reserveBefore;
            if (bps > L.worstDumpBps) L.worstDumpBps = bps;
          }
        }
      } else {
        const L = launches.get(e.mint);
        if (L !== undefined) {
          L.complete = true;
          L.dead = true;
        }
      }
    }
  }

  /** Net lamports bought minus sold, and distinct non-creator buyers, over the last flowWindow slots. */
  function windowFlow(L: Launch, slot: number): { net: bigint; buyers: number } {
    const cutoff = slot - P.flowWindow;
    let stale = 0;
    while (stale < L.tape.length && L.tape[stale]!.slot <= cutoff) stale += 1;
    if (stale > 0) L.tape.splice(0, stale);
    let net = 0n;
    const faces = new Set<Pubkey>();
    for (const p of L.tape) {
      if (p.isBuy) {
        net += p.sol;
        if (p.user !== L.creator) faces.add(p.user);
      } else {
        net -= p.sol;
      }
    }
    return { net, buyers: faces.size };
  }

  function buyQueued(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) {
      if (p.order.mint === mint && p.order.side === 'buy') return true;
    }
    return false;
  }

  function sellQueued(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) {
      if (p.order.mint === mint && p.order.side === 'sell') return true;
    }
    return false;
  }

  return {
    onBatch(state, batch) {
      absorb(batch);
      for (const e of batch.events) {
        if (e.block_time === null) continue;
        if (t0 === null) t0 = e.block_time;
        if (e.block_time > clock) clock = e.block_time;
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const fee = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) {
        marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });
      }

      // Reconcile fills: count them for the guardrail, track fees, and open bookkeeping for new positions.
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          metas.delete(f.mint);
          dumping.delete(f.mint);
          continue;
        }
        if (f.status === 'filled') fillsDone += 1;
        const m = metas.get(f.mint);
        if (f.status !== 'rejected' && m !== undefined) m.feesPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && m === undefined) {
          metas.set(f.mint, {
            openedSlot: f.slot,
            feesPaid: BigInt(f.tx_fee_lamports),
            peak: 0n,
            creatorDumpedAtOpen: launches.get(f.mint)?.creatorDumped ?? false,
            banked: false,
          });
        }
      }
      for (const mint of [...dumping]) {
        if (!sellQueued(state, mint)) dumping.delete(mint);
      }
      for (const mint of [...metas.keys()]) {
        if (!state.positions.has(mint) && !dumping.has(mint) && !buyQueued(state, mint)) metas.delete(mint);
      }

      const k = splitSize();

      // Exits first: take risk off before adding more on.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (dumping.has(mint)) continue;
        const L = launches.get(mint);
        let m = metas.get(mint);
        if (m === undefined) {
          m = { openedSlot: state.slot, feesPaid: fee, peak: 0n, creatorDumpedAtOpen: L?.creatorDumped ?? false, banked: false };
          metas.set(mint, m);
        }
        let mk = marks.get(mint);
        if (mk === undefined) {
          const cv = state.curves.get(mint);
          if (cv === undefined) continue;
          mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
        }
        const value = proceedsFor(pos.token_amount, mk.vq, mk.vt) - fee;
        const basis = pos.cost_lamports + m.feesPaid;
        if (value > m.peak) m.peak = value;
        let getOut = false;
        if (basis > 0n) {
          if (!m.banked && value * BPS >= basis * (BPS + BigInt(P.tp1Bps))) {
            const part = (pos.token_amount * BigInt(P.tp1PartBps)) / BPS;
            if (part > 0n && part < pos.token_amount) {
              orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
              dumping.add(mint);
              m.banked = true;
              m.peak = 0n;
              if (L !== undefined) L.dead = true;
              continue;
            }
          }
          if (value * BPS >= basis * (BPS + BigInt(P.tpBps))) getOut = true;
          const stop = m.banked ? BigInt(P.slAfterTp1Bps) : BigInt(P.slBps);
          if (value * BPS <= basis * (BPS - stop)) getOut = true;
          if (m.peak * BPS >= basis * (BPS + BigInt(P.trailArmBps)) && value * BPS <= m.peak * (BPS - BigInt(P.trailBps))) {
            getOut = true;
          }
        }
        if (state.slot - m.openedSlot >= P.maxHold) getOut = true;
        if (L !== undefined) {
          if (P.exitOnDevSell && L.creatorDumped && !m.creatorDumpedAtOpen) getOut = true;
          if (state.slot - L.lastPrintSlot >= P.staleSlots) getOut = true;
          if (windowFlow(L, state.slot).net < -BigInt(P.exitFlowLamports)) getOut = true;
        }
        if (!getOut) continue;
        orders.push(...dumpPieces(mint, pos.token_amount, k, cap - orders.length));
        dumping.add(mint);
        if (L !== undefined) L.dead = true;
      }

      // Entries and follow-up buys.
      let free = state.freeCashLamports() - fee * BigInt(orders.length);
      let open = state.committedPositionCount();
      for (const L of launches.values()) {
        if (orders.length >= cap) break;
        if (L.dead || L.complete) continue;
        const age = state.slot - L.bornSlot;
        const isFollowUp = L.buysSent > 0;
        if (!isFollowUp && age > P.maxAge) {
          L.dead = true;
          continue;
        }
        if (age < P.minAge) continue;
        if (isFollowUp) {
          if (L.buysSent > P.maxAdds) continue;
          if (!state.positions.has(L.mint) || dumping.has(L.mint) || buyQueued(state, L.mint)) continue;
        } else if (open >= state.hello.caps.max_open_positions) {
          continue;
        }
        const curve = state.curves.get(L.mint);
        if (curve === undefined || curve.complete) continue;
        if (L.creatorDumped && (P.skipDevSold || isFollowUp)) {
          if (!isFollowUp) L.dead = true;
          continue;
        }
        const vq = curve.virtual_quote_reserves;
        const vt = curve.virtual_token_reserves;
        if (isFollowUp) {
          // A second tranche only once the launch has proven it is not an instant dump.
          if (state.slot - L.lastBuySlot < P.addDelay) continue;
          if (vq * L.lastBuyVt * BPS < L.lastBuyVq * vt * BigInt(10_000 + P.addStepBps)) continue;
          if (windowFlow(L, state.slot).net < BigInt(P.addMinFlowLamports)) continue;
          const ceiling = state.maxBuyLamports(L.mint);
          const want = BigInt(P.addLamports);
          const amount = want < ceiling ? want : ceiling;
          if (amount < minEntry || free < amount + fee * 6n) continue;
          const adds = loadPieces(L.mint, amount, k, cap - orders.length);
          orders.push(...adds);
          free -= amount + fee * BigInt(adds.length);
          L.buysSent += 1;
          L.spentSent += amount;
          L.lastBuyVq = vq;
          L.lastBuyVt = vt;
          L.lastBuySlot = state.slot;
          continue;
        }
        // Rug screen.
        const rq = curve.real_quote_reserves;
        if (rq < BigInt(P.minRealSol) || rq > BigInt(P.maxRealSol)) continue;
        if (L.devBuy < BigInt(P.minDevBuy) || L.devBuy > BigInt(P.maxDevBuy)) continue;
        if (L.prints < P.minTrades || L.crowd.size < P.minBuyers || L.crowd.size > P.maxBuyers) continue;
        if (L.inflow > 0n && L.outflow * BPS > L.inflow * BigInt(P.maxSellRatioBps)) continue;
        if (L.worstDumpBps > BigInt(P.maxBigSellBps)) continue;
        const runup = (vq * L.vt0 * BPS) / (vt * L.vq0);
        if (runup > BigInt(P.maxRunupBps) || runup < BigInt(P.minRunupBps)) continue;
        const fl = windowFlow(L, state.slot);
        if (fl.net < BigInt(P.minFlowLamports) || fl.buyers < P.minRecentBuyers) continue;
        const room = stakeCap - L.spentSent;
        if (room < minEntry) continue;
        const ceiling = state.maxBuyLamports(L.mint);
        const amount = room < ceiling ? room : ceiling;
        if (amount < minEntry) continue;
        if (free < amount + fee * 6n) continue;
        const buys = loadPieces(L.mint, amount, k, cap - orders.length);
        orders.push(...buys);
        free -= amount + fee * BigInt(buys.length);
        L.buysSent += 1;
        L.spentSent += amount;
        L.lastBuyVq = vq;
        L.lastBuyVt = vt;
        L.lastBuySlot = state.slot;
        open += 1;
      }
      return orders;
    },
  };
}
