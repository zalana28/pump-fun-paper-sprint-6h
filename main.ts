// Pump.fun Paper Sprint (6h): selective crowd-momentum bot for the house
// pumpfun-replay/v2 harness. The grader runs `node /bot/main.ts`; strategy
// logic lives in strategy.ts and the wire shim is vendored in vendor/.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy } from './strategy.ts';

await runBot(createStrategy());
