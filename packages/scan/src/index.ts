/**
 * @hokusai/scan — the Arbiter scanner core (HOK-2816).
 *
 * The survival labeller and candidate-feature extractor, callable three
 * equivalent ways: as a library (this surface), as the `hokusai-scan` CLI,
 * and as the packaged GitHub Action. All three share one code path and
 * produce byte-identical output for the same inputs.
 *
 * Wire-format contracts live in `@hokusai/core` and are re-exported here for
 * convenience; execution stays on this side of the boundary (Arbiter R1).
 */

export {
  SCAN_CONTRACT,
  scanContractVersion,
  type ScanContract,
} from './contract.js';
export {
  applyReportSuppression,
  DEFAULT_REPORT_POLICY,
  ArbiterReportBuildError,
  type ArbiterReportDraftV1,
} from './report/suppression.js';

// Shadow mode (HOK-2820): silent scheduled scoring of merged PRs. Never
// visible on a PR, never gating; see docs/arbiter/shadow-mode.md.
export {
  BASELINE_V0,
  BASELINE_V0_WEIGHTS,
  NULL_STATIC_FEATURES,
  SHADOW_COMMANDS,
  ShadowError,
  computeShadowReport,
  discoverMerges,
  isAncestor,
  isShadowCommand,
  runShadowBackfill,
  runShadowCli,
  runShadowReport,
  runShadowScore,
  type DiscoveredMerge,
  type DiscoverMergesResult,
  type ReportMetrics,
  type RunShadowBackfillOptions,
  type RunShadowBackfillResult,
  type RunShadowReportOptions,
  type RunShadowScoreOptions,
  type RunShadowScoreResult,
  type ShadowCliIO,
  type ShadowCommand,
  type ShadowReport,
  type ShadowScorer,
  type ThresholdSweepEntry,
} from './shadow/index.js';

export {
  extractCandidateFeatures,
  validateCandidateFeatures,
  CANDIDATE_FEATURES_SCHEMA_VERSION,
  type CandidateDescriptionLengthBucket,
  type CandidateDomain,
  type CandidateFeatureContract,
  type CandidateFeatureKey,
  type CandidateFeatureValidationIssue,
  type CandidateFeaturesOptions,
  type CandidateFeaturesV1,
  type CandidateFilesTouchedBucket,
  type CandidateLanguage,
  type CandidateRepoSizeBucket,
  type CandidateRiskLevel,
  type CandidateTaskType,
} from './candidate-features.js';

export {
  GIT_OUTPUT_MAX_BUFFER,
  SURVIVAL_LABELLER_VERSION,
  SURVIVAL_NORMALIZATION_VERSION,
  classifyCommitActor,
  enumerateMergedPrs,
  isSkippedPr,
  labelMergedPr,
  parseZeroContextDiff,
  resolveMergedPr,
  summarizeLabels,
  type CrossReference,
  type GitCommandResult,
  type GitRunner,
  type HorizonBaseRate,
  type LabelMergedPrOptions,
  type MergedPrRef,
  type PrMetadata,
  type SkippedPr,
  type SurvivalGitHubClient,
  type SurvivalLabellerDeps,
  type SurvivalLabellerTarget,
  type SurvivalSummary,
} from './survival-labeller.js';

export {
  ScanUpstreamError,
  classifyUpstreamFailure,
  createDefaultDeps,
  createDefaultScanGitHubClient,
  createOfflineGitHubClient,
  type CreateDefaultDepsOptions,
} from './default-deps.js';

export {
  COMPLEXITY_METRIC_ID,
  DEFAULT_TIMEOUTS_MS,
  LEGACY_SCAN_CONFIG_FILENAME,
  SCAN_CONFIG_FILENAME,
  collectCiBuildEvidence,
  collectStaticFeatures,
  countTscErrors,
  fileComplexity,
  readCommittedStaticAnalysisConfig,
  sumEslintErrors,
  type StaticBuildEvidence,
  type StaticFeaturesOptions,
  type StaticFeaturesResult,
  type StaticFeaturesTimeouts,
} from './static-features.js';

export {
  extractPrNumber,
  parseNameStatusOutput,
  parseRevertAcknowledgements,
  type NameStatusEntry,
} from './diff-parsing.js';

export {
  escapeShellArg,
  execArgvCommand,
  execShellCommand,
  type ExecArgvCommandOptions,
  type ExecArgvCommandResult,
} from './shell-utils.js';

export {
  ScanInputError,
  validateAsOf,
  validateGithubRepo,
  validateHorizons,
  validateIntegrationBranch,
  validateMaxPrs,
  validatePrNumber,
  validatePrUrl,
  validateRepoDir,
  validateTokenEnvName,
  type GithubRepoRef,
  type ScanCommonInputs,
  type ScanExtractInputs,
  type ScanInputs,
  type ScanLabelInputs,
} from './inputs.js';

export {
  serializeCandidateFeatures,
  serializeSurvivalLabels,
  sortMergedPrsForEmission,
} from './serialize.js';

// Contract-type re-exports from @hokusai/core, so scan consumers do not need
// a direct core import for the common wire types.
export {
  ARBITER_SURVIVAL_LABEL_SCHEMA_VERSION,
  HORIZONS,
  MISSING_REASON_CODES,
  REASON_CODES,
  SUBSTANTIAL_REWRITE_THRESHOLD,
  buildArbiterSurvivalLabel,
  canonicalHash,
  canonicalSerialize,
  deriveReportOutcome,
  validateCandidateFeaturesV1,
  type ArbiterSurvivalLabelV1,
  type HorizonDays,
  type LabelProvenance,
  type LineRange,
  type LineRangeAnchor,
  type MissingReasonCode,
  type ReasonCode,
  type ReportOutcome,
  type ReproducibilityEnvelope,
  type SurvivalOutcome,
  type UndoneBy,
} from '@hokusai/core';


export {
  buildAggregates,
  buildCoverage,
} from './report/aggregate.js';
export { buildReportDraft, emitReport, emitReportV2, type BuildReportDraftInput } from './report/build.js';
export { wilsonInterval, katzLogRatioInterval, nearestRankQuartiles, quartileOf, type Interval, type RatioInterval } from './report/stats.js';
export { attributePullRequest, resolveAttributionConfig, toReportAttribution, AttributionConfigError, HARNESS_REGISTRY, MODEL_SIGNATURES, GENERIC_AGENT_SIGNATURES, extractMetadataBlock, type AttributionPrInput, type AttributionConfig, type PrAttribution, type AttributionMethod } from './attribution/index.js';
export { enumerateWindow, type EnumerateWindowOptions, type EnumerateWindowResult, type WindowMerge } from './orchestrate/enumerate.js';
export { resolveIntegrationBranch, IntegrationBranchError, type IntegrationBranchEvidence } from './orchestrate/integration-branch.js';
export { runReportScan, retrospectiveStateConfig, RetrospectiveUnavailableError, type RetrospectivePin, type RetrospectiveScoresPin, type RetrospectiveScanOptions, type RetrospectiveScanResult, type RunReportScanOptions, type ScanReportDeps, type ScanReportTarget } from './orchestrate/scan-report.js';
export type { MergeEvidenceResult, MergeEvidenceRow, MissingEvidenceReason } from './orchestrate/merge-evidence.js';
export { loadRetrospectiveScorer, scoreRetrospective, FIXTURE_LINEAR_RUNTIME, HEAD_ARTIFACT_SCHEMA, SPLIT_MANIFEST_SCHEMA, SCORER_FEATURE_CONTRACT, SCORER_PREPROCESSING, SCORER_LOAD_CHECKS, type LoadedRetrospectiveScorer, type PrScoring, type RetrospectiveScorerInput, type RetrospectiveScoring, type RetrospectiveScoringOk, type RetrospectiveScoringUnavailable, type ScorablePr, type ScorerLoadCheck, type ScorerRuntime } from './retrospective/scorer.js';
export { loadPrecomputedScores, ScoreAfterMergeError, PRECOMPUTED_SCORES_SCHEMA, PRECOMPUTED_ARTIFACT_FORMAT, type MembershipCheck, type PrecomputedScoresInput } from './retrospective/precomputed.js';
export { buildRetrospective, composeReportV2, deriveRetrospectiveTarget, type BuildRetrospectiveInput, type RetrospectiveBuild, type RetrospectiveCohortPr, type RetrospectiveLabelInputs, type RetrospectivePrRow, type RetrospectiveS2Base, s2BaseFromLabel } from './retrospective/results.js';
export { createOfflineScanGitHubClient, type ScanGitHubClient, type ScanPullRequest, type ScanRepository, type CheckConclusion } from './orchestrate/github.js';

export { readScanState, writeScanState, scanConfigHash, type ScanStateHeader, type ScanStateRow, type ScanStateSnapshot, type ScanStateVersions } from './orchestrate/state.js';
export { enumerateCorpusRepo, type CorpusEnumerateDeps, type CorpusEnumerateTarget, type CorpusEnumerationStats, type CorpusPrRecord, type GraphqlRunner, type LandedBy } from './corpus/enumerate.js';
export { extractCorpusPrNumbers } from './corpus/pr-refs.js';
export { collectOutcomes, type OutcomePr, type OutcomeStatus, type PrOutcome } from './orchestrate/outcomes.js';
export { parseCohortManifest, runnableRepos, RUNNABLE_STATUSES, type CohortManifest, type CohortRepo, type CohortStatus } from './corpus/manifest.js';
export { hashRepo, hashRepoId, isRepoDatabaseId, repoKey } from './repo-identity.js';
export { decideExample, parseExampleManifest, TrainingExclusion, EXAMPLE_SELECTION_VERSION, EXCLUDED_REASON, type ExampleCandidate, type ExampleDecision, type ExampleManifest, type ExampleProbeInput, type ExampleProbeMetrics, type ExampleThresholds } from './example-reports/select.js';
export { checkCopy, htmlToText, reviewExampleReport, EXAMPLE_REVIEW_VERSION, type CopyFinding, type ExampleReviewInput, type ExampleReviewResult, type ReviewCheck, type ReviewCheckCode } from './example-reports/review.js';
export { runExampleBatch, repoSlug, EXAMPLE_BATCH_VERSION, type BatchDeps, type BatchOptions, type BatchState, type RepoState } from './example-reports/batch.js';
export { SCAN_VERSION } from './version.js';
export { buildContributionPayload, submitReport, ContributionPayloadError } from './report/contribute.js';
export { runScoredReport, chooseLookback, checkConsentRecord, scoredReportScanArgs, scoredReportPaths, scoredReportWindow, ScoredReportRefusal, SCORED_REPORT_STEPS, SCORED_REPORT_DEFAULTS, SCORED_REPORT_TARGET, SCORED_REPORT_HORIZON_DAYS, SCORED_REPORT_VERSION, type ScoredReportDeps, type ScoredReportOptions, type ScoredReportPlan, type ScoredReportState, type ScoredReportStep } from './scored-report/run.js';

export {
  attributePublicAgent,
  ATTRIBUTED_AGENTS,
  MULTIPLE_AGENTS,
  PUBLIC_AGENT_ATTRIBUTION_VERSION,
  PUBLIC_AGENTS,
  type AttributedAgent,
  type PublicAgent,
  type PublicAgentAttribution,
  type PublicAgentInput,
} from './attribution/index.js';
