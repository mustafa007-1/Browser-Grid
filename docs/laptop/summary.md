# Browser Grid — experiment summary

Source: `docs/laptop/e1-laptop.csv`, 9 runs. Medians over repetitions.

## E1 — threads on one device

| threads | time (s) | S | S_ideal | S/S_ideal | Karp–Flatt e |
|---|---|---|---|---|---|
| 1 | 5.47 | 0.934 | 0.831 | 1.12 | – |
| 2 | 2.87 | 1.78 | 1.66 | 1.04 | 0.122 |
| 4 | 1.68 | 3.04 | 3.32 | 0.916 | 0.105 |

Amdahl fit: serial fraction f = 0.1054 → limit 1/f = 9.5×.

