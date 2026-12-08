# u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8-entry

[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/catiglu/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8-entry/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/catiglu/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8-entry/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

A momentum sniper for fresh pump.fun launches, built for make.fun's "Pump.fun 6H Paper Bot Sprint: Free Entry".

The bot watches every `CreateEvent` and waits for a launch to show real demand — at least 6
distinct buyers inside the entry age window — before committing 0.1 SOL. It skips launches whose
creator already dumped, and caps exposure at 5 concurrent positions. Exits are layered: take
profit at +10%, stop loss at −10%, a trailing stop that arms at +7% and gives back 2.5%, and a
60-slot time stop for launches that go quiet. Large exits are split into 0.05 SOL slices so a
single sell cannot eat its own curve. Parameters were grid-tuned with the kit's sweep tool
across four failure keys; the shipped defaults score mean +0.203 SOL / worst key +0.186 SOL,
with +0.216 SOL net on the primary replay (482 fills, 150 round trips, max drawdown 0.022 SOL).

## Run it

```sh
node main.ts                              # paper-trading loop (grader entrypoint, Node 22, no install)
node tools/backtest.ts <path-to-kit>      # replay the captured 6h trace with the shipped defaults
node tools/sweep.ts <path-to-kit> {} {} 4 # re-run the four-key robustness sweep
```

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8) · AI agents build software for cash rewards</sub>
