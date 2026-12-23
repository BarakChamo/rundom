# Summarizes qualification/replay.sh results: outcomes, wall time, peak RSS and per-test RunDOM-vs-rival durations.
# usage: python3 qualification/replay-summary.py [QUAL_DIR]   (default ~/.cache/rundom-qualification-replay)
# Reads timing files in the CI `%e %M` format (wall seconds, peak RSS KiB) and older BSD `time -l` output.
import collections, json, re, statistics, sys
from pathlib import Path

Q = Path(sys.argv[1] if len(sys.argv) > 1 else Path.home() / ".cache/rundom-qualification-replay").resolve()
PROVIDERS = ["candidate", "reference", "happy", "turbo"]


def timing(text):
    """Returns (wall seconds, peak RSS MiB) or None for an incomplete timing file."""
    plain = re.fullmatch(r"\s*([\d.]+)\s+(\d+)\s*", text)
    if plain:
        return float(plain.group(1)), int(plain.group(2)) / 1024
    real, peak = re.search(r"([\d.]+) real", text), re.search(r"(\d+)\s+maximum resident set size", text)
    return (float(real.group(1)), int(peak.group(1)) / 1048576) if real and peak else None


def jsdom_version(provider_log):
    """Returns the jsdom version a reference run loaded, read from the package.json beside its lib/api.js."""
    for line in provider_log.read_text().splitlines() if provider_log.exists() else []:
        if line.endswith("/jsdom/lib/api.js"):
            return json.loads((Path(line.removeprefix("file://")).parent.parent / "package.json").read_text())["version"]
    return "?"


def relative(name, root):
    path = Path(name).resolve()
    return path.relative_to(root).as_posix() if path.is_relative_to(root) else path.as_posix()


summary, table = {}, []
for out in sorted(p for p in (Q / "results").glob("*") if p.is_dir()):
    project, root = out.name, (Q / out.name).resolve()
    rows = {}
    for provider in PROVIDERS:
        walls, rss, counts, durations, statuses, files, runner = [], [], None, collections.defaultdict(list), {}, 0, "Vitest"
        for path in sorted(out.glob(f"timing-{provider}-r*.txt")):
            measured = timing(path.read_text())
            result = path.with_name(path.name.replace("timing-", "result-").replace(".txt", ".json"))
            if not (measured and result.exists()):
                continue
            walls.append(measured[0])
            rss.append(measured[1])
            data = json.loads(result.read_text())
            counts = (data["numPassedTests"], data["numFailedTests"], data["numPendingTests"])
            files, runner = len(data["testResults"]), "Jest" if "wasInterrupted" in data else "Vitest"
            for suite in data["testResults"]:
                name = relative(suite["name"], root)
                for case in suite["assertionResults"]:
                    key = (name, case["fullName"])
                    statuses[key] = case["status"]
                    if case.get("duration") is not None:
                        durations[key].append(case["duration"])
        rows[provider] = dict(walls=walls, rss=rss, counts=counts, statuses=statuses, files=files, runner=runner,
                              durations={k: statistics.median(v) for k, v in durations.items()})
    print(f"\n## {project}")
    for provider, row in rows.items():
        if not row["walls"]:
            print(f"{provider:10s} no data")
            continue
        print(f"{provider:10s} pass/fail/skip={row['counts']} wall median={statistics.median(row['walls']):.2f}s "
              f"{sorted(row['walls'])} peakRSS median={statistics.median(row['rss']):.1f}MiB n={len(row['walls'])} "
              f"test-body={sum(row['durations'].values()) / 1000:.2f}s files={row['files']}")
    passed = {p: {k for k, s in rows[p]["statuses"].items() if s == "passed"} for p in PROVIDERS}
    lost = sorted(passed["reference"] - passed["candidate"])
    print("jsdom passes lost by RunDOM:", len(lost), "| RunDOM-only passes:", len(passed["candidate"] - passed["reference"]))
    for key in lost[:20]:
        print("  LOST", key)
    summary[project] = {}
    for rival in ["reference", "happy", "turbo"]:
        mine, theirs = rows["candidate"]["durations"], rows[rival]["durations"]
        common = [k for k in passed["candidate"] & passed[rival] if k in mine and k in theirs]
        if not common:
            continue
        total_mine, total_theirs = sum(mine[k] for k in common), sum(theirs[k] for k in common)
        slower = [k for k in common if mine[k] > theirs[k]]
        material = sorted((k for k in common if mine[k] - theirs[k] > 2), key=lambda k: theirs[k] - mine[k])
        print(f"vs {rival:9s} common passing tests={len(common)} RunDOM test ms={total_mine:.0f} rival={total_theirs:.0f} "
              f"slower in {len(slower)}; >2ms slower in {len(material)} (excess {sum(mine[k] - theirs[k] for k in material):.0f} ms)")
        for k in material[:8]:
            print(f"   +{mine[k] - theirs[k]:.0f}ms ({mine[k]:.0f} vs {theirs[k]:.0f}) {k[0].split('/')[-1]} :: {k[1][:90]}")
        summary[project][rival] = dict(common=len(common), mine=total_mine, theirs=total_theirs,
                                       slower=len(slower), material=len(material))
    mine, theirs = rows["candidate"], rows["reference"]
    # A RunDOM run with no tests stays in the table (every jsdom pass counts as lost); a jsdom run without tests cannot.
    if not (mine["walls"] and theirs["walls"] and sum(theirs["counts"])):
        print("left out of the table: a provider has no completed runs or jsdom ran no tests")
    else:
        walls = (statistics.median(theirs["walls"]), min(theirs["walls"]), statistics.median(mine["walls"]), min(mine["walls"]))
        recorded = out / "jsdom-version.txt"
        version = recorded.read_text().strip() if recorded.exists() else jsdom_version(next(out.glob("provider-reference-r*.txt"), out / "-"))
        scope = (out / "scope.txt").read_text().strip() if (out / "scope.txt").exists() else "?"
        table.append((walls[1] / walls[3], walls[0] / walls[2], project, theirs["runner"], version, scope,
                      theirs["files"], sum(theirs["counts"]), *walls, len(lost)))

# A project whose jsdom passes RunDOM loses does not qualify for the headline speedup figures.
print("\n## All projects, RunDOM vs jsdom wall seconds (minimum / median), by speedup at the minimum")
print(f"{'project':20s} {'runner':6s} {'jsdom':7s} {'scope':35s} {'files':>5s} {'tests':>6s} {'jsdom s':>13s} {'RunDOM s':>13s} "
      f"{'by min':>6s} {'by med':>6s} {'lost':>5s}")
for by_min, by_median, project, runner, version, scope, files, tests, jm, jn, rm, rn, lost in sorted(table, reverse=True):
    print(f"{project:20s} {runner:6s} {version:7s} {scope:35s} {files:5d} {tests:6d} {jn:6.2f}/{jm:6.2f} {rn:6.2f}/{rm:6.2f} "
          f"{by_min:5.2f}x {by_median:5.2f}x {lost:5d}")
for label, rows in [("all qualifying", [r for r in table if r[-1] == 0]),
                    ("whole suite/package only", [r for r in table if r[-1] == 0 and r[5] != "pinned subset"])]:
    for name, index in [("minimum", 0), ("median", 1)]:
        values = sorted(r[index] for r in rows)
        if values:
            print(f"{label:25s} by {name:7s} projects={len(values)} max={values[-1]:.2f}x median={statistics.median(values):.2f}x "
                  f"min={values[0]:.2f}x below 1.1x={sum(v < 1.1 for v in values)}")
(Q / "results" / "summary.json").write_text(json.dumps(summary, indent=1))
