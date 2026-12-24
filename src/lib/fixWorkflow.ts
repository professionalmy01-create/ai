import type {
  FixProposal,
  FixRiskLevel,
  WebsiteAudit,
  WebsiteFinding,
} from '@shared/types';
import {
  buildVerificationRules,
  checkPageFreshness,
  generateProposalForFinding,
  proposalApprovalBlockers,
  type WebsiteAuditResult,
} from '@shared/fixes';
import { RepoError, type Repo } from './repo';

const EXECUTED_STATUSES = [
  'applied',
  'preview_deployed',
  'publish_approved',
  'published',
  'verified',
  'failed',
];

export interface AuditOptions {
  businessId: string;
  websiteUrl: string;
  integrationId?: string | null;
  timeoutMs?: number;
}

export interface AuditRunResult {
  audit: WebsiteAudit | null;
  findings: WebsiteFinding[];
  created: number;
  skipped: number;
  result: WebsiteAuditResult | null;
  error?: string;
}

/**
 * Run an audit, record the audit and its findings, and keep history.
 * Findings from an older page snapshot stay as history. A finding is only
 * reused when the page fingerprint is the same, so a changed page never
 * inherits an old proposal.
 */
export async function runWebsiteAudit(repo: Repo, options: AuditOptions): Promise<AuditRunResult> {
  const websiteUrl = options.websiteUrl.trim();
  if (!/^https?:\/\/[^\s]+$/i.test(websiteUrl)) {
    throw new RepoError('Enter the full website address, starting with http:// or https://.');
  }
  let result: WebsiteAuditResult | null = null;
  let error: string | null = null;
  try {
    result = await repo.auditWebsite(websiteUrl, options.timeoutMs ?? 15_000);
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
  }
  if (!result) {
    const audit = await repo.insert('website_audits', {
      business_id: options.businessId,
      integration_id: options.integrationId ?? null,
      website_url: websiteUrl,
      page_url: websiteUrl,
      http_status: 0,
      status: 'failed',
      page_title: '',
      page_hash: '',
      summary: { error },
    });
    await repo.log('website.audit_failed', 'website', websiteUrl, { error });
    return { audit, findings: [], created: 0, skipped: 0, result: null, error: error ?? 'The audit failed.' };
  }

  const pageUrl = result.finalUrl || websiteUrl;
  const pageHash = result.page_hash ?? '';
  const auditFailed = !result.ok || Boolean(result.error);
  const audit = await repo.insert('website_audits', {
    business_id: options.businessId,
    integration_id: options.integrationId ?? null,
    website_url: websiteUrl,
    page_url: pageUrl,
    http_status: result.status,
    status: auditFailed ? 'failed' : 'completed',
    page_title: result.title ?? '',
    page_hash: pageHash,
    summary: {
      bytes: result.bytes,
      text_length: result.textLength,
      findings: result.findings.length,
      ok: result.ok,
      error: result.error ?? null,
    },
  });

  const existing = await repo.list('website_findings', { business_id: options.businessId });
  const created: WebsiteFinding[] = [];
  let skipped = 0;
  for (const seed of result.findings) {
    const duplicate = existing.find(
      (finding) =>
        finding.finding_code === seed.finding_code &&
        finding.page_url === pageUrl &&
        finding.page_hash === pageHash &&
        finding.status !== 'verified' &&
        finding.status !== 'rejected',
    );
    if (duplicate) {
      skipped += 1;
      continue;
    }
    const finding = await repo.insert('website_findings', {
      business_id: options.businessId,
      audit_id: audit.id,
      integration_id: options.integrationId ?? null,
      finding_code: seed.finding_code,
      website_url: websiteUrl,
      page_url: pageUrl,
      title: seed.title,
      description: seed.description,
      severity: seed.severity,
      source: 'audit',
      page_hash: pageHash,
      original_content: seed.original_content,
      recommended_correction: seed.recommended_correction,
      evidence: seed.evidence,
      context: seed.context,
    });
    created.push(finding);
  }
  await repo.log('website.audit_recorded', 'website_audit', audit.id, {
    page_url: pageUrl,
    status: audit.status,
    findings_found: result.findings.length,
    findings_created: created.length,
    findings_skipped: skipped,
    page_hash: pageHash,
  });
  return {
    audit,
    findings: created,
    created: created.length,
    skipped,
    result,
    ...(result.error ? { error: result.error } : {}),
  };
}

/**
 * Return the proposal for a finding, or generate one. The live page is read
 * again first: an outdated finding must not become a proposal.
 */
export async function ensureFixProposal(
  repo: Repo,
  finding: WebsiteFinding,
  options: { recheck?: boolean } = {},
): Promise<FixProposal> {
  const existing = (await repo.list('fix_proposals', { finding_id: finding.id }))[0];
  if (existing) return existing;
  if (finding.status === 'verified') {
    throw new RepoError('This finding is already verified. Run a new audit to check it again.');
  }
  if (options.recheck !== false) {
    const live = await repo.readFixPage(finding.page_url);
    const fresh = checkPageFreshness(finding, live);
    if (!fresh.fresh) {
      throw new RepoError(fresh.reason ?? 'The live page changed since the audit. Run a new audit.');
    }
  }
  const draft = generateProposalForFinding(finding);
  const proposal = await repo.insert('fix_proposals', {
    finding_id: finding.id,
    original_content: draft.original_content,
    proposed_content: draft.proposed_content,
    explanation: draft.explanation,
    reason: draft.reason,
    expected_impact: draft.expected_impact,
    risk_level: draft.risk_level,
    requires_user_input: draft.requires_user_input,
    missing_info: draft.missing_info,
    verification: draft.verification,
  });
  await repo.update('website_findings', finding.id, { status: 'preview_ready' });
  await repo.log('fix.proposal_generated', 'fix_proposal', proposal.id, {
    finding_id: finding.id,
    finding_code: finding.finding_code,
    risk_level: draft.risk_level,
    requires_user_input: draft.requires_user_input,
  });
  return proposal;
}

export interface EditProposalInput {
  /** Version the editor saw. A newer stored version rejects the edit. */
  expectedVersion: number;
  proposed_content: string;
  explanation?: string;
  reason?: string;
  expected_impact?: string;
  risk_level?: FixRiskLevel;
  requires_user_input?: boolean;
  note?: string;
}

/**
 * Edit a proposal. Version goes up, verification rules are rebuilt, the hash
 * changes, and the previous approval is cleared (stale approval protection).
 */
export async function editFixProposal(
  repo: Repo,
  finding: WebsiteFinding,
  proposal: FixProposal,
  input: EditProposalInput,
): Promise<FixProposal> {
  if (input.expectedVersion !== proposal.version) {
    throw new RepoError('The proposal changed since you opened it. Reload the proposal before editing.');
  }
  if (EXECUTED_STATUSES.includes(proposal.status)) {
    throw new RepoError('This proposal was already executed or verified and cannot be edited.');
  }
  const proposed = input.proposed_content;
  if (!proposed.trim() && finding.finding_code !== 'broken_statistics') {
    throw new RepoError('Enter the corrected content before saving.');
  }
  const actor = await repo.currentActor();
  const now = new Date().toISOString();
  const verification = buildVerificationRules(finding, proposed);
  const next = await repo.update('fix_proposals', proposal.id, {
    proposed_content: proposed,
    ...(input.explanation !== undefined ? { explanation: input.explanation } : {}),
    ...(input.reason !== undefined ? { reason: input.reason } : {}),
    ...(input.expected_impact !== undefined ? { expected_impact: input.expected_impact } : {}),
    ...(input.risk_level !== undefined ? { risk_level: input.risk_level } : {}),
    ...(input.requires_user_input !== undefined ? { requires_user_input: input.requires_user_input } : {}),
    verification,
    version: proposal.version + 1,
    edited_by: actor.email,
    edited_at: now,
    status: 'preview_ready',
  });
  await repo.insert('fix_approvals', {
    proposal_id: proposal.id,
    approval_status: 'edited',
    decision_note: (input.note ?? '').slice(0, 2000),
  });
  await repo.update('website_findings', finding.id, { status: 'preview_ready' });
  await repo.log('fix.proposal_edited', 'fix_proposal', proposal.id, {
    finding_id: finding.id,
    previous_version: proposal.version,
    version: next.version,
    previous_hash: proposal.content_hash,
    content_hash: next.content_hash,
    approval_cleared: true,
  });
  return (await repo.get('fix_proposals', proposal.id)) ?? next;
}

export type FixDecision = 'approved' | 'rejected' | 'saved';

/**
 * Approve, reject or save a proposal. Approval checks the approval blockers,
 * rechecks the live page, and records an immutable approval row bound to the
 * current proposal version and hash. The database sets the approver identity.
 */
export async function decideFixProposal(
  repo: Repo,
  finding: WebsiteFinding,
  proposal: FixProposal,
  decision: FixDecision,
  note = '',
): Promise<FixProposal> {
  if (EXECUTED_STATUSES.includes(proposal.status)) {
    throw new RepoError('This proposal was already executed or verified and cannot be decided again.');
  }
  if (decision === 'approved') {
    const blockers = proposalApprovalBlockers(finding, proposal);
    if (blockers.length > 0) throw new RepoError(blockers[0]);
    // Recheck the original page before an approval can be used for editing.
    const live = await repo.readFixPage(finding.page_url);
    const fresh = checkPageFreshness(finding, live);
    if (!fresh.fresh) {
      throw new RepoError(fresh.reason ?? 'The live page changed since the audit. Run a new audit.');
    }
  }
  await repo.insert('fix_approvals', {
    proposal_id: proposal.id,
    approval_status: decision,
    decision_note: note.trim().slice(0, 2000),
  });
  await repo.log(`fix.proposal_${decision}`, 'fix_proposal', proposal.id, {
    finding_id: finding.id,
    version: proposal.version,
    content_hash: proposal.content_hash,
    note: note.trim().slice(0, 500),
  });
  const updated = await repo.get('fix_proposals', proposal.id);
  if (!updated) throw new RepoError('Proposal not found after the decision.');
  return updated;
}
