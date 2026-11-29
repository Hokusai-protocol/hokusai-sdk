/**
 * Corrective-rework detection for a report scan (HOK-2826 step 6a).
 *
 * Runs the existing detector (`correctiveCorpusRepo`) over the scan's own
 * window, so the retrospective gets its repair pairs from the scan itself.
 * Nothing here decides what rework is: detection, acceptance and repair-pair
 * measurement are the corpus pipeline's, unchanged.
 *
 * Raw PR text is read by the detector in memory. Only repair pairs and the
 * identities of the PRs detection covered leave this module, and neither is
 * written to the report or the checkpoint.
 */
import type { CorrectiveEnvelope, RepairPairV1 } from '@hokusai/core';
import {
  correctiveCorpusRepo,
  correctiveEnvelope,
} from '../corpus/corrective.js';
import { prefetchIssueMeta } from '../corpus/corrective-szz.js';
import {
  enumerateCorpusRepo,
  type GraphqlRunner,
} from '../corpus/enumerate.js';
import { prefetchCrossReferences } from '../corpus/label.js';
import type {
  GitRunner,
  SurvivalLabellerTarget,
} from '../survival-labeller.js';
import { corpusUntil } from './merge-evidence.js';

export interface ScanCorrectiveLabels {
  /** Accepted repair pairs whose original is a report PR. */
  repairPairs: RepairPairV1[];
  /**
   * Report PRs detection covered, keyed `pr_number:merge_sha`, with the PR URL
   * repair pairs use. A PR that is not here has no outcome: it is never read
   * as "not reworked".
   */
  covered: Map<string, string>;
  envelope: Omit<CorrectiveEnvelope, 'schema_version' | 'definition_version'>;
}

export function collectCorrectiveLabels(input: {
  /** `integrationBranch` may be a pinned commit; `branchName` is what the envelope records. */
  target: SurvivalLabellerTarget;
  branchName: string;
  runGit: GitRunner;
  graphql: GraphqlRunner;
  from: Date;
  to: Date;
  prs: readonly { pr_number: number; merge_sha: string }[];
  /** Run P3 blame. Only needed when the head's target admits `szz`. */
  szz: boolean;
  onDiagnostic?: (line: string) => void;
}): ScanCorrectiveLabels {
  const { target, runGit, graphql } = input;
  const repo = `${target.owner}/${target.repo}`;
  const {
    schema_version: _schema,
    definition_version: _definition,
    ...envelope
  } = correctiveEnvelope(input.branchName, input.to, input.to);
  void _schema;
  void _definition;
  const records = enumerateCorpusRepo(
    {
      repo,
      branch: target.integrationBranch,
      defaultBranchNames: [input.branchName],
      from: input.from,
      until: corpusUntil(input.to),
    },
    { runGit, graphql },
  ).records;
  const wanted = new Set(
    input.prs.map((pr) => `${pr.pr_number}:${pr.merge_sha}`),
  );
  const keyOf = (record: { pr_number: number; merge_sha: string }) =>
    `${record.pr_number}:${record.merge_sha}`;
  // Report PRs are the originals. Every other PR in the window can only be a fix.
  const originals = records.filter((record) => wanted.has(keyOf(record)));
  const laterPrs = records.filter((record) => !wanted.has(keyOf(record)));
  const crossReferences = prefetchCrossReferences(
    repo,
    originals.map((record) => record.pr_number),
    graphql,
  );
  const issues = prefetchIssueMeta(
    repo,
    records.flatMap((record) => record.closing_issues),
    graphql,
  );
  const result = correctiveCorpusRepo(
    {
      repo,
      branch: target.integrationBranch,
      originals,
      laterPrs,
      from: input.from,
      asOf: input.to,
      crossReferences,
      issues,
      szz: input.szz,
      s2Rows: [],
    },
    // The scan's pinned clock, so a re-scan gives the same envelope.
    {
      runGit,
      now: () => input.to,
      ...(input.onDiagnostic ? { onDiagnostic: input.onDiagnostic } : {}),
    },
  );
  const covered = new Map(
    originals.map((record) => [keyOf(record), record.pr_url]),
  );
  // An accepted fix that git could not measure has no repair pair. Its original's outcome is unknown, not negative.
  const failed = new Set(result.failedPairs);
  const unmeasured = new Set(
    result.candidates
      .filter((candidate) => failed.has(candidate.candidate_id))
      .map((candidate) => candidate.original.pr_url),
  );
  for (const [key, url] of covered)
    if (unmeasured.has(url)) covered.delete(key);
  // A failed blame cannot be tied to one original, so no outcome is trusted.
  if (result.szz.failed > 0) covered.clear();
  return { repairPairs: result.repairPairs, covered, envelope };
}
