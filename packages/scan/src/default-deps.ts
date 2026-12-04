/**
 * Ambient default dependency wiring for the survival labeller: local `git`,
 * `gh` for PR metadata/cross-references, wall clock.
 *
 * This is the ONLY scanner-core module allowed to touch ambient process
 * state (`process.env` for the token pass-through) — the labeller and
 * extractor themselves take every input explicitly, and the boundary test
 * enforces that. Callers that need full determinism (tests, golden parity)
 * inject their own {@link SurvivalLabellerDeps} instead.
 */

import { execArgvCommand } from './shell-utils.js';
import type { ScanGitHubClient, ScanPullRequest, CheckConclusion } from './orchestrate/github.js';
import {
  GIT_OUTPUT_MAX_BUFFER,
  type GitCommandResult,
  type CrossReference,
  type GitRunner,
  type SurvivalGitHubClient,
  type SurvivalLabellerDeps,
  type SurvivalLabellerTarget,
} from './survival-labeller.js';

/** Upstream (GitHub) failure surfaced by the CLI as exit code 3. */
export class ScanUpstreamError extends Error {
  override readonly name = 'ScanUpstreamError';
}

/**
 * Classify a failed `gh` invocation into an operator-actionable message.
 * The token value never appears in the message.
 */
export function classifyUpstreamFailure(result: {
  exitCode: number;
  stderr: string;
  failed?: boolean;
}): string {
  const stderr = result.stderr;
  if (result.failed) {
    return 'gh executable not found; install GitHub CLI or run with --offline';
  }
  if (/HTTP 401|authentication|not logged in|GH_TOKEN|GITHUB_TOKEN/i.test(stderr)) {
    return 'GitHub authentication failed';
  }
  if (/rate limit/i.test(stderr)) {
    const reset = stderr.match(/resets? at ([0-9TZ:.+-]+)/i);
    return reset ? `GitHub rate limit exceeded; resets at ${reset[1]}` : 'GitHub rate limit exceeded';
  }
  if (/HTTP 403/i.test(stderr)) {
    return 'GitHub authorization failed (HTTP 403)';
  }
  if (/HTTP 404|could not resolve|no pull requests found|not found/i.test(stderr)) {
    return 'GitHub resource not found';
  }
  if (result.exitCode === -1 || /timed? ?out|ETIMEDOUT/i.test(stderr)) {
    return 'GitHub request timed out';
  }
  return `GitHub request failed (gh exit ${result.exitCode})`;
}

export interface CreateDefaultDepsOptions {
  /**
   * When true, a failed `gh` call throws {@link ScanUpstreamError} instead of
   * degrading to null/[] — the CLI uses this so upstream failures surface as
   * exit code 3 rather than silent missing labels. Default false, preserving
   * the pre-extraction degradation behaviour.
   */
  strictUpstream?: boolean | undefined;
  /** Clock override (e.g. a pinned `--as-of` instant). Default: wall clock. */
  now?: (() => Date) | undefined;
  /** Wait out GitHub rate limits instead of failing. Default: fail at once. */
  rateLimitWait?: RateLimitWait | undefined;
  /** Test seam for the `gh` runner. Default: the local `gh`. */
  runGh?: ((args: readonly string[]) => GhResult) | undefined;
}

type GhResult = GitCommandResult & { failed: boolean };

/**
 * Opt-in waiting on GitHub rate limits, for long unattended scans (the
 * example-report batch). A report scan makes several REST calls per PR, so
 * one large repo can spend most of an hour's budget; without waiting, the
 * next scan fails part-way and its work is lost.
 */
export interface RateLimitWait {
  /** Total time one client may spend waiting. */
  maxWaitMs: number;
  sleep?: (ms: number) => void;
  nowMs?: () => number;
  /** Epoch ms when the exhausted budget resets, or null when unknown (secondary limits). */
  resetAtMs?: () => number | null;
  onWait?: (ms: number) => void;
}

export const isRateLimited = (stderr: string): boolean => /rate limit|HTTP 429/i.test(stderr);

const SECONDARY_LIMIT_WAIT_MS = 60_000;

function ghRateLimitResetMs(env: NodeJS.ProcessEnv): number | null {
  const result = execArgvCommand('gh', ['api', 'rate_limit'], { env });
  if (result.exitCode !== 0) return null;
  try {
    const resources = (JSON.parse(result.stdout) as { resources?: Record<string, { remaining?: number; reset?: number }> }).resources ?? {};
    const exhausted = Object.values(resources).filter((r) => r.remaining === 0 && typeof r.reset === 'number');
    return exhausted.length ? Math.max(...exhausted.map((r) => r.reset! * 1000)) : null;
  } catch {
    return null;
  }
}

/** Wraps a `gh` runner so a rate-limited call waits for the reset and retries, within `maxWaitMs`. */
export function withRateLimitWait<A>(run: (args: A) => GhResult, wait: RateLimitWait | undefined, env: NodeJS.ProcessEnv): (args: A) => GhResult {
  if (!wait) return run;
  const sleep = wait.sleep ?? ((ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms));
  const nowMs = wait.nowMs ?? Date.now;
  const resetAtMs = wait.resetAtMs ?? (() => ghRateLimitResetMs(env));
  let waited = 0;
  return (args) => {
    for (;;) {
      const result = run(args);
      if (result.exitCode === 0 || !isRateLimited(result.stderr) || waited >= wait.maxWaitMs) return result;
      const reset = resetAtMs();
      const ms = Math.min(wait.maxWaitMs - waited, reset === null ? SECONDARY_LIMIT_WAIT_MS : Math.max(0, reset - nowMs()) + 5_000);
      wait.onWait?.(ms);
      sleep(ms);
      waited += ms;
    }
  };
}

/** Cross-references read per PR: the batched lookup's `first:100`. */
const CROSS_REFERENCE_LIMIT = 100;
/** Timeline pages read per PR before giving up on finding more. */
const CROSS_REFERENCE_MAX_PAGES = 50;

/** Default deps: local `git`, `gh` for PR metadata/cross-references, wall clock. */
export function createDefaultDeps(
  target: SurvivalLabellerTarget,
  options: CreateDefaultDepsOptions = {},
): SurvivalLabellerDeps {
  const env = target.token ? { ...process.env, GH_TOKEN: target.token } : process.env;
  const strict = options.strictUpstream === true;
  const runGit: GitRunner = (args) =>
    execArgvCommand('git', ['-C', target.repoDir, ...args], {
      env,
      maxBuffer: GIT_OUTPUT_MAX_BUFFER,
    });
  const runGh = withRateLimitWait(
    options.runGh ?? ((args: readonly string[]): GhResult => execArgvCommand('gh', [...args], { env, cwd: target.repoDir })),
    options.rateLimitWait,
    env,
  );
  const github: SurvivalGitHubClient = {
    getPrMetadata(prUrl) {
      const result = runGh([
        'pr', 'view', prUrl,
        '--json', 'number,title,state,mergedAt,mergeCommit,headRefOid',
      ]);
      if (result.exitCode !== 0) {
        if (strict) throw new ScanUpstreamError(classifyUpstreamFailure(result));
        return null;
      }
      try {
        const parsed = JSON.parse(result.stdout) as {
          number?: number;
          title?: string;
          state?: string;
          mergedAt?: string | null;
          mergeCommit?: { oid?: string } | null;
          headRefOid?: string | null;
        };
        if (typeof parsed.number !== 'number') return null;
        return {
          number: parsed.number,
          title: parsed.title ?? '',
          state: parsed.state ?? '',
          mergedAt: parsed.mergedAt ?? null,
          mergeCommitSha: parsed.mergeCommit?.oid ?? null,
          headSha: parsed.headRefOid ?? null,
        };
      } catch {
        return null;
      }
    },
    listCrossReferences(prNumber) {
      // The first 100 cross-references, as the batched lookup returns them. A busy
      // PR has them past the first page of its timeline, so every page is read.
      const refs: CrossReference[] = [];
      for (let page = 1; page <= CROSS_REFERENCE_MAX_PAGES && refs.length < CROSS_REFERENCE_LIMIT; page++) {
        const result = runGh([
          'api',
          `repos/${target.owner}/${target.repo}/issues/${prNumber}/timeline?per_page=100${page > 1 ? `&page=${page}` : ''}`,
          '-H', 'Accept: application/vnd.github+json',
        ]);
        if (result.exitCode !== 0) {
          // Never strict here: labelMergedPr already degrades a failed
          // cross-reference lookup to a diagnostic plus an empty list, and the
          // pre-extraction behaviour returned [] on failure. A partial list
          // would look complete, so a failed page empties the answer too.
          return [];
        }
        let events: Array<{
          event?: string;
          created_at?: string;
          source?: { issue?: { html_url?: string; user?: { login?: string; type?: string } } };
        }>;
        try {
          events = JSON.parse(result.stdout) as typeof events;
          if (!Array.isArray(events)) return [];
        } catch {
          return [];
        }
        refs.push(...events
          .filter((event) => event.event === 'cross-referenced' && event.created_at)
          .map((event) => ({
            createdAtEpoch: Math.floor(Date.parse(event.created_at as string) / 1000),
            url: event.source?.issue?.html_url ?? '',
            // The timeline does not carry a referencing PR's base branch; sourceBaseRef stays unknown.
            sourceAuthorLogin: event.source?.issue?.user?.login ?? null,
            sourceAuthorType: event.source?.issue?.user?.type ?? null,
          }))
          .filter((ref) => Number.isFinite(ref.createdAtEpoch)));
        if (events.length < 100) break;
      }
      return refs.slice(0, CROSS_REFERENCE_LIMIT);
    },
  };
  return { runGit, github, now: options.now ?? (() => new Date()) };
}

/** GitHub client stub for `--offline` runs: no network, ever. */
export function createOfflineGitHubClient(): SurvivalGitHubClient {
  return {
    getPrMetadata: () => null,
    listCrossReferences: () => [],
  };
}


const GATEWAY_ERROR = /HTTP 50[234]/i;
const GATEWAY_RETRY_WAITS_MS = [2_000, 10_000, 30_000];

/**
 * Wraps a `gh` runner so a gateway error (502, 503, 504) is retried a few times. A report
 * scan makes thousands of calls and one transient failure otherwise ends it. Other failures,
 * a 500 included, are returned at once.
 */
export function withGatewayRetry<A>(run: (args: A) => GhResult, sleep: (ms: number) => void = (ms) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)): (args: A) => GhResult {
  return (args) => {
    for (let attempt = 0; ; attempt++) {
      const result = run(args);
      const wait = GATEWAY_RETRY_WAITS_MS[attempt];
      if (result.exitCode === 0 || wait === undefined || !GATEWAY_ERROR.test(result.stderr)) return result;
      sleep(wait);
    }
  };
}

/** GitHub API adapter for report scans. This ambient shell is the only place the token is read. */
export function createDefaultScanGitHubClient(
  target: { owner: string; repo: string; repoDir: string; token?: string },
  options: { rateLimitWait?: RateLimitWait | undefined; runGh?: ((args: readonly string[]) => GhResult) | undefined; gatewaySleep?: ((ms: number) => void) | undefined } = {},
): ScanGitHubClient {
  const env = target.token ? { ...process.env, GH_TOKEN: target.token } : process.env;
  const runGh = withGatewayRetry(
    withRateLimitWait(
      options.runGh ?? ((args: readonly string[]): GhResult => execArgvCommand('gh', [...args], { env, cwd: target.repoDir, maxBuffer: 16 * 1024 * 1024 })),
      options.rateLimitWait,
      env,
    ),
    options.gatewaySleep,
  );
  const fail = (result: GhResult): never => {
    throw new ScanUpstreamError(classifyUpstreamFailure(result));
  };
  const api = (path: string): string => {
    const result = runGh(['api', path, '-H', 'Accept: application/vnd.github+json']);
    if (result.exitCode !== 0) {
      if (/HTTP 404/i.test(result.stderr)) return '';
      return fail(result);
    }
    return result.stdout;
  };
  const parse = <T>(text: string): T | null => { try { return text ? JSON.parse(text) as T : null; } catch { throw new ScanUpstreamError('GitHub returned malformed JSON'); } };
  const toPull = (raw: { number?: number; title?: string; body?: string | null; user?: { login?: string; type?: string } | null; head?: { ref?: string; sha?: string }; labels?: { name?: string }[]; merged_at?: string | null } | null): ScanPullRequest | null => {
    if (!raw) return null;
    if (!raw.number || !raw.head?.ref || !raw.head.sha || !raw.merged_at) return null;
    return { number: raw.number, title: raw.title ?? '', body: raw.body ?? null, authorLogin: raw.user?.login ?? null, authorType: raw.user?.type ?? null, headRef: raw.head.ref, headSha: raw.head.sha, labels: (raw.labels ?? []).flatMap((label) => label.name ? [label.name] : []), mergedAt: raw.merged_at };
  };
  /**
   * REST `pulls/{n}` answers 422 for a PR that changed too many files (it
   * computes diff stats). GraphQL returns the same fields without them.
   */
  const pullViaGraphql = (number: number): ScanPullRequest | null => {
    const query = 'query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){number title body author{login __typename} headRefName headRefOid labels(first:100){nodes{name}} mergedAt}}}';
    const result = runGh(['api', 'graphql', '-f', `query=${query}`, '-f', `o=${target.owner}`, '-f', `r=${target.repo}`, '-F', `n=${number}`]);
    if (result.exitCode !== 0) return fail(result);
    const pr = parse<{ data?: { repository?: { pullRequest?: { number?: number; title?: string; body?: string | null; author?: { login?: string; __typename?: string } | null; headRefName?: string; headRefOid?: string; labels?: { nodes?: { name?: string }[] }; mergedAt?: string | null } | null } } }>(result.stdout)?.data?.repository?.pullRequest;
    if (!pr) return null;
    return toPull({
      ...(pr.number !== undefined ? { number: pr.number } : {}),
      ...(pr.title !== undefined ? { title: pr.title } : {}),
      body: pr.body ?? null,
      user: pr.author ? { ...(pr.author.login !== undefined ? { login: pr.author.login } : {}), ...(pr.author.__typename !== undefined ? { type: pr.author.__typename } : {}) } : null,
      head: { ...(pr.headRefName !== undefined ? { ref: pr.headRefName } : {}), ...(pr.headRefOid !== undefined ? { sha: pr.headRefOid } : {}) },
      labels: pr.labels?.nodes ?? [],
      merged_at: pr.mergedAt ?? null,
    });
  };
  return {
    graphql(query, variables) {
      const args = ['api', 'graphql', '-f', `query=${query}`];
      for (const [key, value] of Object.entries(variables)) {
        if (value !== null) args.push(typeof value === 'number' ? '-F' : '-f', `${key}=${value}`);
      }
      const result = runGh(args);
      // gh exits 1 on any GraphQL error but still prints the partial response. NOT_FOUND is
      // per-alias: a commit message that names an issue or a deleted PR. Enumeration reads
      // those aliases as null, exactly as the corpus runner (createGhGraphql) does.
      type Partial = { data?: unknown; errors?: { type?: string }[] } | null;
      const partial = ((): Partial => { try { return result.stdout ? JSON.parse(result.stdout) as Partial : null; } catch { return null; } })();
      if (partial?.data && partial.errors?.length && partial.errors.every((error) => error.type === 'NOT_FOUND')) return partial.data;
      if (result.exitCode !== 0) return fail(result);
      const response = parse<{ data?: unknown; errors?: unknown[] }>(result.stdout);
      if (!response?.data || response.errors?.length) throw new ScanUpstreamError('GitHub historical evidence is unavailable');
      return response.data;
    },
    async getRepo() {
      await Promise.resolve();
      // REST `id` is the repository's databaseId.
      const repo = parse<{ id?: unknown; default_branch?: string; private?: boolean }>(api(`repos/${target.owner}/${target.repo}`));
      if (!repo?.default_branch) throw new ScanUpstreamError('GitHub repository metadata is unavailable');
      return { defaultBranch: repo.default_branch, private: repo.private === true, databaseId: typeof repo.id === 'number' && Number.isSafeInteger(repo.id) && repo.id > 0 ? repo.id : null };
    },
    async getPullRequest(number: number): Promise<ScanPullRequest | null> {
      await Promise.resolve();
      const result = runGh(['api', `repos/${target.owner}/${target.repo}/pulls/${number}`, '-H', 'Accept: application/vnd.github+json']);
      if (result.exitCode !== 0) {
        if (/HTTP 404/i.test(result.stderr)) return null;
        if (/HTTP 422/i.test(result.stderr) && /too many files/i.test(result.stderr)) return pullViaGraphql(number);
        return fail(result);
      }
      return toPull(parse(result.stdout));
    },
    async listPullCommits(number: number): Promise<string[]> {
      await Promise.resolve();
      const messages: string[] = [];
      for (let page = 1; page <= 100; page++) {
        const commits = parse<{ commit?: { message?: string } }[]>(api(`repos/${target.owner}/${target.repo}/pulls/${number}/commits?per_page=100&page=${page}`)) ?? [];
        messages.push(...commits.flatMap((commit) => commit.commit?.message ? [commit.commit.message] : []));
        if (commits.length < 100) break;
      }
      return messages;
    },
    async getCheckConclusion(sha: string): Promise<CheckConclusion> {
      await Promise.resolve();
      const checks = parse<{ check_runs?: { conclusion?: string | null }[] }>(api(`repos/${target.owner}/${target.repo}/commits/${sha}/check-runs?per_page=100`));
      const conclusions = (checks?.check_runs ?? []).map((check) => check.conclusion).filter((x): x is string => typeof x === 'string');
      if (!conclusions.length) return 'none';
      if (conclusions.some((x) => x === 'failure' || x === 'timed_out' || x === 'action_required')) return 'failure';
      if (conclusions.every((x) => x === 'success')) return 'success';
      return 'neutral';
    },
  };
}
