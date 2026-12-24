import type { Integration } from '@shared/types';
import type { SiteScanResult } from '@shared/siteScan';
import type { Repo } from './repo';

export interface ScanSaveSummary {
  /** New problems written from this scan. */
  added: number;
  /** Problems that had been marked fixed and are still on the live page. */
  reopened: number;
  /** Problems already open, so the row was left alone. */
  existing: number;
  /** Problems the owner chose to ignore, so the row was left alone. */
  ignored: number;
}

/**
 * Write the problems a scan found. The scan key keeps a re-scan from creating
 * duplicate rows. A problem that was marked fixed but is still on the page is
 * reopened, with an audit record that says why.
 */
export async function recordScanFindings(
  repo: Repo,
  args: {
    integration: Integration;
    businessId: string;
    result: SiteScanResult;
    actorEmail: string;
  },
): Promise<ScanSaveSummary> {
  const summary: ScanSaveSummary = { added: 0, reopened: 0, existing: 0, ignored: 0 };
  const existing = await repo.list('site_findings', { integration_id: args.integration.id });
  const now = new Date().toISOString();
  const url = args.result.finalUrl || args.result.url;

  for (const issue of args.result.issues) {
    const match = existing.find(
      (finding) => finding.scan_key === issue.key || (!finding.scan_key && finding.title === issue.title),
    );
    if (!match) {
      const created = await repo.insert('site_findings', {
        business_id: args.businessId,
        integration_id: args.integration.id,
        url,
        title: issue.title,
        detail: issue.detail,
        severity: issue.severity,
        status: 'open',
        source: 'scan',
        scan_key: issue.key,
        created_by: args.actorEmail,
        updated_at: now,
        fixed_at: null,
      });
      await repo.log('site_finding.added', 'site_finding', created.id, {
        title: issue.title,
        severity: issue.severity,
        url,
        source: 'scan',
      });
      summary.added += 1;
      continue;
    }
    if (match.status === 'fixed') {
      await repo.update('site_findings', match.id, {
        status: 'open',
        detail: issue.detail,
        updated_at: now,
        fixed_at: null,
      });
      await repo.log('site_finding.reopened', 'site_finding', match.id, {
        title: match.title,
        reason: 'still present in the live page',
        url,
      });
      summary.reopened += 1;
      continue;
    }
    if (match.status === 'ignored') {
      summary.ignored += 1;
      continue;
    }
    summary.existing += 1;
  }

  return summary;
}
