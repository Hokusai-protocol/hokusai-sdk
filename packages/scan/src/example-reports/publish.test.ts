import { createHash } from 'node:crypto';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ArbiterReportV2 } from '@hokusai/core';
import {
  hostedPublicationSite,
  publishExamples,
  refreshDue,
  type PublicationOptions,
  type PublicationSite,
} from './publish.js';
import { htmlToText, reviewExampleReport } from './review.js';
import { buildRetrospectiveResult } from '../retrospective/results.js';
import { DEFAULT_REPORT_POLICY } from '../report/suppression.js';
import { hashRepo } from '../repo-identity.js';
import { TrainingExclusion } from './select.js';

const repo = 'acme/widgets';
const page =
  '<main><p>Rework Risk 0.2.0 · Leave-repo-out. test-reader read the PRs.</p>' +
  '<p>Flag threshold Score ≥ 0.5</p><h4>PRs merged after the reader’s cutoff</h4>' +
  '<p>May 17, 2026 UTC. Reverted or explicitly repaired within 30 days.</p></main>';
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function reportFixture(): ArbiterReportV2 {
  const fixture = new URL(
    '../../../../fixtures/arbiter/report-v2/reader-split.v2.json',
    import.meta.url,
  );
  const report = JSON.parse(readFileSync(fixture, 'utf8')) as ArbiterReportV2;
  report.repo = { host: 'github', owner: 'acme', name: 'widgets' };
  report.data_origin = 'scan';
  report.retrospective.heads[0]!.head_version = '0.2.0';
  const reader = report.retrospective.heads[0]!.reader!;
  reader.model = 'test-reader';
  report.retrospective.results = report.retrospective.results.map(
    ({ target, horizon_days, calibration_ref, segment, period }) =>
      buildRetrospectiveResult(
        report.prs,
        { target, horizon_days, calibration_ref, segment, period },
        DEFAULT_REPORT_POLICY,
        reader.knowledge_cutoff,
      ),
  );
  return report;
}

/** The same report as scored by the fine-tuned model: no separate reader, so no cutoff period. */
function fineTunedFixture(): ArbiterReportV2 {
  const report = reportFixture();
  const head = report.retrospective.heads[0]!;
  head.head_version = '0.3.0';
  head.artifact_format = 'rework-risk-tinker-manifest';
  head.reader = null;
  report.retrospective.results = report.retrospective.results
    .filter((result) => result.period === 'all')
    .map(({ target, horizon_days, calibration_ref, segment, period }) =>
      buildRetrospectiveResult(
        report.prs,
        { target, horizon_days, calibration_ref, segment, period },
        DEFAULT_REPORT_POLICY,
        null,
      ),
    );
  if (report.retrospective.scored_not_reported)
    report.retrospective.scored_not_reported.periods =
      report.retrospective.scored_not_reported.periods.filter(
        (p) => p.period === 'all',
      );
  return report;
}
const fineTunedPage =
  '<main><p>Rework Risk 0.3.0 · Leave-repo-out.</p><p>Flag threshold Score ≥ 0.5</p></main>';

function harness(html = page) {
  const batchDir = mkdtempSync(join(tmpdir(), 'example-publication-'));
  dirs.push(batchDir);
  const dir = join(batchDir, 'acme__widgets');
  mkdirSync(dir);
  const report = reportFixture();
  const contents = JSON.stringify(report);
  writeFileSync(join(dir, 'report.json'), contents);
  writeFileSync(join(dir, 'rescan.json'), contents);
  writeFileSync(join(dir, 'report.html'), html);
  const hash = (text: string) =>
    createHash('sha256').update(text).digest('hex');
  const options: PublicationOptions = {
    batchDir,
    exclusion: new TrainingExclusion(),
    repos: [repo],
    optOuts: [],
    apply: true,
    approvals: [
      {
        repo,
        approved_by: 'Owner',
        report_sha256: hash(contents),
        page_sha256: hash(html),
      },
    ],
    asOf: Date.parse('2026-11-13T00:00:00Z'),
    horizonDays: 30,
  };
  const site = {
    repoIsPublic: vi.fn(() => true),
    stagedReport: vi
      .fn<PublicationSite['stagedReport']>()
      .mockResolvedValue({ report: structuredClone(report), page: html }),
    setVisibility: vi.fn<PublicationSite['setVisibility']>(),
  };
  return { options, site, report, dir };
}

describe('scored review and publication', () => {
  it('publishes the reviewed payload only after owner sign-off and a hosted round trip', async () => {
    const { options, site } = harness();
    expect(
      await publishExamples({ ...options, apply: false }, site),
    ).toMatchObject([{ status: 'ready', refresh_due: true }]);
    expect(site.setVisibility).not.toHaveBeenCalled();
    expect(await publishExamples(options, site)).toMatchObject([
      { status: 'published' },
    ]);
    expect(site.setVisibility).toHaveBeenCalledExactlyOnceWith(repo, 'PUBLIC');
  });

  it('captures the matching private preview without changing visibility', async () => {
    const { options, site, report, dir } = harness();
    const html = page + '<p>New preview text.</p>';
    site.stagedReport.mockResolvedValueOnce({ report, page: html });
    expect(
      await publishExamples(
        { ...options, apply: false, capturePreviews: true },
        site,
      ),
    ).toMatchObject([{ status: 'needs_sign_off' }]);
    expect(readFileSync(join(dir, 'report.html'), 'utf8')).toBe(html);
    expect(site.setVisibility).not.toHaveBeenCalled();
  });

  it('blocks publication even with a matching approval when a check fails', async () => {
    const { options, site } = harness(
      page + '<p>Outcome training improved ranking.</p>',
    );
    expect(await publishExamples(options, site)).toMatchObject([
      { status: 'failed', detail: 'copy_vocabulary' },
    ]);
    expect(site.stagedReport).not.toHaveBeenCalled();
    expect(site.setVisibility).not.toHaveBeenCalled();
  });

  it('rejects a missing sign-off, changed hosted page, changed hosted payload, and private repo', async () => {
    const { options, site, report } = harness();
    expect(
      await publishExamples({ ...options, approvals: [] }, site),
    ).toMatchObject([
      { status: 'failed', detail: expect.stringContaining('sign-off') },
    ]);
    site.stagedReport.mockResolvedValueOnce({
      report,
      page: page + '<p>Different text.</p>',
    });
    expect(await publishExamples(options, site)).toMatchObject([
      {
        status: 'failed',
        detail: expect.stringContaining('page text differs'),
      },
    ]);
    site.stagedReport.mockResolvedValueOnce({
      report: {
        ...report,
        scan: { ...report.scan, scanned_at: '2026-10-15T00:00:00Z' },
      },
      page,
    });
    expect(await publishExamples(options, site)).toMatchObject([
      { status: 'failed', detail: expect.stringContaining('payload differs') },
    ]);
    site.repoIsPublic.mockReturnValue(false);
    expect(await publishExamples(options, site)).toMatchObject([
      { status: 'failed', detail: expect.stringContaining('public GitHub') },
    ]);
    expect(site.setVisibility).not.toHaveBeenCalled();
  });

  it('honors opt-outs even with sign-off and when another report fails', async () => {
    const { options, site } = harness();
    options.repos.push('acme/other');
    options.optOuts.push('Acme/Widgets');
    expect(await publishExamples(options, site)).toMatchObject([
      { status: 'withdrawn' },
      { status: 'failed' },
    ]);
    expect(site.stagedReport).not.toHaveBeenCalled();
    expect(site.setVisibility).toHaveBeenCalledExactlyOnceWith(
      'Acme/Widgets',
      'PRIVATE',
    );
  });

  it('waits for a full new outcome horizon before refreshing', () => {
    const asOf = '2026-10-14T00:00:00Z';
    expect(refreshDue(asOf, Date.parse('2026-11-12T23:59:59Z'), 30)).toBe(
      false,
    );
    expect(refreshDue(asOf, Date.parse('2026-11-13T00:00:00Z'), 30)).toBe(true);
  });

  it('passes a fine-tuned report that names no frontier reader (HOK-3722)', () => {
    const report = fineTunedFixture();
    const result = reviewExampleReport({
      report,
      rescan: report,
      expectedRepo: repo,
      repoVisibility: 'public',
      exclusion: new TrainingExclusion(),
      pageText: htmlToText(fineTunedPage),
    });
    expect(result.checks.filter((check) => !check.passed)).toEqual([]);
    // It must still name the model version.
    expect(
      reviewExampleReport({
        report,
        rescan: report,
        expectedRepo: repo,
        repoVisibility: 'public',
        exclusion: new TrainingExclusion(),
        pageText: htmlToText(fineTunedPage.replace('0.3.0', '')),
      }).checks,
    ).toContainEqual(
      expect.objectContaining({ code: 'reader_shown', passed: false }),
    );
  });

  it('never passes a private report scored by 0.2.0, even with consent', () => {
    const report = reportFixture();
    const consentRecord = JSON.stringify({
      repo,
      who: 'owner',
      when: '2026-10-14T00:00:00Z',
      disclosure_version: 'v1',
    });
    expect(
      reviewExampleReport({
        report,
        rescan: report,
        expectedRepo: repo,
        repoVisibility: 'private',
        consentRecord,
        exclusion: new TrainingExclusion(),
        pageText: page + " Read with the owner's consent.",
      }).checks,
    ).toContainEqual(
      expect.objectContaining({ code: 'repository_consent', passed: false }),
    );
  });

  it('checks current consent for a private review and excludes held-out repositories', () => {
    const report = fineTunedFixture();
    const input = {
      report,
      rescan: report,
      expectedRepo: repo,
      repoVisibility: 'private' as const,
      exclusion: new TrainingExclusion(),
      pageText: htmlToText(fineTunedPage) + " Read with the owner's consent.",
    };
    expect(reviewExampleReport(input).checks).toContainEqual(
      expect.objectContaining({ code: 'repository_consent', passed: false }),
    );
    const consentRecord = JSON.stringify({
      repo,
      who: 'owner',
      when: '2026-10-14T00:00:00Z',
      disclosure_version: 'v1',
    });
    expect(reviewExampleReport({ ...input, consentRecord }).passed).toBe(true);
    input.exclusion.addHashedList({
      salt: 'salt',
      sha256: [hashRepo('salt', repo)],
    });
    expect(
      reviewExampleReport({ ...input, consentRecord }).checks,
    ).toContainEqual(
      expect.objectContaining({ code: 'not_training_repo', passed: false }),
    );
  });

  it('requires the cutoff disclosure and rejects an unrelated matching number as a threshold', () => {
    const report = reportFixture();
    const result = reviewExampleReport({
      report,
      rescan: report,
      expectedRepo: repo,
      repoVisibility: 'public',
      exclusion: new TrainingExclusion(),
      pageText: 'Rework Risk 0.2.0 leave-repo-out test-reader. Base rate 0.5.',
    });
    expect(
      result.checks.filter((check) => !check.passed).map((check) => check.code),
    ).toEqual(['threshold_shown', 'reader_cutoff_shown']);
  });

  it('uses the existing visibility endpoint with session and CSRF headers', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ visibility: 'PRIVATE' })),
      );
    const site = hostedPublicationSite(
      'https://reports.example',
      'session=private',
      'csrf',
      fetcher,
    );
    await site.setVisibility(repo, 'PRIVATE');
    expect(fetcher).toHaveBeenCalledWith(
      new URL(
        'https://reports.example/api/arbiter/reports/acme/widgets/visibility',
      ),
      expect.objectContaining({
        method: 'PATCH',
        body: '{"visibility":"PRIVATE"}',
        redirect: 'error',
        headers: expect.objectContaining({
          Cookie: 'session=private',
          'X-CSRF-Token': 'csrf',
        }),
      }),
    );
  });
});
