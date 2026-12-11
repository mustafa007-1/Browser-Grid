# Browser Grid

**A browser-based volunteer computing platform for parallel task execution.**

Browser Grid turns the laptops and smartphones on a local network into temporary compute nodes, with no software to install. A central coordinator splits a job into small independent tasks and sends them to devices over WebSockets. Each device computes its tasks in parallel with JavaScript Web Workers. A live dashboard shows the connected workers, the progress and the throughput.

This is a Parallel & Distributed Computing (Lab) project at Bahria University Islamabad, Department of Artificial Intelligence.

> **Status: proposal stage.** This repository currently holds the project proposal. No implementation or measurements exist yet; every result will come from the evaluation stage.

## Team

| Role | Name | Enrollment |
|---|---|---|
| Submitted by | Qasim Mustafa | 01-136232-079 |
| Group member | Mustafa Waheed | 01-136232-101 |
| Group member | Abdullah Khan | 01-136232-085 |

## Proposal

- [Browser_Grid_PDC_Proposal.pdf](proposal/Browser_Grid_PDC_Proposal.pdf) (4 pages)
- [Browser_Grid_PDC_Proposal.docx](proposal/Browser_Grid_PDC_Proposal.docx) (editable)

## Problem statement

Parallel and distributed computing is usually practised with MPI or OpenMP on a single lab machine or a managed cluster. These environments hide two properties of real distributed systems:
- **heterogeneity:** devices differ greatly in speed;
- **unreliability:** devices can leave at any moment.

**How can an unreliable, heterogeneous set of everyday devices be organised to execute a parallel workload correctly and efficiently, and how much speedup can such a system achieve in practice?**

## How it works

Browser Grid follows the **master–worker model**. The coordinator holds a queue of tasks. A user opens the project web page (or scans a QR code) and presses **Join**. The device then becomes a worker: it repeatedly requests a task, computes it in the background, returns the result and requests the next one.

The primary workload is **Mandelbrot fractal rendering**: each band of image rows can be computed independently, which makes progress easy to see. **Monte Carlo estimation of π** is an optional second workload.

Participation is always voluntary and visible. A device works only while its user keeps the page open, it can leave at any time, and the system never runs hidden computation.

![System architecture: coordinator, browser workers connected over WebSockets, and the live dashboard](docs/figures/architecture.png)
*Figure 1. System architecture: coordinator, browser workers connected over WebSockets, and the live dashboard.*

The coordinator has four parts: the **task queue**, a **pull-based scheduler**, a **heartbeat monitor** and a **result aggregator**. Worker devices run one Web Worker thread per available CPU core.

### Task scheduling and fault tolerance

- Each task moves through three states: **Pending → Assigned → Completed**.
- When a worker requests work, the coordinator assigns the next pending task and records the time.
- Workers send a short heartbeat at a fixed interval while they are connected.
- If the heartbeats stop, or a task is not returned within a timeout, the task returns to Pending and goes to another worker.
- A late result for a task that is already completed is ignored, so no result is counted twice.
- When every task is completed, the aggregator assembles the final output.
- **Optional result verification:** a small random sample of tasks is computed by two different workers and compared, similar to BOINC's redundant computing. Mismatches are flagged on the dashboard.

![Task lifecycle and workflow, including timeout-based reassignment](docs/figures/task-lifecycle.png)
*Figure 2. Task lifecycle and workflow, including timeout-based reassignment.*

![Dynamic load balancing: a fast laptop completes more chunks than a slower phone](docs/figures/load-balancing.png)
*Figure 3. Dynamic load balancing: a fast laptop completes more chunks than a slower phone in the same time window.*

## Objectives

1. Implement a coordinator that decomposes a job into independent tasks and distributes them over WebSockets.
2. Implement browser workers that use Web Workers to compute tasks on multiple CPU cores.
3. Apply dynamic, pull-based load balancing across devices of different speeds.
4. Provide fault tolerance through heartbeats, timeouts and task reassignment.
5. Build a live dashboard and evaluate speedup, efficiency and the effect of chunk size.

## PDC concepts applied

| Concept | Where it appears in Browser Grid |
|---|---|
| Task decomposition | The image is split into bands of rows. Each band is an independent task, so workers never need to communicate with each other. |
| Master–worker model | The coordinator (master) owns the task queue and assembles the output; each browser is a worker. |
| Dynamic load balancing | Workers pull a new task only when idle, so faster devices automatically complete more tasks. |
| Granularity | Chunk size is configurable. Very small chunks increase messaging cost; very large chunks reduce balance near the end of a job. |
| Communication overhead | Every task needs a request, a task message and a result message; network time is compared with compute time. |
| Fault tolerance | Heartbeats and timeouts detect lost workers, and their unfinished tasks return to the queue. |
| Performance metrics | Speedup S(p) = T₁ / Tₚ and efficiency E(p) = S(p) / p, compared with Amdahl's Law S(p) = 1 / ((1 − f) + f / p), where f is the parallel fraction of the job. |

## Technology

| Technology | What it will do | Where it fits |
|---|---|---|
| Node.js + `ws` | Runs the coordinator server | Coordinator laptop: queue, scheduler, heartbeat monitor, aggregator |
| WebSockets | Two-way messaging | Between the coordinator and every worker: tasks, results, heartbeats |
| JavaScript Web Workers | Parallel computation in the browser | Inside each worker device, one thread per core |
| HTML / CSS / JavaScript | Join page and dashboard | Worker devices and the monitoring screen |
| HTML5 Canvas + Chart.js | Draw the fractal and live charts | Dashboard result, throughput and speedup panels |
| QR code | Quick joining | Displayed on the coordinator screen |

Everything runs on a local Wi-Fi network, with no database, user accounts or cloud services.

## Methodology

1. **Job definition:** choose the workload and its parameters, such as image size and iteration limit.
2. **Task decomposition:** split the job into independent chunks and place them in the task queue.
3. **Worker registration:** devices open the page, press Join and connect over WebSockets.
4. **Task distribution:** idle workers pull the next pending task (dynamic load balancing).
5. **Parallel computation:** each worker computes its task with Web Workers across its CPU cores.
6. **Fault handling:** heartbeats and timeouts detect failed workers, and their tasks are reassigned.
7. **Result aggregation:** the coordinator places each partial result into the final output.
8. **Performance evaluation:** measure execution time, speedup and efficiency for different numbers of workers and chunk sizes, with single-device execution as the baseline.

## Expected outcomes

- A working browser-based master–worker distributed computing platform.
- Parallel execution of at least one workload across multiple heterogeneous devices.
- Dynamic load balancing and fault-tolerant task reassignment.
- A live monitoring dashboard.
- A performance evaluation comparing single-device and multi-device execution:
  - speedup and efficiency;
  - the effect of chunk size;
  - a discussion with reference to Amdahl's Law.

![Illustrative dashboard mockup (conceptual only)](docs/figures/dashboard-mockup.png)
*Figure 4. Illustrative dashboard mockup (conceptual only). The speedup panel shows theoretical curves, not measured results.*

## Scope and limitations

| Included | Not included |
|---|---|
| Coordinator server and browser-based workers; task decomposition and task queue | Internet-scale deployment; user accounts or authentication |
| Dynamic load balancing; heartbeat-based failure detection and reassignment | Payment or reward systems for volunteers; GPU computing (WebGPU) |
| One primary workload (optional second); live dashboard and performance measurements | Running arbitrary user-submitted code; hidden computation without consent |

**Limitations:**
- Wi-Fi latency adds communication overhead, so very small tasks may not speed up.
- Mobile browsers may throttle or pause background pages, so phones must keep the page open, and computing uses their battery.
- Device speeds vary widely, so results depend on the devices present.
- The coordinator is a single point of failure: if it stops, the job stops.

## References

1. D. P. Anderson, "BOINC: A system for public-resource computing and storage," *Proc. 5th IEEE/ACM Int. Workshop on Grid Computing*, 2004, pp. 4–10, doi: 10.1109/GRID.2004.14.
2. L. F. G. Sarmenta, "Bayanihan: Web-based volunteer computing using Java," *Lecture Notes in Computer Science*, vol. 1368, Springer, 1998, pp. 444–461.
3. G. M. Amdahl, "Validity of the single processor approach to achieving large scale computing capabilities," *Proc. AFIPS Spring Joint Computer Conf.*, 1967, pp. 483–485.
4. I. Fette and A. Melnikov, "The WebSocket Protocol," IETF RFC 6455, Dec. 2011. https://datatracker.ietf.org/doc/rfc6455
5. MDN Web Docs, "Web Workers API." https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API
6. MDN Web Docs, "The WebSocket API (WebSockets)." https://developer.mozilla.org/en-US/docs/Web/API/WebSockets_API
7. A. Grama, A. Gupta, G. Karypis, and V. Kumar, *Introduction to Parallel Computing*, 2nd ed., Addison-Wesley, 2003.
