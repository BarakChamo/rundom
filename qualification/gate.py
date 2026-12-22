# Decides a qualify.yml job from recorded results: it fails only when RunDOM loses something jsdom passes.
# usage: python3 qualification/gate.py frameworks DIR              (DIR holds result-candidate.json and result-reference.json)
#        python3 qualification/gate.py wpt MOCHA.json...           (compares with qualification/wpt-known-gaps.json)
#        python3 qualification/gate.py wpt --update MOCHA.json...  (records these runs' gaps as the known ones)
# jsdom's WPT runner already encodes what jsdom passes, so each of its failures is either a RunDOM gap or a test
# RunDOM passes and jsdom does not. Known gaps hold the failing assertion count per file and should only shrink.
import collections, json, os, re, sys

KNOWN = os.path.join(os.path.dirname(os.path.abspath(__file__)), "wpt-known-gaps.json")
SHOWN = 40


def load(path):
    with open(path, encoding="utf8") as file:
        return json.load(file)


def framework_passes(path):
    """Passing tests as (file, full name, occurrence); names repeat within and across files."""
    seen, passes = collections.Counter(), set()
    for suite in load(path)["testResults"]:
        for test in suite["assertionResults"]:
            key = (suite["name"], test["fullName"])
            seen[key] += 1
            if test["status"] == "passed":
                passes.add((*key, seen[key]))
    return passes


def frameworks(directory):
    reference, candidate = (
        framework_passes(os.path.join(directory, f"result-{provider}.json"))
        for provider in ("reference", "candidate")
    )
    if not reference:
        sys.exit("jsdom passed no tests, so there is nothing to compare against")
    lost = sorted(reference - candidate)
    print(f"jsdom passes {len(reference)}, RunDOM passes {len(candidate)}, lost {len(lost)}")
    for file, name, _ in lost[:SHOWN]:
        print(f"  LOST {os.path.basename(file)}: {name}")
    return not lost


def lost_assertions(message):
    """Counts the assertions jsdom passes and this run failed, from run-single-wpt.js's failure message."""
    if message.startswith("Hey, did you fix a bug?"):
        return 0
    total = re.match(r"(\d+)/\d+ errors in test:", message)
    better = len(re.findall(r"^Unexpected passing test: ", message, re.M))
    return (int(total[1]) if total else 1) - better


def wpt(paths, update):
    known = load(KNOWN)
    ran, gaps, better = set(), {}, 0
    for path in paths:
        report = load(path)
        if not report["passes"]:
            sys.exit(f"{path} records no passing test, so the run did not complete")
        ran.update(test["fullTitle"] for test in report["passes"] + report["failures"])
        for test in report["failures"]:
            count = lost_assertions(test["err"].get("message", ""))
            if count > 0:
                gaps[test["fullTitle"]] = count
            else:
                better += 1
    if update:
        # Files these runs did not cover keep their recorded gaps.
        merged = {title: count for title, count in known.items() if title not in ran} | gaps
        with open(KNOWN, "w", encoding="utf8") as file:
            json.dump(dict(sorted(merged.items())), file, indent=2, ensure_ascii=False)
            file.write("\n")
        print(f"recorded {len(merged)} files with gaps")
        return True
    lost = {title: count for title, count in gaps.items() if count > known.get(title, 0)}
    closed = [title for title, count in known.items() if title in ran and gaps.get(title, 0) < count]
    print(f"{len(ran)} files ran: {len(gaps)} with gaps, {better} better than jsdom; {len(lost)} new or larger gaps, {len(closed)} smaller or closed")
    for title in closed[:SHOWN]:
        print(f"  CLOSED {title}: {known[title]} -> {gaps.get(title, 0)}")
    for title, count in list(lost.items())[:SHOWN]:
        print(f"  LOST {title}: {known.get(title, 0)} -> {count}")
    return not lost


def main(argv):
    if len(argv) == 2 and argv[0] == "frameworks":
        passed = frameworks(argv[1])
    elif argv[:1] == ["wpt"] and (paths := [a for a in argv[1:] if a != "--update"]):
        passed = wpt(paths, "--update" in argv)
    else:
        sys.exit("usage: gate.py frameworks DIR | gate.py wpt [--update] MOCHA.json...")
    sys.exit(0 if passed else 1)


if __name__ == "__main__":
    main(sys.argv[1:])
