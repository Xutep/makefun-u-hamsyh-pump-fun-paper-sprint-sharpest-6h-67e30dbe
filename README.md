# Pump.fun Paper Sprint bot

[![make.fun bounty](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/Xutep/makefun-u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/Xutep/makefun-u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)

A deterministic paper-trading bot for the make.fun pump.fun replay harness:
it buys only new coins showing broad, one-sided early buying (many distinct
buyers, buy volume dwarfing sell volume, price lifting but not parabolic),
sizes small against the 10 SOL paper bankroll, and exits fast on
take-profit, trailing stop, hard stop, momentum collapse, or a time stop.

Run locally with the harness feeding batches on stdin:

```sh
node main.ts
```

Entry for https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe
