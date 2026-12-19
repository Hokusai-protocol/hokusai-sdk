import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { validateArbiterReportV2 } from '@hokusai/core';
import { DEFAULT_REPORT_POLICY } from '../report/suppression.js';
import { repoKey } from '../repo-identity.js';
import { repoSlug } from './batch.js';
import {
  githubRepoVisibility,
  loadExclusion,
  type ExampleCliIO,
} from './cli.js';
import { htmlToText, reviewExampleReport } from './review.js';
import { parseExampleManifest, type TrainingExclusion } from './select.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const SHA256 = /^[a-f0-9]{64}$/;
const hash = (bytes: string) =>
  createHash('sha256').update(bytes).digest('hex');
const repoPattern = /^[\w.-]+\/[\w.-]+$/;
const validRepo = (repo: string) =>
  repoPattern.test(repo) &&
  repo.split('/').every((part) => part !== '.' && part !== '..');

interface Approval {
  repo: string;
  report_sha256: string;
  page_sha256: string;
  approved_by: string;
}

export interface PublicationOptions {
  batchDir: string;
  exclusion: TrainingExclusion;
  repos: string[];
  approvals: Approval[];
  optOuts: string[];
  asOf: number;
  horizonDays: number;
  apply: boolean;
  capturePreviews?: boolean;
}

export interface PublicationSite {
  repoIsPublic(repo: string): boolean;
  stagedReport(repo: string): Promise<{ report: unknown; page: string }>;
  setVisibility(repo: string, visibility: 'PRIVATE' | 'PUBLIC'): Promise<void>;
}

function parseOptOuts(value: unknown): string[] {
  if (!Array.isArray(value))
    throw new Error(
      'the opt-out file must be a JSON array of GitHub owner/name strings',
    );
  return value.map((repo: unknown) => {
    if (typeof repo !== 'string' || !validRepo(repo))
      throw new Error('invalid repository in opt-out list');
    return repo;
  });
}

function parseApprovals(value: unknown): Approval[] {
  if (!Array.isArray(value))
    throw new Error('the approvals file must contain a JSON array');
  const seen = new Set<string>();
  return value.map((entry: unknown) => {
    const a = entry as Partial<Approval> | null;
    if (
      !a ||
      typeof a.repo !== 'string' ||
      !validRepo(a.repo) ||
      typeof a.report_sha256 !== 'string' ||
      !SHA256.test(a.report_sha256) ||
      typeof a.page_sha256 !== 'string' ||
      !SHA256.test(a.page_sha256) ||
      typeof a.approved_by !== 'string' ||
      !a.approved_by.trim()
    )
      throw new Error(
        'each approval needs repo, report_sha256, page_sha256 and approved_by',
      );
    if (seen.has(repoKey(a.repo)))
      throw new Error(`duplicate approval for ${a.repo}`);
    seen.add(repoKey(a.repo));
    return a as Approval;
  });
}

/** A reviewed window is due once another complete outcome horizon has elapsed. */
export function refreshDue(
  asOf: string,
  clock: number,
  horizonDays: number,
): boolean {
  const scanTime = Date.parse(asOf);
  return Number.isFinite(scanTime) && clock - scanTime >= horizonDays * DAY_MS;
}

export async function publishExamples(
  options: PublicationOptions,
  site: PublicationSite,
) {
  const optedOut = new Set(options.optOuts.map(repoKey));
  const approvals = new Map(
    options.approvals.map((approval) => [repoKey(approval.repo), approval]),
  );
  const outcomes: {
    repo: string;
    status: string;
    detail?: string;
    report_sha256?: string;
    page_sha256?: string;
    refresh_due?: boolean;
  }[] = [];

  // Honor removals even if an unrelated candidate fails its checks.
  for (const repo of new Map(
    options.optOuts.map((repo) => [repoKey(repo), repo]),
  ).values()) {
    try {
      if (options.apply) await site.setVisibility(repo, 'PRIVATE');
      outcomes.push({
        repo,
        status: options.apply ? 'withdrawn' : 'would_withdraw',
      });
    } catch (error) {
      outcomes.push({
        repo,
        status: 'failed',
        detail: (error as Error).message,
      });
    }
  }

  for (const repo of options.repos) {
    if (optedOut.has(repoKey(repo))) continue;
    try {
      if (!validRepo(repo))
        throw new Error('invalid repository in batch state');
      if (options.exclusion.has(repo))
        throw new Error(
          'example repository is in the training or held-out inventory',
        );
      const dir = join(options.batchDir, repoSlug(repo));
      const read = (file: string) => readFileSync(join(dir, file), 'utf8');
      const reportBytes = read('report.json');
      const report: unknown = JSON.parse(reportBytes);
      const valid = validateArbiterReportV2(report);
      if (!valid.ok)
        throw new Error('publication requires a valid scored v2 payload');
      const rescan: unknown = JSON.parse(read('rescan.json'));
      if (!site.repoIsPublic(repo))
        throw new Error(
          'example publication requires a public GitHub repository',
        );
      let page: string;
      if (options.capturePreviews) {
        const staged = await site.stagedReport(repo);
        if (!isDeepStrictEqual(report, staged.report))
          throw new Error('hosted payload differs from the batch report');
        page = staged.page;
        writeFileSync(join(dir, 'report.html'), page, { mode: 0o600 });
      } else page = read('report.html');
      const digest = {
        report_sha256: hash(reportBytes),
        page_sha256: hash(page),
      };
      const due = refreshDue(
        valid.value.scan.as_of,
        options.asOf,
        options.horizonDays,
      );
      const review = (rendered: string) =>
        reviewExampleReport({
          report,
          rescan,
          expectedRepo: repo,
          exclusion: options.exclusion,
          repoVisibility: 'public',
          pageText: htmlToText(rendered),
        });
      const checked = review(page);
      if (!checked.passed)
        throw new Error(
          checked.checks
            .filter((check) => !check.passed)
            .map((check) => check.code)
            .join(', '),
        );

      const approval = approvals.get(repoKey(repo));
      const approved =
        approval?.report_sha256 === digest.report_sha256 &&
        approval?.page_sha256 === digest.page_sha256;
      if (!options.apply) {
        outcomes.push({
          repo,
          status: approved ? 'ready' : 'needs_sign_off',
          ...digest,
          refresh_due: due,
        });
        continue;
      }
      if (!approved)
        throw new Error(
          'owner sign-off for the exact report and page is required',
        );
      const staged = await site.stagedReport(repo);
      if (!isDeepStrictEqual(report, staged.report))
        throw new Error('hosted payload differs from the approved report');
      if (!review(staged.page).passed)
        throw new Error('hosted report page failed review');
      if (htmlToText(staged.page) !== htmlToText(page))
        throw new Error('hosted page text differs from the approved page');
      await site.setVisibility(repo, 'PUBLIC');
      outcomes.push({ repo, status: 'published', ...digest, refresh_due: due });
    } catch (error) {
      outcomes.push({
        repo,
        status: 'failed',
        detail: (error as Error).message,
      });
    }
  }
  return outcomes;
}

export function hostedPublicationSite(
  origin: string,
  cookie: string,
  csrf: string,
  fetcher = fetch,
): Omit<PublicationSite, 'repoIsPublic'> {
  const site = new URL(origin);
  if (
    site.protocol !== 'https:' ||
    site.username ||
    site.password ||
    site.pathname !== '/' ||
    site.search ||
    site.hash
  )
    throw new Error('--site must be an HTTPS origin');
  const repoPath = (repo: string) => {
    if (!validRepo(repo)) throw new Error('invalid repository');
    return repo.split('/').map(encodeURIComponent).join('/');
  };
  async function request(path: string, options?: RequestInit) {
    const response = await fetcher(new URL(path, site), {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
      headers: {
        ...options?.headers,
        Cookie: cookie,
        'Cache-Control': 'no-cache',
      },
    });
    if (!response.ok)
      throw new Error(`hosted report returned HTTP ${response.status}`);
    return response;
  }
  return {
    async stagedReport(repo) {
      const path = repoPath(repo);
      const payload = await request(`/api/arbiter/reports/${path}?preview=1`);
      const page = await request(`/r/${path}?preview=1`);
      return { report: await payload.json(), page: await page.text() };
    },
    async setVisibility(repo, visibility) {
      const response = await request(
        `/api/arbiter/reports/${repoPath(repo)}/visibility`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({ visibility }),
        },
      );
      const body = (await response.json()) as { visibility?: string };
      if (body.visibility !== visibility)
        throw new Error('site did not confirm the requested visibility');
    },
  };
}

export async function runExamplePublishCli(
  argv: readonly string[],
  io: ExampleCliIO,
): Promise<{ exitCode: number }> {
  try {
    const { values } = parseArgs({
      args: [...argv],
      options: {
        manifest: { type: 'string' },
        out: { type: 'string' },
        site: { type: 'string' },
        approvals: { type: 'string' },
        'opt-outs': { type: 'string' },
        'exclude-hashes': { type: 'string' },
        'as-of': { type: 'string' },
        apply: { type: 'boolean' },
        'withdraw-only': { type: 'boolean' },
        'refresh-plan': { type: 'boolean' },
        'capture-previews': { type: 'boolean' },
      },
    });
    const read = (path: string): unknown =>
      JSON.parse(readFileSync(resolve(io.cwd, path), 'utf8'));
    if (
      !values.manifest ||
      !values['opt-outs'] ||
      (!values.out && !values['withdraw-only'])
    )
      throw new Error(
        'example-publish needs --manifest and --opt-outs, plus --out or --withdraw-only',
      );
    const manifestPath = resolve(io.cwd, values.manifest);
    const manifest = parseExampleManifest(
      read(manifestPath),
      DEFAULT_REPORT_POLICY.min_reworked_for_retrospective,
    );
    // Reports now come from the fine-tuned model (HOK-3722): its training and held-out repos are excluded too.
    const { exclusion } = loadExclusion(manifest, manifestPath, true);
    if (values['exclude-hashes'])
      exclusion.addHashedList(
        read(values['exclude-hashes']) as { salt: string; sha256: string[] },
      );
    const batchDir = resolve(io.cwd, values.out ?? '.');
    const allowed = new Set(
      manifest.candidates.map(({ repo }) => repoKey(repo)),
    );
    const batch = values['withdraw-only']
      ? null
      : (read(join(batchDir, 'batch-state.json')) as {
          repos: Record<string, unknown>;
        });
    const repos = batch ? Object.keys(batch.repos) : [];
    if (repos.some((repo) => !validRepo(repo) || !allowed.has(repoKey(repo))))
      throw new Error(
        'batch state contains a repository outside the example manifest',
      );
    const optOuts = parseOptOuts(read(values['opt-outs']));
    if (optOuts.some((repo) => !allowed.has(repoKey(repo))))
      throw new Error(
        'opt-out list contains a repository outside the example manifest',
      );
    const asOf = values['as-of'] ? Date.parse(values['as-of']) : Date.now();
    if (!Number.isFinite(asOf)) throw new Error('invalid --as-of');
    if (values['refresh-plan']) {
      if (values.apply || values['withdraw-only'] || values['capture-previews'])
        throw new Error('--refresh-plan only lists due repositories');
      const excluded = new Set(optOuts.map(repoKey));
      const due = repos.filter((repo) => {
        if (excluded.has(repoKey(repo))) return false;
        const report = validateArbiterReportV2(
          read(join(batchDir, repoSlug(repo), 'report.json')),
        );
        if (!report.ok) throw new Error(`invalid refresh baseline for ${repo}`);
        return refreshDue(report.value.scan.as_of, asOf, manifest.horizon_days);
      });
      io.writeStdout(`${JSON.stringify(due, null, 2)}\n`);
      return { exitCode: 0 };
    }
    const cookie = io.env.HOKUSAI_REPORT_SESSION_COOKIE;
    const csrf = io.env.HOKUSAI_REPORT_CSRF_TOKEN;
    if (
      values['capture-previews'] &&
      (values.apply || values['withdraw-only'] || !values.site || !cookie)
    )
      throw new Error(
        '--capture-previews is a dry run and needs --site and an authenticated session',
      );
    if (
      values.apply &&
      (!values.site ||
        !cookie ||
        !csrf ||
        (!values.approvals && !values['withdraw-only']))
    )
      throw new Error(
        '--apply needs --site, an authenticated session and CSRF token, and --approvals unless withdrawing only',
      );
    const approvals = values.approvals
      ? parseApprovals(read(values.approvals))
      : [];
    const outcomes = await publishExamples(
      {
        batchDir,
        exclusion,
        repos,
        optOuts,
        approvals,
        asOf,
        horizonDays: manifest.horizon_days,
        apply: values.apply === true,
        capturePreviews: values['capture-previews'] === true,
      },
      {
        ...hostedPublicationSite(
          values.site ?? 'https://hokus.ai',
          cookie ?? '',
          csrf ?? '',
        ),
        repoIsPublic: (repo) => githubRepoVisibility(repo, io.env) === 'public',
      },
    );
    io.writeStdout(`${JSON.stringify(outcomes, null, 2)}\n`);
    return {
      exitCode: outcomes.some((outcome) => outcome.status === 'failed') ? 1 : 0,
    };
  } catch (error) {
    io.writeStderr(`error: ${(error as Error).message}\n`);
    return { exitCode: 2 };
  }
}
