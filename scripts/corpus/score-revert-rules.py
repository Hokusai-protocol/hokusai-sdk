#!/usr/bin/env python3
"""
Score the frozen revert-signal rules against the person's labels
(docs/arbiter/revert-signal-study.md §4, §5 and §9).

  python3 scripts/corpus/score-revert-rules.py <sample dir> [bootstrap resamples]

Reads `sample.json`, `signals.jsonl`, `sheet-h.csv` and `sheet-a.csv` from the
sample directory. Run `hokusai-scan corpus-calibration-score` first: it checks
the sheets and the hidden items.

For each rule it prints:
  - weighted precision and the share of defect reverts kept, using the repo
    population weights of the draw (population / sampled in each revert cell);
  - a 95% interval on the precision, from a bootstrap that resamples items
    within each repo;
  - the two diagnostics of §7: unweighted, and weighted with the
    largest-weight repo left out.

A missing signal counts as false. An `unclear` verdict from the person leaves
the item out; an `unclear` from model A counts as the rule not firing.

The output holds pooled figures only: no repo names and no PR identifiers.
"""
import csv
import json
import random
import sys

RULES = ["fast_revert", "any_breakage", "breakage_text", "any_breakage_not_relanded", "model_a"]


def load(directory):
    sample = json.load(open(f"{directory}/sample.json"))
    cells = {c["repo"]: c for c in sample["cells"] if c["stratum"] == "revert" and c["sampled"]}

    def sheet(name):
        with open(f"{directory}/{name}", newline="") as handle:
            return {row["item_id"]: row["corrective"].strip().lower() for row in csv.DictReader(handle)}

    person, model_a = sheet("sheet-h.csv"), sheet("sheet-a.csv")
    signals = {}
    with open(f"{directory}/signals.jsonl") as handle:
        for line in handle:
            record = json.loads(line)
            signals[record["item_id"]] = record["signals"]

    items = []
    for item in sample["items"]:
        verdict = person[item["item_id"]]
        if verdict not in ("yes", "no"):
            continue
        cell, s = cells[item["repo"]], signals[item["item_id"]]
        breakage = bool(s["breakage_text"] or s["bot_reason_public_ci"] or s["ci_red_after_merge"] or s["linked_bug"])
        items.append(
            {
                "repo": item["repo"],
                "weight": cell["population"] / cell["sampled"],
                "defect": verdict == "yes",
                "fast_revert": bool(s["fast_revert"]),
                "any_breakage": breakage,
                "breakage_text": bool(s["breakage_text"]),
                "any_breakage_not_relanded": breakage and not s["relanded_unchanged"],
                "model_a": model_a[item["item_id"]] == "yes",
            }
        )
    return items


def precision_and_kept(rows, rule, weighted=True):
    def weight(row):
        return row["weight"] if weighted else 1.0

    fired = sum(weight(r) for r in rows if r[rule])
    hits = sum(weight(r) for r in rows if r[rule] and r["defect"])
    defects = sum(weight(r) for r in rows if r["defect"])
    return (hits / fired if fired else float("nan"), hits / defects if defects else float("nan"))


def interval(rows, rule, resamples):
    rng = random.Random(3269)
    by_repo = {}
    for row in rows:
        by_repo.setdefault(row["repo"], []).append(row)
    draws = []
    for _ in range(resamples):
        resample = [pick for group in by_repo.values() for pick in rng.choices(group, k=len(group))]
        value = precision_and_kept(resample, rule)[0]
        if value == value:
            draws.append(value)
    draws.sort()
    return draws[int(0.025 * len(draws))], draws[int(0.975 * len(draws)) - 1]


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    items = load(sys.argv[1])
    resamples = int(sys.argv[2]) if len(sys.argv) > 2 else 10000

    repo_weight = {}
    for row in items:
        repo_weight[row["repo"]] = repo_weight.get(row["repo"], 0.0) + row["weight"]
    total = sum(repo_weight.values())
    largest = max(repo_weight, key=repo_weight.get)
    kish = total**2 / sum(row["weight"] ** 2 for row in items)
    defects = sum(row["defect"] for row in items)
    weighted_defects = sum(row["weight"] for row in items if row["defect"]) / total
    print(
        f"items={len(items)} repos={len(repo_weight)} defect_reverts={defects} "
        f"({defects / len(items):.1%} unweighted, {weighted_defects:.1%} weighted) "
        f"kish_effective_n={kish:.1f} largest_repo_weight={repo_weight[largest] / total:.1%} "
        f"items_in_largest_repo={sum(row['repo'] == largest for row in items)}"
    )

    without_largest = [row for row in items if row["repo"] != largest]
    for rule in RULES:
        precision, kept = precision_and_kept(items, rule)
        low, high = interval(items, rule, resamples)
        flat_precision, flat_kept = precision_and_kept(items, rule, weighted=False)
        out_precision, out_kept = precision_and_kept(without_largest, rule)
        passes = precision >= 0.80 and kept >= 0.50
        print(
            f"{rule:26s} fires={sum(row[rule] for row in items):3d} "
            f"weighted precision={precision:.1%} ci95=({low:.1%}, {high:.1%}) kept={kept:.1%} "
            f"passes_s5={'yes' if passes else 'no'} | unweighted {flat_precision:.1%} / {flat_kept:.1%} "
            f"| largest repo left out {out_precision:.1%} / {out_kept:.1%}"
        )


if __name__ == "__main__":
    main()
