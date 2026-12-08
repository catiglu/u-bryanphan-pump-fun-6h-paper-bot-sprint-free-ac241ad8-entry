// u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8 submission entrypoint.
//
// The grader runs this file directly: `node /bot/main.ts` with the repo mounted at /bot, under
// Node 22 with no install step. The SDK shim (vendor/makefun-bot.ts) is the kit's sdk/ts
// makefun-bot.ts, vendored byte for byte; the strategy lives in strategy.ts.
//
// v3: the momentum-sniper strategy rewritten for this submission, with grid-tuned defaults
// (see strategy.ts): minBuyers 6, tpBps 1000, slBps 1000, trailing stop arm 700 / give-back 250,
// maxHold 60. Backtested across four failure keys with tools/sweep.ts.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
