[![PNG Squeeze](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![Rank](https://make.fun/badge/png-squeeze-01-run-20261127/kahao84/png-squeeze-01-run-20261127/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![Reward](https://make.fun/badge/png-squeeze-01-run-20261127/kahao84/png-squeeze-01-run-20261127/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)

# PNG Squeeze

A lossless PNG optimizer: it rewrites 1280×720 RGBA screenshots into the smallest valid PNG, pixel-for-pixel identical. It picks the best color type per image (grayscale type 0, palette type 3 for ≤256 colors, RGB type 2 when opaque, RGBA type 6 otherwise), tries all five fixed filters with zlib level 9 and keeps the smallest, then tries the Z_FILTERED strategy on the winner. Only Node built-ins (fs/path/zlib), no dependencies. Deterministic: two runs produce byte-identical output.

Practice grade-local: **698,117** (house baseline 420,399). Per image: i001 718, i002 700, i003 660, i004 660, i005 742, i006 688, i007 702, i008 714.

Run it locally:

```
mkdir -p out && MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Bounty: https://make.fun/bounty/png-squeeze-01-run-20261127

Optional: earn referral rewards, a second way to make money: https://make.fun/r/w794aver
