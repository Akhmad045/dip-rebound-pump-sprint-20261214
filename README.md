# Pump.fun 6H Paper Sprint (Dec 14): Free Entry, Top 10 Paid

[![Bounty](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
[![Rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/Akhmad045/dip-rebound-pump-sprint-20261214/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
[![Reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/Akhmad045/dip-rebound-pump-sprint-20261214/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)

Entry for the make.fun bounty [Pump.fun 6H Paper Sprint (Dec 14): Free Entry, Top 10 Paid](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2):
a deterministic paper-trading bot for the pump.fun replay. Paper money only.

## Strategy

A coin that once held at least 10 SOL of real reserve has proven real demand.
When such a coin later trades 35–85% below that peak reserve while still
holding at least 5 SOL, and buyers are returning — net inflow of at least
0.2 SOL over the last 60 slots, at least two buys from at least two distinct
buyers, the latest trade a buy, and the creator has never sold — the bot
treats the dip as exhaustion rather than death and buys the rebound.

Sizing is staged: a small 0.08 SOL first buy, then 0.20 SOL scale-in adds
(up to 1.5 SOL per coin, always inside the 1%-of-real-reserve per-reply cap)
while the position's liquidation value holds at or above 95% of cost.
Exits are layered: sell 40% at +20%, a trailing stop that arms at +25% and
exits 10% below the best value ratio seen, a hard stop-loss at −12%, a
300-slot time stop, and an immediate exit if the creator sells. Each coin
gets one main entry; there is no re-entry.

Guardrails are handled explicitly: tiny 0.012 SOL probe round trips on
liquid coins pace the distinct-coin count toward the 20-coin minimum
without blocking main entries, and new main positions stop opening when
equity falls below 8.7 SOL. On the kit's dev window the bot grades at
about +2.63 SOL net PnL with guardrails met (provisional; the final runs
on a fresh 6-hour window).

## Determinism

Decisions depend only on the hello/batch/orders protocol data and the slot
clock carried by each batch: no wall clock, no network, no randomness.

## Layout

- `main.ts` — the strategy, speaking `agent-fun/replay/v2` over stdin/stdout.
- `vendor/makefun-bot.ts` — the kit's vendored protocol shim.
- `LICENSE` — MIT.

Referral code: `4g7knchf`
