import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { admittedProxiesFor, projectSurvivalLabel, type ArbiterReportV1, type HorizonDays, type ReportPolicy, type RetrospectiveHeadV2, type RetrospectiveUnavailableReason } from '@hokusai/core';
import { buildReportDraft } from '../report/build.js';
import { attributePullRequest, resolveAttributionConfig, toReportAttribution, type AttributionConfig } from '../attribution/engine.js';
import { enumerateWindow, type WindowMerge } from './enumerate.js';
import type { ScanGitHubClient } from './github.js';
import type { GitRunner, SurvivalLabellerDeps, SurvivalLabellerTarget } from '../survival-labeller.js';
import { labelMergedPr, type MergedPrRef } from '../survival-labeller.js';
import { extractCandidateFeatures, type CandidateFeaturesV1 } from '../candidate-features.js';
import { NULL_STATIC_FEATURES } from '../shadow/scorer.js';
import { isAncestor } from '../shadow/discover.js';
import { SCAN_CONTRACT } from '../contract.js';
import { ScanUpstreamError } from '../default-deps.js';
import { openScanProgress, readScanState, writeScanState, type ScanStateVersions } from './state.js';
import { batchedEvidenceCapture, batchedLabellerGitHubClient, batchedScanGitHubClient } from './batched-github.js';
import { collectMergeEvidence, discoverMergeAssociations, unavailableMergeEvidence, type MergeEvidenceResult } from './merge-evidence.js';
import { collectCorrectiveLabels } from './corrective-labels.js';
import type { CiEvidence, PrEvidence } from '../corpus/features.js';
import { CORRECTIVE_LABELLER_VERSION } from '../corpus/corrective.js';
import { DEFAULT_REPORT_POLICY } from '../report/suppression.js';
import { buildRetrospective, type RetrospectiveBuild, type RetrospectiveLabelInputs } from '../retrospective/results.js';
import { loadRetrospectiveScorer, type LoadedRetrospectiveScorer, type RetrospectiveScoring, type ScorerLoadCheck } from '../retrospective/scorer.js';
import { loadPrecomputedScores, ScoreAfterMergeError, type MembershipCheck } from '../retrospective/precomputed.js';

export interface ScanReportDeps {
  runGit: GitRunner; github: ScanGitHubClient; labeller: SurvivalLabellerDeps; now: () => Date;
  onDiagnostic?: (line: string) => void;
  /** Test seam for extraction; production creates and removes a detached checkout per merge. */
  extract?: (merge: { mergeSha: string; parentSha: string; prNumber: number }, contract: { taskText: string }) => CandidateFeaturesV1;
  label?: (target: SurvivalLabellerTarget, deps: SurvivalLabellerDeps, ref: MergedPrRef, options: { horizons: HorizonDays[]; allMergedPrs: MergedPrRef[] }) => ReturnType<typeof labelMergedPr>;
  /** Fixture seams for historical evidence; production always uses the capture readers. */
  evidenceCapture?: { capture: (number: number) => PrEvidence | null; captureCi: (number: number, sha: string) => CiEvidence | null };
}

/** The head artifact a scan is pinned to. The artifact must match all of it, or the scan fails. */
export interface RetrospectivePin {
  artifact: Uint8Array;
  /** The split manifest the artifact names by hash. */
  splitManifest: Uint8Array;
  artifact_sha256: string;
  target: string;
  horizon_days: number;
}
/**
 * A scores file a scan is pinned to (HOK-3552): scores computed outside the
 * scanner, by a head that reads PR text through a language model. The file
 * must match all of this, or the scan fails.
 */
export interface RetrospectiveScoresPin {
  scores: Uint8Array;
  scores_sha256: string;
  target: string;
  horizon_days: number;
  /** Repos in the training data or the held-out slice. Empty or null fails the scan. */
  membership: MembershipCheck | null;
}
const isScoresPin = (pin: RetrospectivePin | RetrospectiveScoresPin): pin is RetrospectiveScoresPin => 'scores' in pin;
export interface RetrospectiveScanResult {
  build: RetrospectiveBuild;
  /** `fixture` when the artifact is synthetic: the report it goes into must say so. */
  dataOrigin: 'scan' | 'fixture';
}
export interface RetrospectiveScanOptions {
  /** Null: no artifact. The retrospective is then `unavailable: no_artifact`. */
  pin: RetrospectivePin | RetrospectiveScoresPin | null;
  /** Receives the retrospective. The scan's return value stays the `arbiter_report/v1` draft. */
  onResult: (result: RetrospectiveScanResult) => void;
}

/** A pinned artifact failed a load check. The scan stops: no report is produced from it. */
export class RetrospectiveUnavailableError extends Error {
  constructor(readonly reasons: readonly RetrospectiveUnavailableReason[], readonly failedChecks: readonly ScorerLoadCheck[]) {
    super(`The pinned retrospective artifact cannot be used: ${failedChecks.join(', ')}`);
    this.name = 'RetrospectiveUnavailableError';
  }
}

/**
 * What a cached scan depends on when an artifact is pinned. It goes into the
 * scan-state config hash, so changing the artifact, its feature contract, its
 * target or horizon, or its split invalidates the cache.
 */
export function retrospectiveStateConfig(head: RetrospectiveHeadV2, scoresSha256: string | null = null) {
  return {
    results: 'retrospective-results/2',
    ...(scoresSha256 ? { scores_sha256: scoresSha256 } : {}),
    artifact_sha256: head.artifact_sha256,
    feature_contract: `${head.feature_contract.id}/${head.feature_contract.version}`,
    target: head.target,
    horizon_days: head.horizon_days,
    split: head.training.split,
    split_manifest_sha256: head.training.split_manifest_sha256,
    dataset_version: head.training.dataset_version,
    dataset_sha256: head.training.dataset_sha256,
    corrective_labeller: CORRECTIVE_LABELLER_VERSION,
  };
}
export interface RunReportScanOptions {
  lookbackDays?: number; maxLookbackDays?: number; maxPrs?: number; horizons?: HorizonDays[];
  /** The window ends this many days before the clock, so every PR in it can have an outcome. Default 0. */
  minAgeDays?: number;
  attributionConfig?: AttributionConfig; staticAnalysis?: 'off' | 'committed'; policy?: ReportPolicy; scannerVersion: string; stateDir?: string;
  /** Allows the CLI to checkpoint only after it has successfully emitted the report. */
  onStateSave?: (save: () => void) => void;
  /** Internal evidence sink; never added to the report or persisted to checkpoints. */
  onMergeEvidence?: (evidence: MergeEvidenceResult) => void;
  /** Score the report's PRs with a pinned head artifact (HOK-2826). Absent: the scan is unchanged. */
  retrospective?: RetrospectiveScanOptions;
}
export type ScanReportTarget = SurvivalLabellerTarget;

/** Raised when continuing per-PR failures would make the report misleading. */
export class ScanStageFailureError extends Error {
  constructor() { super('STAGE_FAILURE_THRESHOLD'); this.name = 'ScanStageFailureError'; }
}

/** Dependency-injected scan orchestration; raw GitHub text is consumed in memory and never returned. */
export async function runReportScan(target: ScanReportTarget, deps: ScanReportDeps, options: RunReportScanOptions) {
  const now = deps.now();
  const maxLookback = options.maxLookbackDays ?? 730;
  const requested = options.lookbackDays ?? 180;
  const lookbackDays = Math.max(1, Math.min(requested, maxLookback));
  if (requested > maxLookback) deps.onDiagnostic?.(`warn: lookback clamped to ${maxLookback} days`);
  const maxPrs = options.maxPrs ?? 500;
  const from = new Date(now.getTime() - lookbackDays * 86_400_000);
  // Outcomes are still observed up to `now`; only the PRs reported on end earlier.
  const windowTo = new Date(now.getTime() - Math.max(0, options.minAgeDays ?? 0) * 86_400_000);
  // A pinned artifact is verified before any scan work, so a bad pin fails fast.
  let scorer: LoadedRetrospectiveScorer | null = null;
  const pin = options.retrospective?.pin ?? null;
  if (pin && isScoresPin(pin)) {
    const loaded = loadPrecomputedScores({
      scores: pin.scores, expected: { scores_sha256: pin.scores_sha256, target: pin.target, horizon_days: pin.horizon_days },
      repo: `${target.owner}/${target.repo}`, membership: pin.membership,
    });
    if (loaded.status !== 'ok') throw new RetrospectiveUnavailableError(loaded.reasons, loaded.failed_checks);
    if (!(options.horizons ?? [14, 30, 60]).includes(loaded.head.horizon_days)) throw new RetrospectiveUnavailableError(['target_not_supported'], ['horizon_mismatch']);
    scorer = loaded;
  } else if (pin) {
    const repository = await deps.github.getRepo();
    const loaded = loadRetrospectiveScorer({
      artifact: pin.artifact, splitManifest: pin.splitManifest,
      expected: { artifact_sha256: pin.artifact_sha256, target: pin.target, horizon_days: pin.horizon_days },
      repo: { database_id: repository.databaseId ?? null },
    });
    if (loaded.status !== 'ok') throw new RetrospectiveUnavailableError(loaded.reasons, loaded.failed_checks);
    if (!(options.horizons ?? [14, 30, 60]).includes(loaded.head.horizon_days)) throw new RetrospectiveUnavailableError(['target_not_supported'], ['horizon_mismatch']);
    scorer = loaded;
  }
  let evidenceTarget = target;
  const bySha = new Map<string, number>();
  const byPr = new Map<number, string>();
  const ambiguous = new Set<string>();
  if (deps.github.graphql) {
    try {
      const tip = deps.runGit(['rev-parse', '--verify', `${target.integrationBranch}^{commit}`]);
      const sha = tip.stdout.trim();
      if (tip.exitCode !== 0 || !/^[0-9a-f]{40}$/.test(sha)) throw new Error();
      evidenceTarget = { ...target, integrationBranch: sha };
      for (const item of discoverMergeAssociations({ target: evidenceTarget, runGit: deps.runGit, graphql: deps.github.graphql, from, to: now })) {
        if (bySha.has(item.mergeSha) && bySha.get(item.mergeSha) !== item.prNumber) ambiguous.add(item.mergeSha);
        else bySha.set(item.mergeSha, item.prNumber);
        byPr.set(item.prNumber, item.mergeSha);
      }
    } catch (error) {
      // A GitHub failure keeps its classified message and exit code; a scan with a checkpoint resumes.
      if (error instanceof ScanUpstreamError) throw error;
      throw new Error('Unable to discover historical PR landings');
    }
  }
  const associate = (merge: WindowMerge): WindowMerge => {
    const mapped = ambiguous.has(merge.mergeSha) ? undefined : bySha.get(merge.mergeSha);
    if (mapped !== undefined) return { ...merge, prNumber: mapped };
    if (merge.prNumber !== null && byPr.has(merge.prNumber) && byPr.get(merge.prNumber) !== merge.mergeSha) return { ...merge, prNumber: null };
    return merge;
  };
  const stateVersions: ScanStateVersions = { scannerVersion: options.scannerVersion, labellerVersion: SCAN_CONTRACT.labellerVersion, normalizationVersion: SCAN_CONTRACT.normalizationVersion, integrationBranch: target.integrationBranch, config: { horizons: options.horizons ?? [14, 30, 60], attributionConfig: options.attributionConfig ?? {}, staticAnalysis: options.staticAnalysis ?? 'off', features: ['candidate_features/v1', 'historical-evidence/v1'], ...(scorer ? { retrospective: retrospectiveStateConfig(scorer.head, pin && isScoresPin(pin) ? pin.scores_sha256 : null) } : {}) } };
  const cached = options.stateDir ? readScanState(options.stateDir, stateVersions, (sha) => isAncestor(deps.runGit, sha, target.integrationBranch)) : null;
  if (cached?.invalidated) deps.onDiagnostic?.('info: incremental cache invalidated; performing a full rescan');
  const enumerated = enumerateWindow({ runGit: deps.runGit, branch: evidenceTarget.integrationBranch, from, to: windowTo, cursor: cached?.header?.last_seen_merge_sha ?? null });
  // The cap counts PRs: commits pushed without one never reach the report, so they take no place.
  let merges = enumerated.merges.map(associate);
  const numbered = merges.filter((merge) => merge.prNumber !== null);
  if (numbered.length > maxPrs) { merges = numbered.slice(-maxPrs); deps.onDiagnostic?.(`warn: capped report at newest ${maxPrs} PRs`); }
  const allLocal = enumerateWindow({ runGit: deps.runGit, branch: evidenceTarget.integrationBranch, from: new Date(0), to: now }).merges.map(associate);
  const reportMergeShas = new Set(allLocal.filter((merge) => merge.prNumber !== null && merge.mergedAtEpoch >= Math.floor(from.getTime() / 1000) && merge.mergedAtEpoch <= Math.floor(windowTo.getTime() / 1000)).slice(-maxPrs).map((merge) => merge.mergeSha));
  merges = merges.filter((merge) => reportMergeShas.has(merge.mergeSha));
  const config = resolveAttributionConfig(options.attributionConfig);
  const reportRows = new Map<string, ArbiterReportV1['prs'][number]>();
  for (const row of cached?.rows ?? []) if (reportMergeShas.has(row.merge_sha)) {
    reportRows.set(row.merge_sha, { pr_number: row.pr_number, merged_at: row.merged_at, attribution: row.attribution, features: row.features, labels: Object.values(row.labels_by_horizon), cost: null, prediction: null });
  }
  const cachedBySha = new Map((cached?.rows ?? []).map((row) => [row.merge_sha, row]));
  // Rows an interrupted scan finished are reused like checkpoint rows: metadata and mature labels are kept.
  const progress = options.stateDir ? openScanProgress(options.stateDir, stateVersions, cached?.header?.last_seen_merge_sha ?? null) : null;
  const inProgress = new Set<string>();
  for (const row of progress?.rows ?? []) { inProgress.add(row.merge_sha); if (!cachedBySha.has(row.merge_sha)) cachedBySha.set(row.merge_sha, row); }
  if (inProgress.size) deps.onDiagnostic?.(`info: resuming an interrupted scan; ${inProgress.size} PRs already done`);
  const stateBySha = new Map((cached?.rows ?? []).map((row) => [row.merge_sha, row]));
  const horizons = options.horizons ?? [14, 30, 60];
  const label = deps.label ?? labelMergedPr;
  const labellerTarget = { owner: target.owner, repo: target.repo, repoDir: target.repoDir, integrationBranch: target.integrationBranch, integrationMode: target.integrationMode };
  const refs: MergedPrRef[] = allLocal.flatMap((merge) => merge.prNumber === null ? [] : [{
    prNumber: merge.prNumber, prUrl: `https://github.com/${target.owner}/${target.repo}/pull/${merge.prNumber}`,
    mergeSha: merge.mergeSha, parentSha: merge.parentSha, headSha: merge.headSha,
    mergedAtEpoch: merge.mergedAtEpoch, subject: `#${merge.prNumber}`,
  }]);
  const refBySha = new Map(refs.map((ref) => [ref.mergeSha, ref]));
  // One query answers a batch of PRs; anything a batch cannot answer is asked per PR as before.
  const repoName = `${target.owner}/${target.repo}`;
  const batchGraphql = deps.github.offline ? undefined : deps.github.graphql;
  const github = batchedScanGitHubClient(deps.github, repoName, merges.flatMap((merge) => merge.prNumber === null || cachedBySha.has(merge.mergeSha) ? [] : [merge.prNumber]));
  const labeller: SurvivalLabellerDeps = batchGraphql
    ? { ...deps.labeller, github: batchedLabellerGitHubClient(deps.labeller.github, repoName, refs.map((ref) => ref.prNumber), batchGraphql) }
    : deps.labeller;
  let failedPrs = 0;
  const attemptedPrs = merges.filter((merge) => merge.prNumber !== null).length;
  for (const merge of merges) {
    if (merge.prNumber === null) { deps.onDiagnostic?.('info: skipped commit without a PR number'); continue; }
    try {
    const previous = cachedBySha.get(merge.mergeSha);
    let prNumber = merge.prNumber;
    let mergedAt: string;
    let attribution: ArbiterReportV1['prs'][number]['attribution'];
    let features: CandidateFeaturesV1;
    if (previous) {
      prNumber = previous.pr_number;
      mergedAt = previous.merged_at;
      attribution = previous.attribution;
      features = previous.features;
    } else {
      const apiPr = await github.getPullRequest(merge.prNumber);
      if (!apiPr && !deps.github.offline) { deps.onDiagnostic?.(`warn: GitHub could not find PR #${merge.prNumber}; skipped`); continue; }
      const pr = apiPr ?? { number: merge.prNumber, title: '', body: null, authorLogin: null, authorType: null, headRef: '', headSha: merge.headSha, labels: [], mergedAt: new Date(merge.mergedAtEpoch * 1000).toISOString() };
      const commits = deps.github.offline ? deps.runGit(['log', '--format=%B', `${merge.parentSha}..${merge.mergeSha}`]).stdout.split('\n\n').filter(Boolean) : await github.listPullCommits(pr.number);
      // A PR closed without merging landed in this commit: its time is the landing commit's, as in the corpus.
      mergedAt = pr.mergedAt ?? new Date(merge.mergedAtEpoch * 1000).toISOString();
      attribution = toReportAttribution(attributePullRequest({ ...pr, mergedAt, commitMessages: commits }, config));
      if (deps.extract) {
        features = deps.extract({ ...merge, prNumber: merge.prNumber }, { taskText: `${pr.title}\n\n${pr.body ?? ''}` });
      } else if (options.staticAnalysis === 'off') {
        // Without static analysis the features are diff statistics, which git reads from its objects: no checkout.
        features = extractCandidateFeatures({ checkoutDir: target.repoDir, prNumber: pr.number, baseRef: merge.parentSha, headRef: merge.mergeSha, offline: true,
          staticFeatures: NULL_STATIC_FEATURES,
          contract: { taskText: `${pr.title}\n\n${pr.body ?? ''}` },
        });
      } else {
        const checkoutParent = fs.mkdtempSync(path.join(os.tmpdir(), 'hokusai-scan-report-'));
        const checkoutDir = path.join(checkoutParent, 'checkout');
        try {
          const add = deps.runGit(['worktree', 'add', '--detach', '--no-checkout', checkoutDir, merge.mergeSha]);
          if (add.exitCode !== 0) throw new Error('Unable to prepare PR checkout');
          for (const args of [['-C', checkoutDir, 'update-ref', 'HEAD', merge.mergeSha], ['-C', checkoutDir, 'checkout', '-f']]) {
            if (deps.runGit(args).exitCode !== 0) throw new Error('Unable to check out PR merge');
          }
          features = extractCandidateFeatures({ checkoutDir, prNumber: pr.number, baseRef: merge.parentSha, offline: true,
            contract: { taskText: `${pr.title}\n\n${pr.body ?? ''}` },
          });
        } finally {
          deps.runGit(['worktree', 'remove', '--force', checkoutDir]);
          fs.rmSync(checkoutParent, { recursive: true, force: true });
        }
      }
    }
    const ref = refBySha.get(merge.mergeSha)!;
    const labelCache = previous?.labels_by_horizon ?? {};
    const labelsByHorizon = new Map<number, ReturnType<typeof projectSurvivalLabel>>();
    for (const horizon of horizons) {
      const old = labelCache[String(horizon)];
      const matured = merge.mergedAtEpoch + horizon * 86_400 <= Math.floor(now.getTime() / 1000);
      if (old && matured && !old.outcome.reason_codes.includes('missing_horizon')) labelsByHorizon.set(horizon, old);
    }
    if (horizons.some((horizon) => !labelsByHorizon.has(horizon))) {
      const fresh = label(labellerTarget, labeller, ref, { horizons, allMergedPrs: refs }).map(projectSurvivalLabel);
      for (const item of fresh) {
        const old = labelCache[String(item.horizon_days)];
        const matured = merge.mergedAtEpoch + item.horizon_days * 86_400 <= Math.floor(now.getTime() / 1000);
        labelsByHorizon.set(item.horizon_days, old && matured && !old.outcome.reason_codes.includes('missing_horizon') ? old : item);
      }
    }
    const labels = horizons.map((horizon) => labelsByHorizon.get(horizon)).filter((item): item is ReturnType<typeof projectSurvivalLabel> => !!item);
    const reportRow: ArbiterReportV1['prs'][number] = { pr_number: prNumber, merged_at: mergedAt, attribution, features, labels, cost: null, prediction: null };
    reportRows.set(merge.mergeSha, reportRow);
    const stateRow = { merge_sha: merge.mergeSha, merged_at_epoch: merge.mergedAtEpoch, pr_number: prNumber, merged_at: mergedAt, attribution, features, labels_by_horizon: Object.fromEntries(labels.map((item) => [String(item.horizon_days), item])) };
    stateBySha.set(merge.mergeSha, stateRow);
    if (progress && !inProgress.has(merge.mergeSha)) { progress.append(stateRow); inProgress.add(merge.mergeSha); }
    } catch (error) {
      if (error instanceof ScanUpstreamError) throw error;
      failedPrs++;
      deps.onDiagnostic?.(`error: failed to process PR #${merge.prNumber}`);
    }
  }
  // An incremental window contains only merges after the cursor, but a cached
  // PR can become mature between scans. Refresh its provisional labels so an
  // incremental report has the same horizon outcomes as a full scan.
  const processedShas = new Set(merges.map((merge) => merge.mergeSha));
  for (const previous of cached?.rows ?? []) {
    if (processedShas.has(previous.merge_sha) || !reportMergeShas.has(previous.merge_sha)) continue;
    const ref = refBySha.get(previous.merge_sha);
    if (!ref) continue;
    const labelsByHorizon = new Map<number, ReturnType<typeof projectSurvivalLabel>>();
    for (const horizon of horizons) {
      const old = previous.labels_by_horizon[String(horizon)];
      const matured = previous.merged_at_epoch + horizon * 86_400 <= Math.floor(now.getTime() / 1000);
      if (old && matured && !old.outcome.reason_codes.includes('missing_horizon')) labelsByHorizon.set(horizon, old);
    }
    if (horizons.some((horizon) => !labelsByHorizon.has(horizon))) {
      const fresh = label(labellerTarget, labeller, ref, { horizons, allMergedPrs: refs }).map(projectSurvivalLabel);
      for (const item of fresh) {
        const old = previous.labels_by_horizon[String(item.horizon_days)];
        const matured = previous.merged_at_epoch + item.horizon_days * 86_400 <= Math.floor(now.getTime() / 1000);
        labelsByHorizon.set(item.horizon_days, old && matured && !old.outcome.reason_codes.includes('missing_horizon') ? old : item);
      }
    }
    const labels = horizons.map((horizon) => labelsByHorizon.get(horizon)).filter((item): item is ReturnType<typeof projectSurvivalLabel> => !!item);
    const reportRow: ArbiterReportV1['prs'][number] = { pr_number: previous.pr_number, merged_at: previous.merged_at, attribution: previous.attribution, features: previous.features, labels, cost: null, prediction: null };
    reportRows.set(previous.merge_sha, reportRow);
    stateBySha.set(previous.merge_sha, { ...previous, labels_by_horizon: Object.fromEntries(labels.map((item) => [String(item.horizon_days), item])) });
  }
  if (attemptedPrs > 0 && failedPrs / attemptedPrs > 0.1) throw new ScanStageFailureError();
  const rows = [...reportRows.values()];
  let evidence: MergeEvidenceResult = unavailableMergeEvidence([]);
  if (rows.length || options.onMergeEvidence) {
    try {
      const prs = [...reportRows.entries()].map(([merge_sha, row]) => ({ merge_sha, pr_number: row.pr_number }));
      evidence = deps.github.graphql && prs.length ? collectMergeEvidence({ target: evidenceTarget, runGit: deps.runGit, graphql: deps.github.graphql, from, to: now, prs, ...(deps.evidenceCapture ?? batchedEvidenceCapture(repoName, prs.map((pr) => pr.pr_number), deps.github.graphql)) }) : unavailableMergeEvidence(prs);
      options.onMergeEvidence?.(evidence);
    } catch (error) {
      if (error instanceof ScanUpstreamError) throw error;
      throw new Error('Unable to reconstruct historical evidence');
    }
  }
  if (options.retrospective) {
    // Recomputed on every scan from the pinned inputs. Only the S2 label projections come from the checkpoint.
    const cohort = [...reportRows.entries()].map(([merge_sha, row]) => ({ pr_number: row.pr_number, merge_sha, merged_at: row.merged_at }));
    let scoring: RetrospectiveScoring = { status: 'unavailable', reasons: ['no_artifact'], failed_checks: ['artifact_missing'] };
    let labels: RetrospectiveLabelInputs = { s2Labels: [], repairPairs: [], envelope: { labeller_version: CORRECTIVE_LABELLER_VERSION, integration_branch: target.integrationBranch, as_of: now.toISOString(), computed_at: now.toISOString() } };
    if (scorer) {
      const head = scorer.head;
      // Without detection there are no outcomes: every label stays missing, never negative.
      if (deps.github.graphql && cohort.length) {
        try {
          const detected = collectCorrectiveLabels({
            target: evidenceTarget, branchName: target.integrationBranch, runGit: deps.runGit, graphql: deps.github.graphql, from, to: now, prs: cohort,
            szz: admittedProxiesFor(head.target).includes('szz'),
          });
          const s2Labels = [...reportRows.entries()].flatMap(([merge_sha, row]) => {
            const prUrl = detected.covered.get(`${row.pr_number}:${merge_sha}`);
            const label = row.labels.find((item) => item.horizon_days === head.horizon_days);
            return prUrl && label ? [{ pr_number: row.pr_number, merge_sha, pr_url: prUrl, computed_at: null, label }] : [];
          });
          labels = { s2Labels, repairPairs: detected.repairPairs, envelope: detected.envelope };
        } catch (error) {
          // Seen on cli/cli: a transient GraphQL failure here was reported as an internal error, with nothing to say it was GitHub.
          if (error instanceof ScanUpstreamError) throw error;
          throw new Error('Unable to derive corrective-rework labels');
        }
      }
      try { scoring = scorer.score(cohort, evidence.rows, { merged_from: from.toISOString(), merged_to: windowTo.toISOString() }); }
      catch (error) {
        // A score built for a time after its PR merged: no report is produced from this file.
        if (error instanceof ScoreAfterMergeError) throw new RetrospectiveUnavailableError(['provenance_invalid'], error.failedChecks);
        throw error;
      }
    }
    const build = buildRetrospective({
      scoring, prs: cohort, evidence: evidence.rows, labels, policy: options.policy ?? DEFAULT_REPORT_POLICY,
      // A fixture artifact marks the whole report as fixture data.
      dataOrigin: scoring.status === 'ok' ? scoring.data_origin : 'scan', horizons,
    });
    options.retrospective.onResult({ build, dataOrigin: scoring.status === 'ok' ? scoring.data_origin : 'scan' });
  }
  if (options.stateDir) {
    const lastSeen = allLocal.at(-1)?.mergeSha ?? null;
    const save = () => { writeScanState(options.stateDir!, stateVersions, lastSeen, [...stateBySha.values()]); progress?.clear(); };
    if (options.onStateSave) options.onStateSave(save);
    else save();
  }
  const dates = rows.map((pr) => pr.merged_at).sort();
  return buildReportDraft({
    owner: target.owner, repo: target.repo, integrationBranch: target.integrationBranch,
    scannerVersion: options.scannerVersion, scannedAt: now.toISOString(), asOf: now.toISOString(), lookbackDays,
    mergedFrom: dates[0] ?? from.toISOString(), mergedTo: windowTo.toISOString(), horizons, prs: rows, ...(options.policy ? { policy: options.policy } : {}),
  });
}
