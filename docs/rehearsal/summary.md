# Browser Grid — rehearsal summary

> Rehearsal on a 2-vCPU cloud VM: E1 with one headless Chrome tab, E2–E6 with four simulated devices (slowdown 1×–4×), loopback network, job 1024 × 1024 at 10,000 iterations. Not the real-device evaluation; see Section 6 of the [final report](../report/Browser_Grid_Final_Report.pdf).

Source: `docs/rehearsal/experiments.csv`, 69 runs. Medians over repetitions.

## E1 — threads on one device

| threads | time (s) | S | S_ideal | S/S_ideal | Karp–Flatt e |
|---|---|---|---|---|---|
| 1 | 4.53 | 1.05 | 0.872 | 1.2 | – |
| 2 | 2.81 | 1.69 | 1.74 | 0.967 | 0.186 |

## E2 — number of devices

| devices | threads | time (s) | S | S_ideal | S/S_ideal | Karp–Flatt e |
|---|---|---|---|---|---|---|
| 1 | 1 | 4.58 | 1.03 | 0.993 | 1.04 | – |
| 2 | 2 | 3.07 | 1.54 | 1.46 | 1.06 | 0.295 |
| 3 | 3 | 3.37 | 1.41 | 1.77 | 0.795 | 0.565 |
| 4 | 4 | 3.35 | 1.41 | 2 | 0.706 | 0.609 |

Amdahl fit: serial fraction f = 0.5462 → limit 1/f = 1.8×.

## E3: static split vs dynamic scheduling

| run | reps | time (s) | min | max | S | S/S_ideal | utilisation | reassigned | spec. copies | duplicates | MB in |
|---|---|---|---|---|---|---|---|---|---|---|---|
| static | 3 | 6.76 | 6.71 | 6.84 | 0.702 | 0.35 | 0.422 | 0 | 0 | 0 | 1 |
| dynamic | 3 | 3.53 | 2.97 | 3.59 | 1.34 | 0.671 | 0.795 | 0 | 9 | 0 | 1 |

Dynamic scheduling is 1.92× faster than the static equal split.

## E4: task size

| run | reps | time (s) | min | max | S | S/S_ideal | utilisation | reassigned | spec. copies | duplicates | MB in |
|---|---|---|---|---|---|---|---|---|---|---|---|
| chunk=1 | 3 | 3.03 | 2.87 | 3.13 | 1.56 | 0.802 | 0.859 | 0 | 9 | 1 | 1.02 |
| chunk=4 | 3 | 2.81 | 2.79 | 2.85 | 1.69 | 0.866 | 0.947 | 0 | 6 | 0 | 1 |
| chunk=16 | 3 | 3.44 | 3.27 | 3.58 | 1.38 | 0.706 | 0.744 | 0 | 9 | 0 | 1 |
| chunk=64 | 3 | 5.07 | 4.86 | 5.13 | 0.934 | 0.479 | 0.53 | 0 | 9 | 0 | 1 |
| guided | 3 | 5.83 | 5.42 | 5.85 | 0.814 | 0.417 | 0.458 | 0 | 6 | 0 | 1 |
| weighted | 3 | 3.87 | 3.67 | 3.97 | 1.22 | 0.628 | 0.571 | 0 | 6 | 0 | 1 |

## E5: prefetch depth

| run | reps | time (s) | min | max | S | S/S_ideal | utilisation | reassigned | spec. copies | duplicates | MB in |
|---|---|---|---|---|---|---|---|---|---|---|---|
| prefetch=0 | 3 | 2.94 | 2.75 | 2.96 | 1.61 | 0.819 | 0.924 | 0 | 2 | 0 | 1 |
| prefetch=1 | 3 | 3.02 | 2.92 | 3.08 | 1.57 | 0.797 | 0.814 | 0 | 5 | 0 | 1 |
| prefetch=2 | 3 | 3.56 | 3.56 | 3.63 | 1.33 | 0.675 | 0.685 | 0 | 9 | 0 | 1 |
| prefetch=4 | 3 | 3.49 | 3.21 | 4.03 | 1.36 | 0.689 | 0.661 | 0 | 15 | 0 | 1 |

## E6: devices removed at 50% progress

| run | reps | time (s) | min | max | S | S/S_ideal | utilisation | reassigned | spec. copies | duplicates | MB in |
|---|---|---|---|---|---|---|---|---|---|---|---|
| no fault | 3 | 3.19 | 2.98 | 3.42 | 1.49 | 0.763 | 0.811 | 0 | 9 | 0 | 1 |
| no fault, speculation off | 3 | 3.94 | 3.79 | 4.15 | 1.2 | 0.649 | 0.784 | 0 | 0 | 0 | 1 |
| fault, speculation on | 3 | 3.27 | 3.23 | 3.3 | 1.45 | 0.754 | 0.758 | 3 | 6 | 0 | 1 |
| fault, speculation off | 3 | 4.24 | 3.39 | 4.43 | 1.12 | 0.578 | 0.667 | 3 | 0 | 0 | 1 |
| two faults | 3 | 3.66 | 3.04 | 3.7 | 1.29 | 0.675 | 0.675 | 5 | 3 | 0 | 1 |

