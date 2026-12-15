# Browser Grid

**A browser-based volunteer computing platform for parallel task execution.**

Browser Grid turns the laptops and smartphones on a local network into temporary compute nodes, with no software to install. A central coordinator splits a job into small independent tasks and sends them to devices over WebSockets. Each device computes its tasks in parallel with JavaScript Web Workers. A live dashboard shows the connected workers, the progress and the throughput.

This is a Parallel & Distributed Computing (Lab) project at Bahria University Islamabad, Department of Artificial Intelligence.

> **Status: implemented and tested; final report written; real-device evaluation pending.** The coordinator, browser workers, dashboard, fault tolerance, four scheduling policies and the experiment tooling are complete and covered by 38 automated tests. Experiments E1–E6 have been **rehearsed** on a 2-core cloud machine with one real Chrome tab and simulated devices; they still have to be run on the group's laptops and phones (protocol in Appendix A of the report).

## Team

| Role | Name | Enrollment |
|---|---|---|
| Submitted by | Qasim Mustafa | 01-136232-079 |
| Group member | Mustafa Waheed | 01-136232-101 |
| Group member | Abdullah Khan | 01-136232-085 |

## Final report

- [Browser_Grid_Final_Report.pdf](docs/report/Browser_Grid_Final_Report.pdf) (18 pages) and the editable [.docx](docs/report/Browser_Grid_Final_Report.docx): design, implementation, testing, rehearsal results for E1–E6, discussion, the real-device evaluation protocol (Appendix A) and a live demo script (Appendix B).
- Rehearsal data: [docs/rehearsal/](docs/rehearsal/) (CSV, figures and summary tables). Headline numbers on four simulated devices of speed 1, ½, ⅓ and ¼:
  - dynamic scheduling was 1.92× faster than a static equal split;
  - 4-row tasks reached 0.87 of the pool's ideal speedup, while guided self-scheduling performed worst (a speed-weighted variant recovered most of the loss);
  - prefetching did not help on a network with no latency;
  - losing a device at 50% cost 3% with speculative re-execution and 7% without.
  - Every one of the 69 recorded runs reproduced the serial output bit for bit.
- Real hardware so far: E1 on Mustafa's laptop (i7-10510U, 4 cores in a Linux VM) gave a 3.04× speedup on 4 threads (Karp–Flatt e ≈ 0.10), and the serial hash matched the cloud machine's exactly ([docs/laptop/](docs/laptop/)).

## Proposal

- [Browser_Grid_PDC_Proposal.pdf](proposal/Browser_Grid_PDC_Proposal.pdf) (version 2, 7 pages) and the editable [.docx](proposal/Browser_Grid_PDC_Proposal.docx)
- [Browser_Grid_Review_and_Execution_Plan.pdf](docs/Browser_Grid_Review_and_Execution_Plan.pdf) and the editable [.docx](docs/Browser_Grid_Review_and_Execution_Plan.docx). Part A reviews the first version and lists every change made in version 2. Part B is the plan for building, testing and evaluating the system:
  - design decisions and the message protocol;
  - the repository layout;
  - a week-by-week schedule with owners and completion criteria;
  - the test strategy, the experiment protocol and a cut line if time runs short.

## Quick start

Needs Node.js 20 or newer. Everything runs on one laptop (the coordinator) plus any devices on the same network.

```bash
npm install
npm run reference -- --job default    # serial run on this laptop: T1 and the reference hash (~40 s)
npm start                             # prints the dashboard link (with its token) and the join link
```

1. Open the **dashboard** link on the coordinator laptop. It shows a QR code with the join link.
2. On each phone or laptop, scan the QR code or open `http://<coordinator-ip>:8080/join`. The page measures the device's speed and waits for work. Keep it open and in front.
3. Press **Start job** on the dashboard. The image fills in band by band, coloured by iterations or by device. When the job ends, the run table shows the time, the speed-up against T1, S_ideal and whether the output hash matches the serial reference.

No phones at hand? `npm run sim -- --url ws://localhost:8080/ws/worker --devices 3 --slowdown 1,2,4` starts simulated devices (same client code, Node threads instead of Web Workers, optionally slowed down).

**Network.** Campus Wi-Fi usually isolates clients, so devices cannot reach the laptop. Use a phone hotspot or a spare router and connect every device, including the coordinator laptop, to it. Allow Node.js through the laptop's firewall.

**HTTPS (optional, for the screen wake lock).** Some browsers allow the Screen Wake Lock only on HTTPS pages. With a certificate for the laptop's LAN address (for example from `mkcert 192.168.x.y`, installing mkcert's root CA on the phones), start with `npm start -- --cert cert.pem --key key.pem`. Without HTTPS, set the phones' screen timeout to a few minutes during runs instead.

**Coordinator options:** `--port 8080`, `--cert/--key` for HTTPS, `--resume` to continue the last job from its checkpoint after a crash, `--token T` to choose the control token (default: random, printed), `--no-token` to let anyone on the network start jobs.

## Running the experiments

With the devices connected and the reference computed:

```bash
npm run experiment -- --preset all --reps 5 --token <token>   # E1-E6, 5 repetitions after 1 warm-up run
npm run experiment -- --preset E2 --reps 5 --token <token>    # or one experiment at a time
python3 bench/analyse.py                                       # figures in results/figures, tables in results/summary.md
```

| Preset | Runs | Notes |
|---|---|---|
| E1 | 1, 2, 4, 8, 16 threads on the first device that joined (up to its core count) | Amdahl fit and Karp–Flatt serial fraction |
| E2 | 1 … N devices, every thread on each | Speed-up against S_ideal from each device's calibration |
| E3 | Static equal split vs dynamic pull | Static gets no speculation, as a pure baseline |
| E4 | Chunk 1, 4, 16, 64 rows; guided and speed-weighted guided scheduling | Utilisation shows the communication share |
| E5 | Prefetch 0, 1, 2, 4 | |
| E6 | No fault, with and without speculation; one device removed at 50%, with and without speculation; two devices removed (with 3 or more devices) | The removed device reconnects after 1 s but sits out the rest of that job |

Each run appends a row to `results/experiments.csv`: makespan, T1, speed-up, efficiency per thread, S_ideal, capacity efficiency (S / S_ideal), Karp–Flatt e, utilisation (compute time / available thread-time), reassigned tasks, timeouts, speculative copies, duplicates, devices lost, MB received and the hash check. Progress-over-time curves go to `results/timelines/` for the E6 plot. `--job medium` (1024 × 1024, 10,000 iterations, ~5 s serial) or `--job small` runs a quicker rehearsal (run `npm run reference -- --job <name>` first).

## Tests

```bash
npm test            # unit tests + simulated-device tests (37 tests, ~30 s)
npm run test:e2e    # headless Chrome: two browser tabs as workers and the dashboard (needs Chrome; CHROME_PATH to override)
```

The simulated-device tests run the real coordinator and check, for every case, that the assembled output is bit-identical to a serial run: the three scheduling policies; a device closing mid-job; a device that goes silent (suspended page) and is detected by the heartbeat monitor; fault injection with and without rejoining; a coordinator crash resumed from its checkpoint, recomputing only the missing rows; the HTTP API and its token; and the experiment runner. GitHub Actions runs both suites on every push.

## Repository layout

```
coordinator/
  server.js        HTTP + WebSocket server, job life cycle, fault injection, checkpoints, metrics
  scheduler.js     task queue and policies (dynamic, static, guided, weighted), heartbeats, adaptive timeouts,
                   reassignment, speculative copies, exactly-once acceptance (pure logic, no I/O)
  job.js           job validation, result aggregation, SHA-256 of the output
  checkpoint.js    atomic checkpoint files (completed ranges + partial output)
shared/            code that runs in the browser and in Node
  kernels.js       Mandelbrot and Monte Carlo kernels (deterministic IEEE-754 arithmetic)
  protocol.js      message types and binary frame formats
  device-client.js worker-device logic: connection, local queue, prefetch, heartbeats, cancel, rejoin
  pool.js          compute-thread pool (Web Workers or worker_threads)
public/            join page, dashboard, compute worker, styles
bench/             serial reference, simulated devices, experiment runner, analysis (Python)
test/              unit and simulation tests; test/e2e: headless Chrome
docs/report/       final project report (PDF + docx)
docs/rehearsal/    rehearsal CSV, figures and tables used in the report
proposal/, docs/   proposal v2, the review and execution plan, figures and screenshots
```

## Protocol

Workers connect to `/ws/worker`, dashboards to `/ws/dash`. Control messages are JSON text frames; results are binary.

| Message | Direction | Fields |
|---|---|---|
| `hello` | worker → coordinator | `deviceId`, `name`, `cores`, `userAgent` |
| `welcome` | coordinator → worker | `workerId`, `index`, `threads`, current `job` (or null), `jobSeq`, `prefetch` |
| `calibrate` / `calibrated` | both | fixed 384 × 384 task (5,000 iterations) run on all threads, best of two; reply `ms`, `threads` |
| `job` | coordinator → worker | new `job`, `jobSeq`, `prefetch`, `threads` |
| `request` | worker → coordinator | `n` tasks wanted (sent when tasks in hand < threads + prefetch) |
| `tasks` | coordinator → worker | `jobSeq`, `tasks: [{taskId, attempt, start, count}]` (may be empty) |
| `cancel` | coordinator → worker | `jobSeq`, `taskId` (finished elsewhere or timed out) |
| `hb` | worker → coordinator | every 2 s: `busy`, `inHand`, `done`, `idleMs` |
| `leave` | coordinator → worker | fault injection: disconnect, rejoin after `rejoinAfterMs` |
| `done` | coordinator → worker | `jobSeq`, `hash`, `makespanMs` |

**Result frame** (binary, little-endian): `jobSeq` u32, `taskId` u32, `attempt` u16, reserved u16, `computeMs` f32, then the payload (`count` × bytes per unit: one byte per pixel for Mandelbrot, a u32 hit count per block for Monte Carlo). Results of an old job, of unknown tasks or of the wrong size are ignored; the first result of a task wins and later copies are compared with it byte for byte.

**Dashboard:** JSON `state` messages (devices, job summary, throughput timeline, run history) and binary band frames (`jobSeq`, `start`, `count`, `deviceIndex` as u32, then the pixels).

**HTTP API:** `GET /api/state`, `GET /api/history`, `GET /api/job/:seq`, `GET /api/urls`, `GET /api/qr.svg?text=`; `POST /api/job` with `{job, sched, fault, label}` and `POST /api/stop` (both need the token if one is set).

## Problem statement

Parallel and distributed computing is usually practised with MPI or OpenMP on a single lab machine or a managed cluster. These environments hide two properties of real distributed systems:
- **heterogeneity:** devices differ greatly in speed;
- **unreliability:** devices can leave at any moment.

**How can an unreliable, heterogeneous set of everyday devices be organised to execute a parallel workload correctly and efficiently, and how much speedup can such a system achieve in practice?**

**Research questions:**
1. **RQ1.** How close does pull-based dynamic scheduling come to the ideal speedup of a heterogeneous device pool, and how much better is it than a static equal split?
2. **RQ2.** How does task granularity (chunk size) trade communication overhead against load balance, and how much does prefetching hide network latency?
3. **RQ3.** What does fault tolerance cost: how much longer does a job take when devices leave part-way, and is every task still counted exactly once?

## How it works

Browser Grid follows the **master–worker model**. The coordinator holds a queue of tasks. A user opens the project web page (or scans a QR code) and presses **Join**. The device then becomes a worker: it repeatedly requests a task, computes it in the background, returns the result and requests the next one.

The primary workload is **Mandelbrot fractal rendering**: each band of image rows can be computed independently. It is chosen deliberately: the cost of a band varies by orders of magnitude, because bands that cross the set need far more iterations, so it is a genuine test of load balancing. **Monte Carlo estimation of π** is an optional second workload; each task uses its own seeded random-number stream, so a reassigned task produces exactly the same result.

Participation is always voluntary and visible. A device works only while its user keeps the page open, it can leave at any time, and the system never runs hidden computation.

![System architecture: coordinator, browser workers connected over WebSockets, and the live dashboard](docs/figures/architecture.png)
*Figure 1. System architecture: coordinator, browser workers connected over WebSockets, and the live dashboard.*

The coordinator has four parts: the **task queue**, a **pull-based scheduler**, a **heartbeat monitor** and a **result aggregator**. Each worker device holds one WebSocket connection; a small local queue on the page feeds a pool of Web Worker threads, one per available CPU core.

### Task scheduling and fault tolerance

- Each task has an ID and moves through three states: **Pending → Assigned → Completed**. Every assignment records the device, the time and an attempt number.
- Devices receive up to k tasks at a time (**prefetch**), so the next task is already waiting when the previous one finishes.
- Workers send a heartbeat every few seconds; a device that misses several in a row is treated as lost.
- A task's **timeout adapts to its device** (a multiple of that device's average task time), so slow phones are not mistaken for failed ones.
- Tasks of a lost device, and any task that exceeds its timeout, return to Pending and are reassigned with a new attempt number.
- When the queue is empty but tasks are still running, idle devices receive **speculative copies** of the oldest unfinished tasks; the first result wins.
- A result is accepted only once per task ID, so nothing is counted twice.
- The coordinator periodically **checkpoints** completed results, so it can resume a job after a restart.
- At the end, the assembled image's hash is compared with a **serial reference** run.
- **Result cross-checking:** results are deterministic (IEEE-754 arithmetic), so whenever a task is computed twice (speculation or a timeout) the late copy is compared byte for byte with the accepted one, similar to BOINC's redundant computing. Deliberately duplicating a sample of tasks for verification is not implemented.

![Task lifecycle and workflow, including timeout-based reassignment](docs/figures/task-lifecycle.png)
*Figure 2. Task lifecycle and workflow, including timeout-based reassignment.*

![Dynamic load balancing: a fast laptop completes more chunks than a slower phone](docs/figures/load-balancing.png)
*Figure 3. Dynamic load balancing: a fast laptop completes more chunks than a slower phone in the same time window.*

## Objectives

1. Implement a coordinator that decomposes a job into independent tasks, distributes them over WebSockets and assembles a final image that is bit-identical to a serial reference.
2. Implement browser workers that run one Web Worker per CPU core and keep a few tasks in flight (prefetch), so devices do not sit idle waiting for the network.
3. Apply dynamic, pull-based load balancing and show that it finishes jobs faster than a static equal split on a heterogeneous device pool.
4. Provide fault tolerance through heartbeats, adaptive timeouts and task reassignment, so a job finishes correctly, with no task lost or counted twice, when devices leave part-way.
5. Build a live dashboard and evaluate speedup, capacity-normalised efficiency, the effect of chunk size and the cost of failures.

## PDC concepts applied

| Concept | Where it appears in Browser Grid |
|---|---|
| Task decomposition | The image is split into bands of rows. Each band is an independent task, so workers never need to communicate with each other. Band costs are highly uneven, which is what makes scheduling matter. |
| Master–worker model | The coordinator (master) owns the task queue and assembles the output; each browser is a worker. |
| Dynamic load balancing | Workers pull a new task only when idle, so faster devices automatically complete more tasks. A static equal split is the baseline for comparison. |
| Granularity | Chunk size is configurable. Very small chunks increase messaging cost; very large chunks unbalance the end of a job. Guided self-scheduling (chunks shrink as the queue empties) and a speed-weighted variant are compared with fixed sizes. |
| Communication overhead and latency hiding | Results travel as compact binary frames (one byte per pixel), and each device keeps k tasks in flight so computation overlaps communication. |
| Fault tolerance | Heartbeats and adaptive timeouts detect lost or slow workers, and their tasks return to the queue; near the end of a job unfinished tasks are re-executed speculatively, like MapReduce backup tasks. |
| Determinism and verification | Every device computes bit-identical results for the same task, so duplicates are compared by hash and the final image is checked against a serial reference. |
| Performance metrics | Speedup S(p) = T₁ / Tₚ and efficiency E(p) = S(p) / p, compared with Amdahl's Law S(p) = 1 / ((1 − f) + f / p). Because devices differ, results are also compared with the ideal speedup of the actual pool, S_ideal = Σ rᵢ / r_ref (rᵢ = measured solo throughput of device i), and the serial fraction is estimated with the Karp–Flatt metric. |

## Technology

| Technology | What it does | Where it fits |
|---|---|---|
| Node.js + `ws` | Runs the coordinator server | Coordinator laptop: queue, scheduler, heartbeat monitor, aggregator |
| WebSockets | Two-way messaging | Between the coordinator and every worker: tasks, results, heartbeats |
| JavaScript Web Workers | Parallel computation in the browser | Inside each worker device, one thread per core |
| HTML / CSS / JavaScript | Join page and dashboard | Worker devices and the monitoring screen |
| HTML5 Canvas + Chart.js | Draw the fractal and live charts | Dashboard result, throughput and speedup panels |
| Screen Wake Lock API | Keeps a phone's screen on, so the browser does not suspend the worker page | Worker page on phones |
| Seeded PRNG | Reproducible random numbers for the Monte Carlo workload | Monte Carlo tasks |
| QR code | Quick joining | Displayed on the coordinator screen |

Everything runs on a dedicated local Wi-Fi network (a router or phone hotspot), with no database, user accounts or cloud services.

## Methodology

1. **Job definition:** choose the workload and its parameters: image size, iteration limit, chunk size and scheduling policy.
2. **Reference run:** compute the job serially on the coordinator to obtain T₁ and the reference hash.
3. **Task decomposition:** split the job into independent chunks and place them in the task queue.
4. **Worker registration and calibration:** devices join over WebSockets and run a short calibration task, giving each device's solo throughput rᵢ.
5. **Task distribution:** idle workers pull the next pending tasks (dynamic load balancing with prefetch); the static split is used only as the baseline.
6. **Parallel computation:** each device computes its tasks with Web Workers across its CPU cores.
7. **Fault handling:** heartbeats and adaptive timeouts detect failed or slow workers, and their tasks are reassigned.
8. **Aggregation and verification:** the coordinator assembles the output and checks it against the reference hash.
9. **Performance evaluation:** run the experiments below and report speedup, efficiency, capacity efficiency and the Karp–Flatt serial fraction.

## Evaluation plan

All experiments use the Mandelbrot workload at 2048 × 2048 pixels with an iteration limit of 20,000, split into 16-row bands unless stated otherwise. Each configuration is run five times after one discarded warm-up run, on the same dedicated Wi-Fi network, and the median and spread are reported.

| ID | Experiment | Varied | Measured |
|---|---|---|---|
| E1 | Single-device scaling | Web Worker threads on one laptop: 1, 2, 4, … up to its core count | Time, speedup, efficiency; Amdahl fit and Karp–Flatt serial fraction |
| E2 | Multi-device scaling | Number of devices, from 1 up to all available laptops and phones | Speedup against S_ideal, capacity efficiency, share of tasks per device |
| E3 | Scheduling policy | Static equal split vs dynamic pull | Makespan, idle time per device |
| E4 | Granularity | Chunk size 1, 4, 16 and 64 rows; guided self-scheduling | Makespan, communication share of time, length of the job's tail |
| E5 | Latency hiding | Prefetch depth k = 1, 2, 4 | Device idle time between tasks, makespan |
| E6 | Fault injection | Close 1 (then 2) of N devices at about 50% progress | Extra time vs a fault-free run, reassigned tasks, output hash |

**Preliminary kernel benchmark** (single thread, Node.js, cloud test machine):
- **Chosen job:** about 37 s on one thread but only 4 MiB of results, so computation dominates transfer even over Wi-Fi. A 4096 × 4096 image at 1,000 iterations computes in about 7 s but produces 16 MiB, which would make communication dominant.
- **Band costs:** from about 0.1 ms to 1 s. A static contiguous split of the 128 bands among 4 equal workers would leave the slowest with 1.96 times its fair share, capping the speedup at 2.04. This is the imbalance dynamic scheduling is designed to remove.

## Expected outcomes

- A working browser-based master–worker distributed computing platform whose output is verified against a serial reference.
- Parallel execution of at least one workload across multiple heterogeneous devices.
- Dynamic load balancing with prefetching, compared quantitatively with static partitioning.
- Fault-tolerant execution in which no task is lost or counted twice when devices leave.
- A live monitoring dashboard.
- A performance evaluation reporting speedup, efficiency, capacity efficiency, the effects of chunk size and prefetch depth, and the cost of failures, discussed with reference to Amdahl's Law.

![Illustrative dashboard mockup (conceptual only)](docs/figures/dashboard-mockup.png)
*Figure 4. Illustrative dashboard mockup (conceptual only). The speedup panel shows theoretical curves, not measured results.*

## Work plan

| Phase | Week | Work | Milestone |
|---|---|---|---|
| 1. Core system | 1 | Coordinator, task queue, message protocol, Mandelbrot kernel, serial reference and hash; Wi-Fi connectivity test | One laptop renders a correct image through the coordinator |
| 2. Parallel workers | 2 | Web Worker pool, prefetch, join page with QR code, multi-device runs | A correct image from several devices |
| 3. Robustness and baselines | 3 | Heartbeats, adaptive timeouts, reassignment, speculative tail, checkpointing, static split, guided chunks | A fault-injection run finishes with a matching hash |
| 4. Dashboard and evaluation | 4 | Live dashboard, device calibration, experiments E1–E6 | Measurements and charts |
| 5. Report and demo | 5 | Analysis, final report, live demonstration | Final submission |

Weeks are counted from the project start. Owners, completion criteria and the test strategy are in the [execution plan](docs/Browser_Grid_Review_and_Execution_Plan.pdf).

**Progress:** phases 1–3 are implemented and tested, and the phase 4 dashboard, calibration and experiment tooling are in place. Still to do: the Wi-Fi connectivity test with real phones, experiments E1–E6 on the group's devices, the report and the demo.

## Scope, limitations and risks

| Included | Not included |
|---|---|
| Coordinator server and browser-based workers; task decomposition and task queue | Internet-scale deployment; user accounts or authentication |
| Dynamic load balancing; heartbeat-based failure detection and reassignment | Payment or reward systems for volunteers; GPU computing (WebGPU) |
| One primary workload (optional second); live dashboard and performance measurements | Running arbitrary user-submitted code; hidden computation without consent |

| Risk | Mitigation |
|---|---|
| Campus Wi-Fi often blocks traffic between devices (client isolation) | Run on a dedicated router or phone hotspot; test connectivity in Week 1 |
| Mobile browsers suspend background pages and their workers | Screen Wake Lock on the worker page; users keep the page in front; heartbeats detect suspended devices |
| The wake lock is available only on secure (HTTPS) pages in some browsers, and the LAN page is plain HTTP | Serve the page over HTTPS with a locally trusted certificate, or lengthen phone screen timeouts during runs |
| Wi-Fi bandwidth and latency | Binary results, prefetching and a compute-heavy job; communication time is measured separately |
| Results depend on which devices are present | Calibrate every device and report capacity efficiency against S_ideal, with the device list |
| Phones heat up, throttle and use battery | Keep runs short, keep phones charging, watch per-device throughput |
| The coordinator is a single point of failure | Periodic checkpoints let a restarted coordinator resume the job |

**Limitations:** very small tasks cannot speed up over Wi-Fi, results are specific to the devices present, and even with checkpointing a coordinator failure pauses the job until it restarts.

## References

1. D. P. Anderson, "BOINC: A system for public-resource computing and storage," *Proc. 5th IEEE/ACM Int. Workshop on Grid Computing*, 2004, pp. 4–10, doi: 10.1109/GRID.2004.14.
2. L. F. G. Sarmenta, "Bayanihan: Web-based volunteer computing using Java," *Lecture Notes in Computer Science*, vol. 1368, Springer, 1998, pp. 444–461.
3. G. M. Amdahl, "Validity of the single processor approach to achieving large scale computing capabilities," *Proc. AFIPS Spring Joint Computer Conf.*, 1967, pp. 483–485.
4. I. Fette and A. Melnikov, "The WebSocket Protocol," IETF RFC 6455, Dec. 2011. https://datatracker.ietf.org/doc/rfc6455
5. MDN Web Docs, "Web Workers API." https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API
6. MDN Web Docs, "The WebSocket API (WebSockets)." https://developer.mozilla.org/en-US/docs/Web/API/WebSockets_API
7. A. Grama, A. Gupta, G. Karypis, and V. Kumar, *Introduction to Parallel Computing*, 2nd ed., Addison-Wesley, 2003.
8. C. D. Polychronopoulos and D. J. Kuck, "Guided self-scheduling: A practical scheduling scheme for parallel supercomputers," *IEEE Trans. Comput.*, vol. C-36, no. 12, pp. 1425–1439, Dec. 1987.
9. J. Dean and S. Ghemawat, "MapReduce: Simplified data processing on large clusters," *Proc. 6th USENIX OSDI*, 2004, pp. 137–150.
10. A. H. Karp and H. P. Flatt, "Measuring parallel processor performance," *Commun. ACM*, vol. 33, no. 5, pp. 539–543, May 1990.
11. MDN Web Docs, "Screen Wake Lock API." https://developer.mozilla.org/docs/Web/API/Screen_Wake_Lock_API
