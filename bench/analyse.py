"""Turn results/experiments.csv into the report's tables and figures.

    python3 bench/analyse.py                      # all experiments in results/experiments.csv
    python3 bench/analyse.py --csv other.csv --out results/figures --summary results/summary.md --job default

For every configuration the median of the repetitions is used (min/max shown as error bars).
Outputs: results/figures/E*.png and results/summary.md (tables to paste into the report).
Needs pandas, numpy, matplotlib.
"""
import argparse
import json
import os
import textwrap

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
BLUE, ORANGE, GREEN, GREY, RED = "#1f5fbf", "#d97706", "#1d7a46", "#8a93a3", "#b3261e"

plt.rcParams.update({"figure.dpi": 130, "axes.spines.top": False, "axes.spines.right": False,
                     "axes.grid": True, "grid.alpha": 0.3, "font.size": 10})


def amdahl(p, f):
    """Speed-up with serial fraction f on p processors."""
    return 1.0 / (f + (1.0 - f) / p)


def fit_amdahl(p, s):
    """Least-squares serial fraction f in [0, 1] (grid search: robust and dependency-free)."""
    fs = np.linspace(0, 1, 10001)
    err = [np.sum((amdahl(p, f) - s) ** 2) for f in fs]
    return float(fs[int(np.argmin(err))])


def karp_flatt(s, p):
    with np.errstate(divide="ignore", invalid="ignore"):
        return np.where(p > 1, (1 / s - 1 / p) / (1 - 1 / p), np.nan)


def summarise(df, key):
    g = df.groupby(key, sort=False)
    out = g.agg(n=("makespan_s", "size"), time=("makespan_s", "median"), tmin=("makespan_s", "min"),
                tmax=("makespan_s", "max"), speedup=("speedup", "median"), s_ideal=("s_ideal", "median"),
                cap=("capacity_efficiency", "median"), threads=("threads", "median"), devices=("devices", "median"),
                reassigned=("reassigned", "median"), spec=("speculative_copies", "median"),
                dup=("duplicates", "median"), mb=("mb_in", "median"), util=("utilisation", "median"))
    return out.reset_index()


def table(df, cols, headers):
    lines = ["| " + " | ".join(headers) + " |", "|" + "---|" * len(headers)]
    for _, r in df.iterrows():
        cells = []
        for c in cols:
            v = r[c]
            cells.append(f"{v:.3g}" if isinstance(v, (float, np.floating)) and not np.isnan(v) else
                         ("–" if isinstance(v, float) and np.isnan(v) else str(v)))
        lines.append("| " + " | ".join(cells) + " |")
    return "\n".join(lines)


def bar_with_range(ax, labels, s, color):
    x = np.arange(len(labels))
    ax.bar(x, s["time"], color=color, width=0.6)
    ax.errorbar(x, s["time"], yerr=[s["time"] - s["tmin"], s["tmax"] - s["time"]], fmt="none", ecolor="#333", capsize=3, lw=1)
    ax.set_xticks(x, [textwrap.fill(str(l), 13) for l in labels], fontsize=8.5)
    ax.set_ylabel("makespan (s)")
    ax.grid(axis="x", visible=False)


def scaling_plot(s, xcol, xlabel, title, path, md):
    p = s[xcol].to_numpy(dtype=float)
    sp = s["speedup"].to_numpy(dtype=float)
    fig, axes = plt.subplots(1, 2, figsize=(10, 3.8))
    ax = axes[0]
    ax.plot(p, sp, "o-", color=BLUE, label="measured S")
    if s["s_ideal"].notna().all():
        ax.plot(p, s["s_ideal"], "s--", color=GREEN, label="S_ideal (Σ device speeds)")
    threads = s["threads"].to_numpy(dtype=float)
    ax.plot(p, threads, ":", color=GREY, label="linear in threads")
    f = None
    if np.isfinite(sp).all() and len(set(threads)) >= 3:
        f = fit_amdahl(threads, sp)
        grid = np.linspace(threads.min(), threads.max(), 100)
        ax.plot(np.interp(grid, threads, p), amdahl(grid, f), "-", color=ORANGE, alpha=0.8, label=f"Amdahl fit, f = {f:.3f}")
    ax.set_xticks(p, [str(int(v)) for v in p])
    ax.set_xlabel(xlabel); ax.set_ylabel("speed-up vs T1"); ax.set_title(title); ax.legend(fontsize=8)
    ax = axes[1]
    kf = karp_flatt(sp, threads)
    ax.bar(np.arange(len(p)), np.nan_to_num(kf), color=ORANGE, width=0.6)
    ax.set_xticks(np.arange(len(p)), [str(int(v)) for v in p])
    ax.set_xlabel(xlabel); ax.set_ylabel("Karp–Flatt e"); ax.set_title("experimentally determined serial fraction")
    fig.tight_layout(); fig.savefig(path); plt.close(fig)
    cols, heads = [xcol, "threads", "time", "speedup", "s_ideal", "cap", "kf"], \
        [xlabel, "threads", "time (s)", "S", "S_ideal", "S/S_ideal", "Karp–Flatt e"]
    if xcol == "threads_per_device":
        cols, heads = cols[:1] + cols[2:], heads[:1] + heads[2:]
    md.append(table(s.assign(kf=kf), cols, heads))
    if f is not None:
        md.append(f"\nAmdahl fit: serial fraction f = {f:.4f} → limit 1/f = {('∞' if f == 0 else f'{1 / f:.1f}')}×.")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--csv", default=os.path.join(ROOT, "results", "experiments.csv"))
    ap.add_argument("--out", default=os.path.join(ROOT, "results", "figures"))
    ap.add_argument("--summary", default=os.path.join(ROOT, "results", "summary.md"))
    ap.add_argument("--job", default=None, help="only rows for this named job")
    a = ap.parse_args()
    df = pd.read_csv(a.csv)
    if a.job:
        df = df[df["job"] == a.job]
    if df.empty:
        raise SystemExit("no rows to analyse")
    bad = df[df["hash_match"].astype(str).str.lower() == "false"]
    if len(bad):
        print(f"WARNING: {len(bad)} runs did not reproduce the serial result; they are excluded")
        df = df.drop(bad.index)
    os.makedirs(a.out, exist_ok=True)
    md = ["# Browser Grid — experiment summary", "",
          f"Source: `{os.path.relpath(a.csv, ROOT)}`, {len(df)} runs. Medians over repetitions.", ""]
    made = []

    if (df.experiment == "E1").any():
        s = summarise(df[df.experiment == "E1"], ["threads_per_device"])
        md += ["## E1 — threads on one device", ""]
        scaling_plot(s, "threads_per_device", "threads", "E1: one device, more threads", os.path.join(a.out, "E1_threads.png"), md)
        made.append("E1_threads.png"); md.append("")

    if (df.experiment == "E2").any():
        s = summarise(df[df.experiment == "E2"], ["max_devices"])
        s["max_devices"] = s["devices"]
        md += ["## E2 — number of devices", ""]
        scaling_plot(s, "max_devices", "devices", "E2: more devices", os.path.join(a.out, "E2_devices.png"), md)
        made.append("E2_devices.png"); md.append("")

    for exp, key, title, fname, color in [
        ("E3", "run", "E3: static split vs dynamic scheduling", "E3_static_vs_dynamic.png", BLUE),
        ("E4", "run", "E4: task size", "E4_chunk.png", ORANGE),
        ("E5", "run", "E5: prefetch depth", "E5_prefetch.png", GREEN),
        ("E6", "run", "E6: devices removed at 50% progress", "E6_fault.png", RED),
    ]:
        sub = df[df.experiment == exp]
        if sub.empty:
            continue
        s = summarise(sub, [key])
        if exp == "E6":                       # fault-free baselines first, then the fault runs
            order = ["no fault", "no fault, speculation off", "fault, speculation on", "fault, speculation off", "two faults"]
            s = s.assign(_o=s[key].map(lambda v: order.index(v) if v in order else 99)).sort_values("_o").drop(columns="_o").reset_index(drop=True)
        fig, ax = plt.subplots(figsize=(6.5, 3.6))
        bar_with_range(ax, list(s[key]), s, color)
        for i, r in s.iterrows():
            if pd.notna(r["speedup"]):
                ax.text(i, r["tmax"], f"S={r['speedup']:.2f}", ha="center", va="bottom", fontsize=8)
        ax.set_title(title)
        fig.tight_layout(); fig.savefig(os.path.join(a.out, fname)); plt.close(fig)
        made.append(fname)
        md += [f"## {title}", "", table(s, [key, "n", "time", "tmin", "tmax", "speedup", "cap", "util", "reassigned", "spec", "dup", "mb"],
                                         ["run", "reps", "time (s)", "min", "max", "S", "S/S_ideal", "utilisation", "reassigned",
                                          "spec. copies", "duplicates", "MB in"]), ""]
        if exp == "E3" and {"static", "dynamic"} <= set(s[key]):
            st = s.set_index(key).loc["static", "time"]
            dy = s.set_index(key).loc["dynamic", "time"]
            md.append(f"Dynamic scheduling is {st / dy:.2f}× faster than the static equal split.\n")

    # E6 progress curves: units done over time, fault marked
    e6 = df[(df.experiment == "E6") & df["timeline_file"].notna()]
    if not e6.empty:
        fig, ax = plt.subplots(figsize=(6.5, 3.6))
        colors = {}
        for _, r in e6.drop_duplicates("run", keep="last").iterrows():
            path = os.path.join(ROOT, "results", r["timeline_file"])
            if not os.path.exists(path):
                continue
            with open(path) as fh:
                tl = json.load(fh)
            t = np.array([pt["t"] for pt in tl["points"]]) / 1000
            u = np.array([pt["units"] for pt in tl["points"]]) / tl["totalUnits"] * 100
            line, = ax.plot(t, u, label=r["run"])
            colors[r["run"]] = line.get_color()
            fault = tl.get("fault") or {}
            if fault.get("atMs") is not None:
                ax.axvline(fault["atMs"] / 1000, color=line.get_color(), ls=":", lw=1)
        ax.set_xlabel("time (s)"); ax.set_ylabel("progress (%)"); ax.set_title("E6: progress with a device removed (dotted = fault)")
        ax.legend(fontsize=8)
        fig.tight_layout(); fig.savefig(os.path.join(a.out, "E6_progress.png")); plt.close(fig)
        made.append("E6_progress.png")

    with open(a.summary, "w") as fh:
        fh.write("\n".join(md) + "\n")
    print("figures:", ", ".join(made), "in", a.out)
    print("tables:", a.summary)


if __name__ == "__main__":
    main()
