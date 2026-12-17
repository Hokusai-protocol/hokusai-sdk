/**
 * Outcomes for a named list of merged PRs (HOK-3720).
 *
 * For callers that already know which PRs they care about, such as PRs scored
 * while they were open. Detection, coverage and the horizon rule are the
 * report's own (`collectCorrectiveLabels`, `deriveCorrectiveLabel`); nothing
 * here decides what rework is.
 *
 * A PR gets an answer only when its whole horizon has passed and detection
 * covered it. Anything else says why, and is never read as "not reworked".
 */
import { admittedProxiesFor, deriveCorrectiveLabel, type HorizonDays } from '@hokusai/core';
import { CORRECTIVE_LABELLER_VERSION } from '../corpus/corrective.js';
import type { GraphqlRunner } from '../corpus/enumerate.js';
import type { GitRunner, SurvivalLabellerTarget } from '../survival-labeller.js';
import { collectCorrectiveLabels } from './corrective-labels.js';

export interface OutcomePr {
  pr_number: number;
  /** The commit GitHub reports as the PR's merge commit. */
  merge_sha: string;
}

export type OutcomeStatus =
  | 'known'
  /** The horizon has not passed yet. */
  | 'immature'
  /** Not found on the branch, or its history could not be read in full. */
  | 'not_covered';

export interface PrOutcome extends OutcomePr {
  repo: string;
  branch: string;
  status: OutcomeStatus;
  /** Set only when `status` is `known`. */
  reworked: boolean | null;
  /** The kinds of evidence behind a rework, such as `revert`. */
  reasons: string[];
  definition: string;
  horizon_days: HorizonDays;
  labeller_version: string;
  as_of: string;
}

const DAY_MS = 86_400_000;

export function collectOutcomes(input: {
  /** `integrationBranch` is the branch the PRs merged into. */
  target: SurvivalLabellerTarget;
  runGit: GitRunner;
  graphql: GraphqlRunner;
  prs: readonly OutcomePr[];
  definition: string;
  horizonDays: HorizonDays;
  asOf: Date;
  /** Passed through to detection; names PRs. */
  onDiagnostic?: (line: string) => void;
}): PrOutcome[] {
  const { target, runGit, asOf } = input;
  const landedAt = new Map<string, number>();
  for (const { merge_sha } of input.prs) {
    const shown = runGit(['show', '-s', '--format=%ct', merge_sha]);
    const at = Number(shown.stdout.trim()) * 1000;
    if (shown.exitCode === 0 && at > 0) landedAt.set(merge_sha, at);
  }
  const mature = input.prs.filter((pr) => {
    const at = landedAt.get(pr.merge_sha);
    return at !== undefined && at + input.horizonDays * DAY_MS <= asOf.getTime();
  });
  const labels = mature.length
    ? collectCorrectiveLabels({
        target,
        branchName: target.integrationBranch,
        runGit,
        graphql: input.graphql,
        from: new Date(Math.min(...mature.map((pr) => landedAt.get(pr.merge_sha)!)) - DAY_MS),
        to: asOf,
        prs: mature,
        szz: admittedProxiesFor(input.definition).includes('szz'),
        ...(input.onDiagnostic ? { onDiagnostic: input.onDiagnostic } : {}),
      })
    : null;

  return input.prs.map((pr) => {
    const answer = (status: OutcomeStatus, reworked: boolean | null = null, reasons: string[] = []): PrOutcome => ({
      repo: `${target.owner}/${target.repo}`,
      branch: target.integrationBranch,
      pr_number: pr.pr_number,
      merge_sha: pr.merge_sha,
      status,
      reworked,
      reasons,
      definition: input.definition,
      horizon_days: input.horizonDays,
      labeller_version: CORRECTIVE_LABELLER_VERSION,
      as_of: asOf.toISOString(),
    });
    if (landedAt.has(pr.merge_sha) && !mature.includes(pr)) return answer('immature');
    const prUrl = labels?.covered.get(`${pr.pr_number}:${pr.merge_sha}`);
    if (!labels || !prUrl) return answer('not_covered');
    const row = deriveCorrectiveLabel({
      prUrl,
      horizon_days: input.horizonDays,
      // Coverage stands in for the S2 label here, and only the verdict leaves this function.
      base_label_hash: '',
      base_label_present: true,
      repair_pairs: labels.repairPairs,
      envelope: { ...labels.envelope, definition_version: input.definition },
    });
    return answer('known', row.corrective, row.corrective ? row.reason_codes : []);
  });
}
