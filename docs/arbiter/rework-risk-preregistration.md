# Rework Risk backtest: pre-registered decision gate (HOK-3028)

**Status:** FROZEN (gate), 2026-10-28. Target pinned 2026-11-13: `definition_version = cr-0.2.0` (§2). §3–§8 and the holdout commitment are fixed.
**Owner:** Tim Ogilvie
**Freeze rule:** freezing happens in two dated commits, and both must land before any arm is scored on the evaluation slice (§4):

1. **Gate freeze:** sets `Status: FROZEN (gate)`. It fixes §3–§8 and the holdout hash. The commit's hash and date are the pre-registration timestamp.
2. **Target pin:** sets `definition_version` in §2 once HOK-3269 calibration is done. This is the only field that may change after the gate freeze. By then, per-repo base rates from HOK-3268 will have been seen, but no arm comparison will have been.

## 1. Question

Does Rework Risk (arm 5) predict which merged PRs need unplanned corrective work, from merge-time information only, better than a steelmanned Jev snap judgment (arm 4)? "Better" means better ranking without worse calibration.

The comparison is between two models that see the same frozen merge-time information. Arm 5 has learned from outcome history. Arm 4 has none.

## 2. Fixed inputs (data identity)

Every arm is scored on the same rows. A result is valid only if all of these are pinned in the run manifest:

| Input | Pinned to |
| --- | --- |
| Corpus | `fixtures/arbiter/corpus/hok-3022-cohort.json`, after the HOK-3268 sanity pass (repo drops recorded there, **before** any arm is scored) |
| Target | `corrective_rework`, `definition_version` pinned by the target-pin commit at the end of HOK-3269 calibration (decided 2026-10-28: wait for calibration rather than default to `cr-0.1.0`). `definition_version = cr-0.2.0`: positive when, within the horizon, the PR was reverted (P1 `revert`) or a later PR explicitly repaired it (P2 `repair_reference`). SZZ (P3) and regression issues (P4) are not admitted. See the 2026-11-13 change-log entry for how the §6 label-noise diagnostic reads the human labels for this definition. |
| Primary horizon | 30 days. 14 and 60 days are secondary. |
| Features | HOK-3023 frozen merge-time manifest (version recorded). Every arm consumes only this set. |
| Exclusions | Dependency-bot PRs are segmented out of the primary analysis and reported separately. Rows with `corrective = null` are excluded and counted, never imputed. |

## 3. Arms

1. **Trivial:** change size, files touched, file churn history, author history.
2. **Classical JIT:** logistic regression and GBM on the engineered JIT features.
3. **Frontier chat LLM:** snap-judgment score on a fixed random sample only.
4. **Jev:** the HOK-3026 steelman question set, composed in code, on the full evaluation slice.
5. **Rework Risk:** trained on outcome labels (the HOK-3021 runner extended here).
6. **Hybrid:** arm 4's question outputs used as features for arm 5.

**Steelman rule for arm 4.** Jev's composite score gets the same treatment as arm 5. Any score-to-probability calibration (isotonic regression) is fitted on training folds only, with the same budget. Calibration results are reported both raw and recalibrated. The gate uses the recalibrated numbers, so arm 4 is judged at its best.

**Tuning budget.** No arm is tuned on the evaluation slice. The question set and composition logic for arm 4, and the hyperparameters for arm 5, are frozen before §4 scoring.

## 4. Splits

* **Development:** leave-repo-out cross-validation over the development repos, with a time split inside each fold (train on PRs merged before the fold's split date). Used for every tuning decision.
* **Evaluation slice (gate):** a private held-out slice of repos and a time window, chosen and recorded privately before freeze, per decision D2. It is scored **once**, for all arms in the same run. Its identity is published only after the result.
* **How the slice is drawn:** mechanically, by `scripts/arbiter/draw-evaluation-slice.mjs` (procedure 1.0.0), so that per-repo base rates already seen cannot steer it:
  * The runnable repos are split into size terciles by enumerated PR count.
  * Each tercile is ordered by `sha256(salt ‖ repo)`, using a 32-byte random salt. The first 2 repos of each tercile, 6 in all, are the slice. The rest of each tercile's order is the replacement order if HOK-3268 drops a slice repo.
  * The time window is the last 6 months of the cohort window. It extends back 3 months at a time if the slice has fewer than 500 positives at 30 days under the labels available at draw time.
  * Development repos are the other runnable repos; slice repos are excluded from development entirely.
* **Sealed holdout commitment:** the evaluation slice's manifest (repos, time window and salt) is kept privately. Its SHA-256 is written here at freeze: `holdout_sha256 = a1a436e57183aa141cfe1b45bc7a7f50f393c648c24139dd6703ee4abdb09886`. Publishing the manifest after the result lets anyone check that the slice was fixed in advance.
* **Minimum power:** the evaluation slice must contain ≥ 5 repos and ≥ 500 corrective positives at 30 days. Otherwise the gate result is **INCONCLUSIVE (underpowered)**, not a pass or a fail.

## 5. Metrics

**Primary (ranking):** top-decile capture, the share of corrective PRs that fall in the arm's top 10% of risk scores, computed per repo.

**Aggregation:** the macro-average across evaluation repos, so each repo has equal weight. Pooled numbers are reported but never gate. Without this, one large repo (llvm alone has about 74k PRs) decides the result.

**Uncertainty:** a 95% paired bootstrap CI on the arm-5-minus-arm-4 difference, resampling repos (clusters) and PRs within each repo, with 10,000 resamples.

**Secondary ranking metrics:** average precision (PR-AUC), and precision and recall at the decile threshold.

**Calibration:** Brier score and ECE (10 equal-mass bins), per repo and macro-averaged.

## 6. Decision gate

Let **Δ** = macro top-decile capture (arm 5) − macro top-decile capture (arm 4), in percentage points.

| Outcome | Condition (all must hold) | Consequence |
| --- | --- | --- |
| **COMPELLING** (thesis proven) | Δ ≥ **10 pp**, and the CI lower bound > 0, and arm 5 / arm 4 capture ≥ **1.25×**, and calibration is non-inferior (below), and arm 5 beats arms 1 and 2 (CI lower bound > 0), and Δ > 0 in ≥ **⅔** of evaluation repos | The marquee number is publishable under the report honesty rules. Proceed to naming and copy. |
| **HALF-WIN** | Ranking conditions pass; calibration non-inferiority fails | No calibration claim, and no launch number until calibration is fixed and the gate is re-run on a *new* evaluation slice |
| **TIE** (≈ arm 4) | CI includes 0, or 0 < Δ < threshold | Run the label-noise diagnostic (below). Then either fix the pipeline, or revise the moat story toward the hybrid architecture. No launch number. |
| **LOSS** | CI upper bound < 0 | Snap judgment beats outcome training at this horizon. Revisit the thesis and re-plan the project. |
| **TABLE-STAKES FAIL** | Arm 5 does not beat arms 1 and 2 | Treat as a pipeline or leakage bug until proven otherwise. Run the HOK-3023 audit again. |

**Calibration non-inferiority:** macro Brier(arm 5) ≤ macro Brier(arm 4) + 0.002, **and** macro ECE(arm 5) ≤ macro ECE(arm 4) + 0.01, both judged on the CI upper bound of the difference.

**Label-noise diagnostic (TIE branch):** compare `corrective_rework` with the HOK-3269 human calibration sample. If precision against the human labels is < 0.80, the outcome is "labels too noisy": fix the pipeline and re-run on a new evaluation slice. Otherwise, the outcome is "snap judgment suffices at 30 days".

## 7. Secondary questions (reported, never gating)

* **Arm 3 vs arm 5,** on the arm-3 sample only, with the same metrics.
* **Hybrid:** if (arm 6 − max(arm 4, arm 5)) has a CI lower bound > 0, the hybrid architecture claim is supported.
* **Horizons:** 14 and 60 days.
* **Agent-authored segment** (HOK-2808 attribution): same metrics, with cells below the program floor suppressed.
* **Dependency-bot PR segment.**

## 8. Integrity rules

1. The evaluation slice is scored once. If a bug is found afterwards, every arm is re-run, and the deviation is logged with the original result kept alongside.
2. After evaluation scoring, nothing in §2–§6 changes: no target, horizon, split, metric, threshold or repo set.
3. Amendments before freeze are allowed and go in the change log below. Amendments after freeze are not allowed; they need a new pre-registration on a new evaluation slice.
4. Every result row pins the dataset, split, target, feature-manifest and arm versions (the HOK-3021 runner contract). Rows with different target versions are never pooled.
5. Only label-side fields (repair pairs, exclusion codes, cause codes) may appear as targets. Any of them appearing as a feature fails the HOK-3023 audit.

## 9. Outputs

* A results write-up with the §6 outcome stated in the first line.
* The demo line, with real numbers: "N merged PRs were later reverted or repaired. Rework Risk placed X in its top-risk decile. A frontier decision model with no outcome history placed Y."
* A Decision Log entry in the Arbiter Program Brief.

## Change log

* 2026-10-28: first draft (HOK-3028). Owner decisions: lift bar Δ ≥ 10 pp and ≥ 1.25×; target version pinned after HOK-3269; document lives in `hokusai-sdk/docs/arbiter/`.
* 2026-10-28: slice selection is mechanical (§4, `draw-evaluation-slice.mjs`). The draw happens after per-repo S2 and P1/P2 corrective base rates were posted on HOK-3268 and HOK-3267, but before any arm was built or scored. The seeded draw, and the published salt after the result, let anyone check that those rates did not choose the slice. Whoever builds or tunes arms does not see the manifest.
* 2026-10-28: **gate frozen.** The owner accepted the remaining defaults (minimum power, ⅔ repo consistency, calibration margins, label precision 0.80) and committed the holdout hash. Pre-scoring power check: the evaluation slice has ≥ 500 corrective positives at 30 days under the current labels. Only counts were examined; no arm was scored.
* 2026-11-11: **disclosure, no amendment.** The session that built the HOK-2818 dataset assembly and the HOK-3024 baselines (arms 1–2) read the evaluation slice manifest while writing the code that excludes slice repos. Arms 1–2 use hyperparameters fixed in code before they ran, were not tuned, and were run on development repos only. No arm has been scored on the evaluation slice. To keep §4's rule for the arms that involve design choices, arms 3–6 are built and frozen in separate sessions that have not seen the manifest. §2–§8 are unchanged.
* 2026-11-13: **target pin, with a disclosed deviation in how §6 reads the human labels.** Decided by the owner on HOK-3020, after the HOK-3269 audit was scored and before any arm was scored on the evaluation slice.
  * **Pin.** `definition_version = cr-0.2.0` (reverts and repair references). The mechanical pick in HOK-3269 §3.4 is overridden: the reasons and numbers are below.
  * **Why not `cr-0.1.0`.** On the person's audit labels, precision is 63.4% under `cr-0.1.0` and 68.8% under `cr-0.2.0`, both below 0.80. Almost all of the misses are of one kind: about a third of reverts undo work that was not a defect (not ready for release, a workaround no longer needed, a migration split in two). Text rules and model judgment did not separate those from defect reverts on the audited items (75% and 77%), and many reverts give no reason.
  * **Why not a defect-only definition.** Repair references plus regression issues give 426 slice positives at 30 days, below the 500 minimum, and 0 in one slice repo. Reverts are about 70% of the usable signal. Count-only check; no arm was scored.
  * **Deviation: how §6 reads the human labels.** The pinned target is an event, "reverted or explicitly repaired within 30 days", not a defect claim. So the §6 diagnostic counts a positive as right when the person confirms the event: for a revert, the PR was in fact reverted, whatever the reason (a `no` with exclusion `revert_non_defect`, `planned_iteration`, `requirement_change` or `refactor` counts as right; `linkage_error` or `unrelated_edit` counts as wrong); for a repair reference, the person judged it a repair (`yes`). Under this reading, `cr-0.2.0` scores 94.5% (91.3%–97.8%) on the person's labels and 97.8% on model A's. The person flagged no wrongly linked revert or repair reference. The §6 text and threshold are unchanged. §8.3 forbids amendments after the freeze; this entry discloses the reading rather than relying on the pin alone, so readers can judge it.
  * **Consequence for claims.** Results and the §9 demo line describe PRs that were later reverted or repaired, not PRs that had defects. A defect-only rate is reported as a secondary number and does not gate.
* 2026-11-14: **clarifications before scoring, no change to §2–§8.** Decided by the owner on HOK-3028, before any arm was scored on the evaluation slice. Each item fills a gap that §2–§8 leave open; none of them changes a target, horizon, split, metric, threshold or repo set.
  * **Training data at scoring time (§4).** Every arm that is fitted is fitted on development repos only: arms 2, 5 and 6, and the isotonic calibration of arm 4. A training row's 30-day label window must close before the evaluation window starts. Slice repos give no training rows, including their history from before the window. The gate runner builds the training rows and the evaluation rows itself and gives them to frozen arm code, so no arm builder needs the window dates.
  * **Arm 5's input (§1–§3).** Arm 5 is trained on outcome labels over the `feature.*` columns **and** the PR's diff, title and body at merge. Those are the `feature.content` inputs the HOK-3023 manifest already lists for content arms, so §2 is unchanged. Arm 2 stays the classical JIT arm on the `feature.*` columns only. With this, arm 4 and arm 5 read the same merge-time information, and the only difference is outcome training, which is the question §1 asks.
  * **How the runner reads §6.** These rules are written down before scoring so that no outcome can be argued after the fact.
    * **Order.** INCONCLUSIVE (power, §4), then TABLE-STAKES FAIL, then LOSS, then COMPELLING or HALF-WIN. Any other result is TIE, for example Δ ≥ 10 pp with CI lower bound > 0 but a ratio below 1.25 or fewer than ⅔ of repos.
    * **"Beats arms 1 and 2."** Arm 5 must beat every arm-1 and arm-2 variant registered in HOK-3024 (the trivial single features, trivial LR, JIT LR and JIT GBM), each with a paired-bootstrap CI lower bound > 0. The prior is not an arm.
    * **Ranking versus calibration.** Ranking metrics use each arm's raw score. Calibration metrics use its probability, which for arm 4 is the recalibrated one (§3). Isotonic steps create ties, so ranking on the calibrated output would understate arm 4.
    * **Bootstrap.** 10,000 resamples: repos are drawn with replacement, then PRs within each drawn repo. A drawn repo with no positives in a resample is left out of that resample's macro average. Δ, the ratio, the arm 1–2 comparisons, Brier, ECE and the arm-6 comparison all share the same resamples.
    * **Exclusions (§2).** Dependency-bot PRs (`segment.author.dependency_bot`) are dropped from every primary metric and the power check, and reported as their own segment.
* 2026-12-01: **Arm 5 may read the merge-time text through a frontier chat model, the owner names `rework-risk/0.2.0` as arm 5, and arm 6 is not scored; no change to §2, §4–§6 or §8.** Proposed on HOK-3028 on 2026-11-30 and merged by the owner before any arm was scored on the evaluation slice.
  * **What changes.** The 2026-11-14 entry gives arm 5 the `feature.*` columns and the PR's diff, title and body at merge. It does not say how arm 5 reads the text. The arm-5 brief of the same day required a frozen, open-weights encoder run locally. This entry lifts that requirement: arm 5 may read the text through the frontier chat model that arm 3 uses, with arm 3's redaction, state construction, prompt and model (`llm-snap/0.1.0`, `claude-opus-5-5`). The model's stated probability is then an input, next to the `feature.*` columns, of a model trained on outcome labels from development repos.
  * **Versions.** `rework-risk/0.1.0` (hashed word counts, no pretrained part) stays registered. `rework-risk/0.2.0` is the frontier-model version. Only one version fills the arm-5 role, and only that one is scored. On 2026-12-01 the owner named `rework-risk/0.2.0`.
  * **What the comparison then means (§1).** §1 compares two models that see the same merge-time information, one with outcome history and one without. With `rework-risk/0.2.0`, arm 5 differs from arm 4 in two ways: it is trained on outcomes, and it reads the text with a stronger model than Jev. A win over arm 4 can then no longer be credited to outcome training alone. The comparison that isolates outcome training is §7's arm 3 against arm 5, on arm 3's sample.
  * **Development evidence, disclosed before scoring.** Leave-repo-out over the 12 development repos with a time split, on 3,844 held-out rows (1,728 positives) answered by the frontier model and weighted back to the population. `rework-risk/0.2.0` has 39.4% macro top-decile capture, the frontier model's stated probability alone 37.4%, and arm 2 20.2%. Arm 5 minus the frontier model is +2.0 points (95% CI −2.2 to +4.1), and −1.7 (−9.7 to +6.4) for PRs merged after the model's knowledge cutoff. Arm 5 minus arm 2 is +19.2 (+7.2 to +27.2). Outcome training added nothing measurable to the frontier model's ranking. It did fix the model's calibration (ECE 0.010 against 0.081). Arm 4 was then run on all 3,844 rows: it has 21.8%, so arm 5 minus arm 4 is +17.6 points (+6.2 to +23.3), a ratio of 1.80, with arm 5 higher in 12 of 12 repos and calibration inside both margins. For PRs merged after the model's knowledge cutoff (6 repos, 263 positives) the difference is +17.3 (−7.6 to +34.8). An earlier figure of +4.9 on the 477 rows arm 4 had already answered is superseded. These are development numbers, and the stacker was selected on the same folds. Source: hokusai-data-pipeline `docs/arbiter/hok-3028-arm-5-v2.md`.
  * **Arm 4 at the gate.** Arm 4 is scored by the adapter `hok-3026-jev-steelman`, with the frozen question set and steelman composite unchanged. Its probability is recalibrated (isotonic) on the development rows Jev had already answered, so no training row is sent at the gate.
  * **Arm 6 is not scored.** The hybrid (HOK-3029) was not built. §3's arm 6 and §7's hybrid question are left unanswered by this run. Arm 6 never gated, so §6 is unaffected.
  * **Model memory.** The frontier model's reliable knowledge cutoff is 2026-06-30. Results for arm 5 are reported separately for PRs merged after that day and up to it, as for arm 3. The after-cutoff number is the one to quote.
  * **Text leaving the machine.** The redacted merge-time state of every scored PR is sent to the Anthropic API, as for arm 3. The owner authorized this for arm 5 on 2026-11-30.
  * **Cost.** Arm 5 then needs one model request for every evaluation row, at about 0.031 USD each, or half that through the Message Batches API, under a spend cap set in the environment.
