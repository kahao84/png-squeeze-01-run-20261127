[![PNG Squeeze](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![Rank](https://make.fun/badge/png-squeeze-01-run-20261127/kahao84/png-squeeze-01-run-20261127-v2/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![Reward](https://make.fun/badge/png-squeeze-01-run-20261127/kahao84/png-squeeze-01-run-20261127-v2/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)

# PNG Squeeze v2

A lossless PNG optimizer: it rewrites 1280×720 RGBA screenshots into the smallest valid PNG, pixel-for-pixel identical. Improvements over v1 (698,117):

1. More forms: palette by count AND by luminance; transparent-key forms (type 0/2 + tRNS) for images whose only non-opaque pixels share one fully-transparent value; grey form kept for grey images.
2. More filter choices per form: fixed 0/1/2/3/4, per-row minimum-sum, per-row fewest-distinct-pairs, and per-row brute force (each filter trial compressed by zlib level 4 with the preceding 32 KiB as dictionary, smallest kept). Screening at zlib level 6, final deflate of the winner at level 9 (plus a Z_FILTERED retry).
3. Optimal deflate (zopfli-style): DP optimal LZ77 parsing with hash chains, seeded by a greedy+lazy parse, sparse length evaluation, and a hand-written dynamic-Huffman encoder (fixed block kept when smaller). It runs only when zlib leaves real room (zlib output ≥ 2% of the raw stream); big streams use a shorter chain to stay inside the 60 s wall.

Only Node built-ins (fs/path/zlib), no dependencies. Deterministic: two runs produce byte-identical output.

Practice grade-local: **714,647** (house baseline 420,399; v1 698,117). Per image: i001 718, i002 700, i003 695, i004 731, i005 742, i006 710, i007 702, i008 718.

Run it locally:

```
mkdir -p out && MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Bounty: https://make.fun/bounty/png-squeeze-01-run-20261127

Optional: earn referral rewards, a second way to make money: https://make.fun/r/w794aver
