import type { ScanUpstreamError } from '../default-deps.js';
import type { GraphqlRunner } from '../corpus/enumerate.js';
export interface ScanRepository {
  defaultBranch: string; private: boolean;
  /** GitHub's stable repository ID (`databaseId`); survives renames and transfers. Absent or null when unknown. */
  databaseId?: number | null;
}
export interface ScanPullRequest {
  number: number; title: string; body: string | null; authorLogin: string | null; authorType: string | null; headRef: string; headSha: string; labels: string[];
  /**
   * When GitHub merged the PR. Null when it was closed without merging: a maintainer landed
   * its change by hand, or a merge bot closes rather than merges. The scan only looks up PRs
   * that a commit on the integration branch names, so the change did land.
   */
  mergedAt: string | null;
}
export type CheckConclusion = 'success' | 'failure' | 'neutral' | 'none' | null;
export interface ScanGitHubClient {
  readonly offline?: boolean;
  /** Historical evidence capture; absent when offline. */
  graphql?: GraphqlRunner;
  getRepo(): Promise<ScanRepository>;
  getPullRequest(number: number): Promise<ScanPullRequest | null>;
  listPullCommits(number: number): Promise<string[]>;
  getCheckConclusion(sha: string): Promise<CheckConclusion>;
}
export function createOfflineScanGitHubClient(): ScanGitHubClient {
  return {
    offline: true,
    async getRepo() { await Promise.resolve(); return { defaultBranch: '', private: false }; },
    async getPullRequest() { await Promise.resolve(); return null; },
    async listPullCommits() { await Promise.resolve(); return []; },
    async getCheckConclusion() { await Promise.resolve(); return null; },
  };
}
export type ScanUpstreamFailure = ScanUpstreamError;
