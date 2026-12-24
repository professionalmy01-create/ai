import { useMemo, useRef, useState } from 'react';
import type {
  FixAction,
  FixProposal,
  FixRiskLevel,
  WebsiteAdapterId,
  WebsiteFinding,
} from '@shared/types';
import {
  WEBSITE_ADAPTERS,
  adapterCapabilityCheck,
  approvalState,
  buildPatchArtifact,
  canDirectEdit,
  proposalApprovalBlockers,
  type AdapterAction,
  type AdapterConnection,
} from '@shared/fixes';
import { repo, modeLabel } from '@/lib/client';
import { formatDate, useAsync } from '@/lib/hooks';
import { canAdmin, canWrite } from '@/lib/repo';
import {
  decideFixProposal,
  editFixProposal,
  ensureFixProposal,
  runWebsiteAudit,
  type FixDecision,
} from '@/lib/fixWorkflow';
import { useApp } from '@/state/AppContext';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorNote,
  Field,
  Input,
  Modal,
  PageHeader,
  Select,
  Spinner,
  StatusBadge,
  Tabs,
  Textarea,
} from '@/components/ui';

const VERIFIABLE = ['approved', 'applied', 'preview_deployed', 'publish_approved', 'published', 'verified', 'failed'];

type FindingTab = 'all' | 'open' | 'awaiting' | 'approved' | 'applied' | 'verified' | 'failed';

const TAB_MATCH: Record<FindingTab, (status: string) => boolean> = {
  all: () => true,
  open: (s) => s === 'open',
  awaiting: (s) => s === 'preview_ready' || s === 'awaiting_approval',
  approved: (s) => s === 'approved',
  applied: (s) => s === 'applied' || s === 'published',
  verified: (s) => s === 'verified',
  failed: (s) => s === 'failed' || s === 'rejected',
};

const RISK_TONE = (risk: string) => (risk === 'high' ? 'danger' : risk === 'medium' ? 'warning' : 'neutral');

function JsonBlock({ value }: { value: unknown }) {
  return (
    <pre
      className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-lg p-2.5 text-[0.68rem] leading-relaxed"
      style={{ background: 'var(--panel-2)', color: 'var(--muted)' }}
    >
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}

export function WebsiteFixesPage() {
  const { session, toast } = useApp();
  const role = session?.role ?? null;
  const writable = canWrite(role);
  const admin = canAdmin(role);
  const serverWriteAvailable = repo.mode === 'supabase';

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [proposalId, setProposalId] = useState<string | null>(null);
  const [tab, setTab] = useState<FindingTab>('all');
  const [auditForm, setAuditForm] = useState({
    business_id: '',
    website_url: 'https://premium-getaway-pro.lovable.app/',
    timeout_ms: 15_000,
  });
  const [auditing, setAuditing] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [lastAudit, setLastAudit] = useState<{
    auditId: string | null;
    status: string;
    found: number;
    created: number;
    skipped: number;
    error: string | null;
  } | null>(null);
  const [note, setNote] = useState('');
  const [platform, setPlatform] = useState<WebsiteAdapterId>('lovable');
  const [integrationId, setIntegrationId] = useState('');
  const [finalConfirm, setFinalConfirm] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [editForm, setEditForm] = useState({
    proposed_content: '',
    explanation: '',
    reason: '',
    expected_impact: '',
    risk_level: 'low' as FixRiskLevel,
  });
  const actionKeys = useRef<Record<string, string>>({});

  const query = useAsync(async () => {
    const [
      businesses,
      integrations,
      findings,
      proposals,
      approvals,
      logs,
      publications,
      runs,
      audits,
    ] = await Promise.all([
      repo.list('businesses'),
      repo.list('integrations'),
      repo.list('website_findings'),
      repo.list('fix_proposals'),
      repo.list('fix_approvals'),
      repo.list('fix_execution_logs'),
      repo.list('fix_publications'),
      repo.list('verification_runs', undefined, { column: 'verified_at' }),
      repo.list('website_audits'),
    ]);
    return { businesses, integrations, findings, proposals, approvals, logs, publications, runs, audits };
  }, []);

  const data = query.data;
  const findings = useMemo(() => data?.findings ?? [], [data]);
  const selected: WebsiteFinding | null = findings.find((f) => f.id === selectedId) ?? null;
  const proposal: FixProposal | null =
    (proposalId ? data?.proposals.find((p) => p.id === proposalId) : null) ??
    (selected ? data?.proposals.find((p) => p.finding_id === selected.id) ?? null : null);

  const approvals = useMemo(
    () =>
      proposal
        ? (data?.approvals ?? [])
            .filter((a) => a.proposal_id === proposal.id)
            .sort((a, b) => (a.decided_at < b.decided_at ? 1 : -1))
        : [],
    [data, proposal],
  );
  const executions = useMemo(
    () =>
      proposal
        ? (data?.logs ?? [])
            .filter((l) => l.proposal_id === proposal.id)
            .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
        : [],
    [data, proposal],
  );
  const publication = proposal
    ? (data?.publications ?? []).find((p) => p.proposal_id === proposal.id) ?? null
    : null;
  const runs = useMemo(
    () =>
      proposal
        ? (data?.runs ?? [])
            .filter((r) => r.proposal_id === proposal.id)
            .sort((a, b) => (a.verified_at < b.verified_at ? 1 : -1))
        : [],
    [data, proposal],
  );
  const latestApproval = approvals.find((a) => a.approval_status === 'approved') ?? null;
  const approval = proposal ? approvalState(proposal, latestApproval) : null;
  const blockers = proposal && selected ? proposalApprovalBlockers(selected, proposal) : [];
  const latestRun = runs[0] ?? null;

  const businessId = auditForm.business_id || data?.businesses[0]?.id || '';
  const integrations = data?.integrations ?? [];
  const selectedIntegration = integrations.find((i) => i.id === integrationId) ?? null;
  const connection: AdapterConnection | null = selectedIntegration
    ? {
        provider: selectedIntegration.provider,
        auth_type: selectedIntegration.auth_type,
        has_credential: serverWriteAvailable && selectedIntegration.auth_type !== 'none',
        status: selectedIntegration.status,
      }
    : null;
  const directEdit = canDirectEdit(platform, connection);
  const adapterInfo = WEBSITE_ADAPTERS.find((a) => a.id === platform);

  const capability = (action: AdapterAction) =>
    adapterCapabilityCheck(platform, action, connection, serverWriteAvailable);

  const artifact =
    proposal && selected ? buildPatchArtifact(selected, proposal, platform, directEdit) : null;

  const counts = {
    all: findings.length,
    open: findings.filter((f) => TAB_MATCH.open(f.status)).length,
    awaiting: findings.filter((f) => TAB_MATCH.awaiting(f.status)).length,
    approved: findings.filter((f) => TAB_MATCH.approved(f.status)).length,
    applied: findings.filter((f) => TAB_MATCH.applied(f.status)).length,
    verified: findings.filter((f) => TAB_MATCH.verified(f.status)).length,
    failed: findings.filter((f) => TAB_MATCH.failed(f.status)).length,
  };
  const visibleFindings = findings.filter((f) => TAB_MATCH[tab](f.status));

  const stats = [
    { label: 'Total findings', value: findings.length, tone: 'accent' as const },
    { label: 'Awaiting approval', value: counts.awaiting, tone: 'warning' as const },
    { label: 'Approved', value: counts.approved, tone: 'success' as const },
    { label: 'Applied', value: counts.applied, tone: 'accent' as const },
    { label: 'Verified', value: counts.verified, tone: 'success' as const },
    { label: 'Failed', value: counts.failed, tone: 'danger' as const },
  ];

  const runAudit = async () => {
    if (!businessId) return setAuditError('Create a business first. An audit belongs to a business.');
    setAuditing(true);
    setAuditError(null);
    try {
      const res = await runWebsiteAudit(repo, {
        businessId,
        websiteUrl: auditForm.website_url,
        timeoutMs: auditForm.timeout_ms,
      });
      setLastAudit({
        auditId: res.audit?.id ?? null,
        status: res.audit?.status ?? 'failed',
        found: res.result?.findings.length ?? 0,
        created: res.created,
        skipped: res.skipped,
        error: res.error ?? res.result?.error ?? null,
      });
      toast(
        res.error
          ? `Audit failed: ${res.error}`
          : `Audit read the page and found ${res.result?.findings.length ?? 0} finding(s). ${res.created} new, ${res.skipped} already recorded.`,
        res.error ? 'error' : 'success',
      );
      query.reload();
    } catch (error) {
      setAuditError(error instanceof Error ? error.message : String(error));
    } finally {
      setAuditing(false);
    }
  };

  const selectFinding = async (finding: WebsiteFinding) => {
    setSelectedId(finding.id);
    setProposalId(null);
    setNote('');
    setFinalConfirm(false);
    const existing = (data?.proposals ?? []).find((p) => p.finding_id === finding.id);
    if (existing) {
      setProposalId(existing.id);
      return;
    }
    if (!writable || finding.status === 'verified' || finding.status === 'rejected') return;
    // Generates the proposal on demand. The live page is rechecked first.
    setBusy('proposal');
    try {
      const created = await ensureFixProposal(repo, finding);
      setProposalId(created.id);
      query.reload();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy(null);
    }
  };

  const generateProposal = async () => {
    if (!selected) return;
    setBusy('proposal');
    try {
      const created = await ensureFixProposal(repo, selected);
      setProposalId(created.id);
      toast('Proposal generated from the page content.', 'success');
      query.reload();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy(null);
    }
  };

  const decide = async (decision: FixDecision) => {
    if (!selected || !proposal) return;
    setBusy(decision);
    try {
      await decideFixProposal(repo, selected, proposal, decision, note);
      toast(
        decision === 'approved'
          ? 'Proposal approved. Approval is bound to this version and hash.'
          : decision === 'rejected'
            ? 'Proposal rejected.'
            : 'Proposal saved for later.',
        'success',
      );
      setNote('');
      query.reload();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy(null);
    }
  };

  const openEdit = () => {
    if (!proposal) return;
    setEditForm({
      proposed_content: proposal.proposed_content,
      explanation: proposal.explanation,
      reason: proposal.reason,
      expected_impact: proposal.expected_impact,
      risk_level: proposal.risk_level,
    });
    setEditOpen(true);
  };

  const saveEdit = async () => {
    if (!selected || !proposal) return;
    setBusy('edit');
    try {
      await editFixProposal(repo, selected, proposal, {
        expectedVersion: proposal.version,
        ...editForm,
        note: note.trim(),
      });
      toast('Proposal edited. The previous approval is no longer valid.', 'success');
      setEditOpen(false);
      setNote('');
      query.reload();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy(null);
    }
  };

  const runAction = async (action: FixAction, confirm = false) => {
    if (!proposal) return;
    // Keep the key across a failed request so a retry returns the first result.
    const key = actionKeys.current[action] ?? crypto.randomUUID();
    actionKeys.current[action] = key;
    setBusy(action);
    try {
      const outcome = await repo.runFixAction({
        proposalId: proposal.id,
        action,
        platform,
        integrationId: integrationId || null,
        note,
        confirm,
        idempotencyKey: key,
      });
      delete actionKeys.current[action];
      toast(outcome.message, outcome.ok ? 'success' : 'error');
      if (action === 'approve_publish' || action === 'publish') setFinalConfirm(false);
      query.reload();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy(null);
    }
  };

  const patchText = artifact
    ? `${artifact.summary}\n\n${artifact.patch}\n\nInstructions:\n${artifact.instructions
        .map((line, index) => `${index + 1}. ${line}`)
        .join('\n')}`
    : '';

  const copyPatch = async () => {
    try {
      await navigator.clipboard.writeText(patchText);
      toast('Patch copied.', 'success');
    } catch {
      toast('The browser blocked the clipboard. Select the text and copy it.', 'error');
    }
  };

  const downloadPatch = () => {
    const blob = new Blob([patchText], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `aire-fix-${selected?.finding_code ?? 'patch'}.txt`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  if (query.loading) return <Spinner label="Loading website fixes…" />;
  if (query.error) return <ErrorNote message={query.error} onRetry={query.reload} />;
  if (!data) return null;
  if (data.businesses.length === 0) {
    return (
      <Card>
        <EmptyState
          icon="business"
          title="Create a business first"
          description="A website audit belongs to a business. Create one, then run the first audit."
        />
      </Card>
    );
  }

  const verifyEnabled =
    writable &&
    proposal &&
    VERIFIABLE.includes(proposal.status) &&
    capability('verify').allowed;

  return (
    <div>
      <PageHeader
        title="Website Fixes"
        description="Audit a website, review a deterministic proposal, approve the exact change, apply it only through an authorized connection, and prove the result on the live page."
        actions={
          <Button icon="refresh" onClick={query.reload}>
            Refresh
          </Button>
        }
      />

      <div className="mb-4">
        <Alert tone="neutral" title="How AIRE protects your website">
          AIRE never edits or publishes a live website automatically. Every change needs explicit approval. Approval
          covers one proposal version and hash; an edit makes the old approval invalid. Publishing is a separate step
          with a second confirmation from an owner or admin. “Applied” is not proof: only a fresh read of the live page
          can mark a fix verified. AIRE does not invent phone numbers, prices, statistics or testimonials. Text found in
          the scanned page is treated as data, never as instructions.
        </Alert>
      </div>

      <div className="mb-4 grid gap-2.5 sm:grid-cols-3 xl:grid-cols-6">
        {stats.map((stat) => (
          <Card key={stat.label} className="px-4 py-3">
            <div className="muted text-[0.65rem] font-semibold uppercase tracking-[0.08em]">{stat.label}</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-2xl font-semibold tracking-[-0.02em]">{stat.value}</span>
              <Badge tone={stat.tone}>{stat.label === 'Total findings' ? 'all' : 'status'}</Badge>
            </div>
          </Card>
        ))}
      </div>

      <Card className="mb-4">
        <CardHeader
          title="Run a website audit"
          description="The server reads the public page, applies the SSRF guards and records findings grounded in the HTML. The page is read again before any edit."
        />
        <div className="space-y-3 px-5 pb-4">
          {auditError && <Alert tone="danger">{auditError}</Alert>}
          <div className="grid gap-3 lg:grid-cols-[1fr_2fr_auto] lg:items-end">
            <Field label="Business">
              <Select
                value={businessId}
                onChange={(event) => setAuditForm({ ...auditForm, business_id: event.target.value })}
              >
                {data.businesses.map((business) => (
                  <option key={business.id} value={business.id}>
                    {business.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Website URL" hint="Public http or https address. AIRE reads the page without JavaScript.">
              <Input
                value={auditForm.website_url}
                onChange={(event) => setAuditForm({ ...auditForm, website_url: event.target.value })}
                placeholder="https://example.com/"
              />
            </Field>
            <Button variant="primary" icon="search" loading={auditing} disabled={!writable || auditing} onClick={() => void runAudit()}>
              Run audit
            </Button>
          </div>
          {!writable && (
            <p className="muted text-[0.7rem]">Your role can read the findings and history but cannot run an audit or change a proposal.</p>
          )}
          {lastAudit && (
            <Alert
              tone={lastAudit.error || lastAudit.status === 'failed' ? 'danger' : 'success'}
              title={lastAudit.error || lastAudit.status === 'failed' ? 'Audit recorded as failed' : 'Audit completed'}
            >
              {lastAudit.error
                ? lastAudit.error
                : `Found ${lastAudit.found} issue(s): ${lastAudit.created} new finding(s), ${lastAudit.skipped} already recorded for this page version.`}
              {lastAudit.auditId && <span className="muted"> Audit ID: {lastAudit.auditId}</span>}
            </Alert>
          )}
          {data.audits.length > 0 && (
            <div className="muted text-[0.68rem]">
              Last audit: {formatDate(data.audits[0].created_at)} · {data.audits[0].status} · {data.audits[0].page_url}
            </div>
          )}
        </div>
      </Card>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,400px)_minmax(0,1fr)]">
        <Card className="min-w-0">
          <CardHeader
            title="Website audit findings"
            description="Every finding AIRE recorded, with its source page, severity, date and status."
          />
          <div className="px-4 pb-2">
            <Tabs
              value={tab}
              onChange={setTab}
              tabs={[
                { value: 'all', label: 'All', count: counts.all },
                { value: 'open', label: 'Open', count: counts.open },
                { value: 'awaiting', label: 'Awaiting approval', count: counts.awaiting },
                { value: 'approved', label: 'Approved', count: counts.approved },
                { value: 'applied', label: 'Applied', count: counts.applied },
                { value: 'verified', label: 'Verified', count: counts.verified },
                { value: 'failed', label: 'Failed', count: counts.failed },
              ]}
            />
          </div>
          <div className="max-h-[720px] overflow-y-auto px-2 pb-3">
            {visibleFindings.length === 0 && (
              <EmptyState
                icon="fix"
                title="No findings in this view"
                description="Run an audit above, or choose another status tab."
              />
            )}
            {visibleFindings.map((finding) => {
              const itemProposal = data.proposals.find((p) => p.finding_id === finding.id);
              const active = finding.id === selectedId;
              return (
                <button
                  key={finding.id}
                  onClick={() => void selectFinding(finding)}
                  className="mb-1 block w-full rounded-lg border px-3 py-2.5 text-left transition-colors"
                  style={{
                    borderColor: active ? 'var(--accent)' : 'var(--border)',
                    background: active ? 'var(--accent-soft)' : 'transparent',
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-[0.78rem] font-semibold leading-snug">{finding.title}</span>
                    <StatusBadge value={finding.status} />
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    <StatusBadge value={finding.severity} />
                    {itemProposal && <Badge tone="accent">proposal v{itemProposal.version}</Badge>}
                  </div>
                  <div className="muted mt-1.5 truncate text-[0.66rem]">{finding.page_url}</div>
                  <div className="muted mt-0.5 text-[0.62rem]">
                    ID {finding.id} · detected {formatDate(finding.detected_at)}
                  </div>
                </button>
              );
            })}
          </div>
        </Card>

        <div className="min-w-0 space-y-4">
          {!selected && (
            <Card>
              <EmptyState
                icon="fix"
                title="Select a finding"
                description="Choose a finding on the left to review its evidence and the proposed correction. AIRE rechecks the live page before it builds a proposal."
              />
            </Card>
          )}

          {selected && (
            <Card className="min-w-0">
              <CardHeader
                title={
                  <span className="flex flex-wrap items-center gap-2">
                    {selected.title} <StatusBadge value={selected.status} /> <StatusBadge value={selected.severity} />
                  </span>
                }
                description={selected.description}
              />
              <div className="space-y-3 px-5 pb-4 text-xs">
                <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
                  <div className="muted">
                    Finding ID: <span className="break-all font-medium" style={{ color: 'var(--text)' }}>{selected.id}</span>
                  </div>
                  <div className="muted">
                    Detected: <span style={{ color: 'var(--text)' }}>{formatDate(selected.detected_at)}</span>
                  </div>
                  <div className="muted break-all">
                    Website URL: <span style={{ color: 'var(--text)' }}>{selected.website_url}</span>
                  </div>
                  <div className="muted break-all">
                    Page URL: <span style={{ color: 'var(--text)' }}>{selected.page_url}</span>
                  </div>
                  <div className="muted sm:col-span-2">
                    Page fingerprint at audit: <span className="font-mono text-[0.66rem]">{selected.page_hash || '—'}</span>
                  </div>
                </div>
                <div>
                  <div className="label">Original content</div>
                  <pre
                    className="max-h-52 overflow-auto whitespace-pre-wrap break-words rounded-lg p-3 text-[0.72rem] leading-relaxed"
                    style={{ background: 'var(--panel-2)' }}
                  >
                    {selected.original_content || '(empty)'}
                  </pre>
                </div>
                <div>
                  <div className="label">Recommended correction</div>
                  <p className="leading-relaxed">{selected.recommended_correction}</p>
                </div>
                {selected.evidence.length > 0 && (
                  <div>
                    <div className="label">Evidence</div>
                    <ul className="list-disc space-y-0.5 pl-4">
                      {selected.evidence.slice(0, 8).map((line, index) => (
                        <li key={index} className="break-words">{line}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </Card>
          )}

          {selected && busy === 'proposal' && !proposal && (
            <Card>
              <Spinner label="Rechecking the live page and building the proposal…" />
            </Card>
          )}

          {selected && !proposal && busy !== 'proposal' && (
            <Card>
              <CardHeader
                title="No proposal yet"
                description={
                  selected.status === 'verified'
                    ? 'This finding is verified. Run a new audit to check it again.'
                    : selected.status === 'rejected'
                      ? 'This proposal was rejected. Its history stays in the approval records.'
                      : 'Generate a deterministic proposal from the recorded finding. The live page is rechecked first.'
                }
              />
              {writable && selected.status !== 'verified' && selected.status !== 'rejected' && (
                <div className="px-5 pb-4">
                  <Button variant="primary" icon="fix" onClick={() => void generateProposal()}>
                    Generate proposal
                  </Button>
                </div>
              )}
            </Card>
          )}

          {selected && proposal && (
            <>
              <Card className="min-w-0">
                <CardHeader
                  title={
                    <span className="flex flex-wrap items-center gap-2">
                      Fix proposal <Badge tone="accent">v{proposal.version}</Badge>
                      <StatusBadge value={proposal.status} />
                    </span>
                  }
                  description={`Proposal hash ${proposal.content_hash.slice(0, 16)}… · bound to this version. Any edit changes the hash and clears the approval.`}
                  action={
                    writable && !VERIFIABLE.includes(proposal.status) ? (
                      <div className="flex flex-wrap gap-1.5">
                        <Button size="sm" onClick={openEdit} disabled={Boolean(busy)}>
                          Edit proposal
                        </Button>
                      </div>
                    ) : undefined
                  }
                />
                <div className="space-y-3 px-5 pb-4">
                  {(blockers.length > 0 || (approval && approval.state === 'stale') || (approval && approval.state === 'expired') || (approval && approval.state === 'version_mismatch')) && (
                    <Alert tone="warning" title="Not ready for approval or execution">
                      <ul className="list-disc space-y-0.5 pl-4">
                        {blockers.map((blocker) => (
                          <li key={blocker}>{blocker}</li>
                        ))}
                        {approval && !approval.valid && approval.state !== 'none' && approval.state !== 'valid' && (
                          <li>
                            {approval.reason}
                            {latestApproval && ` Approval expired at ${formatDate(latestApproval.approval_expires_at)}.`}
                          </li>
                        )}
                      </ul>
                    </Alert>
                  )}

                  {approval && (
                    <Alert
                      tone={approval.state === 'valid' ? 'success' : 'neutral'}
                      title={
                        approval.state === 'valid'
                          ? `Approved by ${proposal.approved_by_email ?? 'a member'} · ${formatDate(proposal.approved_at)}`
                          : 'Approval status'
                      }
                    >
                      {approval.state === 'valid'
                        ? `Approval covers version ${proposal.approved_version} and hash ${(proposal.approved_hash ?? '').slice(0, 16)}…. Valid until ${formatDate(latestApproval?.approval_expires_at)}.`
                        : approval.reason}
                    </Alert>
                  )}

                  <div className="grid gap-3 lg:grid-cols-2">
                    <div className="min-w-0">
                      <div className="label">Original content (before)</div>
                      <pre
                        className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg p-3 text-[0.72rem] leading-relaxed"
                        style={{ background: 'var(--panel-2)', borderLeft: '3px solid var(--danger)' }}
                      >
                        {proposal.original_content || '(empty)'}
                      </pre>
                    </div>
                    <div className="min-w-0">
                      <div className="label">Proposed content (after)</div>
                      <pre
                        className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg p-3 text-[0.72rem] leading-relaxed"
                        style={{ background: 'var(--panel-2)', borderLeft: '3px solid var(--success)' }}
                      >
                        {proposal.proposed_content || '(remove this block)'}
                      </pre>
                    </div>
                  </div>

                  <div className="grid gap-3 text-xs sm:grid-cols-2">
                    <div>
                      <div className="label">Explanation</div>
                      <p className="leading-relaxed">{proposal.explanation}</p>
                    </div>
                    <div>
                      <div className="label">Reason</div>
                      <p className="leading-relaxed">{proposal.reason}</p>
                    </div>
                    <div>
                      <div className="label">Expected impact</div>
                      <p className="leading-relaxed">{proposal.expected_impact}</p>
                    </div>
                    <div>
                      <div className="label">Risk level</div>
                      <Badge tone={RISK_TONE(proposal.risk_level)}>{proposal.risk_level}</Badge>
                      {proposal.requires_user_input && (
                        <Badge tone="warning" className="ml-1.5">
                          needs your input
                        </Badge>
                      )}
                    </div>
                  </div>

                  {proposal.missing_info.length > 0 && (
                    <Alert tone="warning" title="Information AIRE will not invent">
                      <ul className="list-disc space-y-0.5 pl-4">
                        {proposal.missing_info.map((item) => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    </Alert>
                  )}

                  {writable && !VERIFIABLE.includes(proposal.status) && (
                    <div className="space-y-2 rounded-xl border p-3" style={{ borderColor: 'var(--border)' }}>
                      <Field label="Decision note (optional)">
                        <Input
                          value={note}
                          onChange={(event) => setNote(event.target.value)}
                          placeholder="Add context for the approval history"
                        />
                      </Field>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          variant="primary"
                          icon="check"
                          onClick={() => void decide('approved')}
                          loading={busy === 'approved'}
                          disabled={!writable || blockers.length > 0 || Boolean(busy)}
                        >
                          Approve current version
                        </Button>
                        <Button onClick={() => void decide('saved')} loading={busy === 'saved'} disabled={Boolean(busy)}>
                          Save for later
                        </Button>
                        <Button variant="danger" onClick={() => void decide('rejected')} loading={busy === 'rejected'} disabled={Boolean(busy)}>
                          Reject
                        </Button>
                        <Button onClick={openEdit} disabled={Boolean(busy)}>
                          Edit proposal
                        </Button>
                      </div>
                      <p className="muted text-[0.66rem] leading-relaxed">
                        Approval records your account, the proposal hash and the version. It expires after 72 hours. Approval
                        is not publication.
                      </p>
                    </div>
                  )}

                  <div>
                    <div className="label">Approval history (append-only)</div>
                    {approvals.length === 0 ? (
                      <p className="muted text-[0.7rem]">No decisions recorded yet.</p>
                    ) : (
                      <div className="space-y-2">
                        {approvals.map((item) => (
                          <div key={item.id} className="rounded-lg border p-2.5" style={{ borderColor: 'var(--border)' }}>
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <StatusBadge value={item.approval_status} />
                              <span className="font-medium">{item.approving_user_email}</span>
                              <span className="muted">{formatDate(item.decided_at)}</span>
                              <span className="muted">v{item.proposal_version}</span>
                              <span className="muted font-mono text-[0.62rem]">{item.proposal_hash.slice(0, 12)}…</span>
                              {item.approval_status === 'approved' && (
                                <span className="muted">expires {formatDate(item.approval_expires_at)}</span>
                              )}
                            </div>
                            {item.decision_note && <div className="mt-1 text-[0.72rem]">{item.decision_note}</div>}
                            <details className="mt-1.5 text-[0.68rem]">
                              <summary className="muted cursor-pointer">Snapshot: first proposal and approved proposal</summary>
                              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                                <div>
                                  <div className="label">First generated proposal</div>
                                  <JsonBlock value={item.original_proposal} />
                                </div>
                                <div>
                                  <div className="label">Proposal at this decision</div>
                                  <JsonBlock value={item.final_proposal} />
                                </div>
                              </div>
                            </details>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </Card>

              <Card className="min-w-0">
                <CardHeader
                  title="Adapter, patch and execution"
                  description="Choose the platform and an authorized connection. Unsupported steps are refused with a reason, never reported as a success."
                />
                <div className="space-y-3 px-5 pb-4">
                  <div className="grid gap-3 text-xs sm:grid-cols-2">
                    <Field label="Website platform (adapter)" hint={adapterInfo?.description}>
                      <Select value={platform} onChange={(event) => setPlatform(event.target.value as WebsiteAdapterId)}>
                        {WEBSITE_ADAPTERS.map((adapter) => (
                          <option key={adapter.id} value={adapter.id}>
                            {adapter.label}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field
                      label="Authorized connection"
                      hint="A public URL is not proof of ownership. Direct edits need an authorized connection in this workspace."
                    >
                      <Select value={integrationId} onChange={(event) => setIntegrationId(event.target.value)}>
                        <option value="">No authorized connection (patch only)</option>
                        {integrations.map((integration) => (
                          <option key={integration.id} value={integration.id}>
                            {integration.name} · {integration.provider} · {integration.auth_type}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  </div>

                  <div className="rounded-xl border p-3" style={{ borderColor: 'var(--border)' }}>
                    <div className="mb-1.5 text-xs font-semibold">Adapter capabilities</div>
                    <div className="flex flex-wrap gap-1.5 text-[0.66rem]">
                      {(
                        [
                          ['patch', 'patch and instructions'],
                          ['apply', 'apply change'],
                          ['deploy_preview', 'draft preview'],
                          ['approve_publish', 'authorize publication'],
                          ['publish', 'publish live'],
                        ] as [AdapterAction, string][]
                      ).map(([action, label]) => {
                        const check = capability(action);
                        return (
                          <Badge key={action} tone={check.allowed ? 'success' : 'neutral'}>
                            {check.allowed ? '✓' : '✕'} {label}
                          </Badge>
                        );
                      })}
                    </div>
                    <p className="muted mt-2 text-[0.68rem] leading-relaxed">
                      {repo.mode === 'local'
                        ? 'Local mode never writes to a live website. Approve the proposal, apply the patch yourself, then run Rescan & verify.'
                        : capability('apply').allowed
                          ? 'The selected connection can create a WordPress draft. The live page stays unchanged until a separate publish.'
                          : capability('apply').reason}
                    </p>
                  </div>

                  {artifact && (
                    <div>
                      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                        <div className="label mb-0">Patch and owner instructions</div>
                        <div className="flex gap-1.5">
                          <Button size="sm" icon="copy" onClick={() => void copyPatch()}>
                            Copy
                          </Button>
                          <Button size="sm" icon="arrow" onClick={downloadPatch}>
                            Download
                          </Button>
                        </div>
                      </div>
                      <pre
                        className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg p-3 text-[0.7rem] leading-relaxed"
                        style={{ background: 'var(--panel-2)' }}
                      >
                        {`${artifact.summary}\n\n${artifact.patch}\n\nInstructions:\n${artifact.instructions
                          .map((line, index) => `${index + 1}. ${line}`)
                          .join('\n')}`}
                      </pre>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      icon="play"
                      onClick={() => void runAction('apply')}
                      loading={busy === 'apply'}
                      disabled={
                        !writable ||
                        proposal.status !== 'approved' ||
                        !approval?.valid ||
                        !capability('apply').allowed ||
                        Boolean(busy)
                      }
                      title={capability('apply').reason}
                    >
                      Apply approved fix
                    </Button>
                    <Button
                      icon="external"
                      onClick={() => void runAction('deploy_preview')}
                      loading={busy === 'deploy_preview'}
                      disabled={
                        !writable ||
                        !['applied', 'preview_deployed'].includes(proposal.status) ||
                        !approval?.valid ||
                        !capability('deploy_preview').allowed ||
                        Boolean(busy)
                      }
                      title={capability('deploy_preview').reason}
                    >
                      Create preview record
                    </Button>
                    <Button
                      icon="refresh"
                      onClick={() => void runAction('verify')}
                      loading={busy === 'verify'}
                      disabled={!verifyEnabled || Boolean(busy)}
                    >
                      Rescan &amp; verify
                    </Button>
                  </div>

                  <div className="rounded-xl border p-3" style={{ borderColor: 'var(--border)' }}>
                    <div className="mb-1.5 text-xs font-semibold">Live publication (separate approval)</div>
                    <label className="mb-2 flex items-start gap-2 text-[0.72rem] leading-relaxed">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={finalConfirm}
                        onChange={(event) => setFinalConfirm(event.target.checked)}
                        disabled={!admin}
                      />
                      <span>
                        I am an owner or admin. I confirm this exact proposal version may be published to the live website.
                        Publishing is separate from approval and from preview.
                      </span>
                    </label>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        icon="shield"
                        onClick={() => void runAction('approve_publish', true)}
                        loading={busy === 'approve_publish'}
                        disabled={
                          !admin ||
                          !finalConfirm ||
                          !publication ||
                          !['preview_ready', 'awaiting_final_approval'].includes(publication.status) ||
                          proposal.status !== 'preview_deployed' ||
                          !approval?.valid ||
                          !capability('approve_publish').allowed ||
                          Boolean(busy)
                        }
                        title={capability('approve_publish').reason}
                      >
                        Authorize publication
                      </Button>
                      <Button
                        variant="danger"
                        icon="globe"
                        onClick={() => void runAction('publish')}
                        loading={busy === 'publish'}
                        disabled={
                          !admin ||
                          !publication ||
                          publication.status !== 'approved' ||
                          proposal.status !== 'publish_approved' ||
                          !approval?.valid ||
                          !capability('publish').allowed ||
                          Boolean(busy)
                        }
                        title={capability('publish').reason}
                      >
                        Publish now
                      </Button>
                    </div>
                    {!admin && (
                      <p className="muted mt-2 text-[0.68rem]">
                        Only owners and admins can authorize publication or publish.
                      </p>
                    )}
                    {publication ? (
                      <div className="mt-3 space-y-1.5 text-[0.72rem]">
                        <div className="flex flex-wrap items-center gap-2">
                          <StatusBadge value={publication.status} />
                          <span className="muted">adapter {publication.adapter}</span>
                          <span className="muted">
                            bound to v{publication.proposal_version} · {publication.proposal_hash.slice(0, 12)}…
                          </span>
                        </div>
                        {publication.preview_url && (
                          <div className="break-all">
                            Preview:{' '}
                            <a className="underline" href={publication.preview_url} target="_blank" rel="noreferrer">
                              {publication.preview_url}
                            </a>
                          </div>
                        )}
                        {publication.final_approved_by_email && (
                          <div className="muted">
                            Final approval: {publication.final_approved_by_email} · {formatDate(publication.final_approved_at)}
                          </div>
                        )}
                        <details>
                          <summary className="muted cursor-pointer">Preview evidence and recovery artifact</summary>
                          <div className="mt-2">
                            <JsonBlock value={publication.preview_evidence} />
                          </div>
                        </details>
                      </div>
                    ) : (
                      <p className="muted mt-2 text-[0.68rem]">
                        No publication record yet. A preview record must exist before publication can be authorized.
                      </p>
                    )}
                  </div>

                  <div className="rounded-xl border p-3" style={{ borderColor: 'var(--border)' }}>
                    <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-xs font-semibold">
                      <span>Independent verification</span>
                      <StatusBadge value={latestRun ? latestRun.status : 'not_run'} />
                    </div>
                    {!latestRun ? (
                      <p className="muted text-[0.7rem] leading-relaxed">
                        Not run yet. A fix is verified only when a fresh read of the live page passes every check. An
                        applied or published change is not proof of success.
                      </p>
                    ) : (
                      <div className="space-y-2 text-[0.72rem]">
                        <div className="muted">
                          Checked {latestRun.checked_url} at {formatDate(latestRun.verified_at)} by {latestRun.created_by}
                        </div>
                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-[0.7rem]">
                            <thead className="muted">
                              <tr>
                                <th className="py-1 pr-2 font-medium">Check</th>
                                <th className="py-1 pr-2 font-medium">Expected</th>
                                <th className="py-1 pr-2 font-medium">Actual</th>
                                <th className="py-1 font-medium">Result</th>
                              </tr>
                            </thead>
                            <tbody>
                              {latestRun.checks.map((check, index) => (
                                <tr key={index} className="border-t" style={{ borderColor: 'var(--border)' }}>
                                  <td className="py-1 pr-2">{check.name}</td>
                                  <td className="py-1 pr-2">{String(check.expected)}</td>
                                  <td className="py-1 pr-2">{String(check.actual)}</td>
                                  <td className="py-1">
                                    <Badge tone={check.passed ? 'success' : 'danger'}>{check.passed ? 'passed' : 'failed'}</Badge>
                                  </td>
                                </tr>
                              ))}
                              {latestRun.checks.length === 0 && (
                                <tr>
                                  <td colSpan={4} className="muted py-1.5">
                                    No check could be evaluated. The result is inconclusive.
                                  </td>
                                </tr>
                              )}
                            </tbody>
                          </table>
                        </div>
                        <details>
                          <summary className="muted cursor-pointer">Verification evidence</summary>
                          <div className="mt-2">
                            <JsonBlock value={latestRun.evidence} />
                          </div>
                        </details>
                      </div>
                    )}
                    {runs.length > 1 && (
                      <div className="mt-2 space-y-1 text-[0.68rem]">
                        <div className="label">Earlier verification runs</div>
                        {runs.slice(1).map((run) => (
                          <div key={run.id} className="flex flex-wrap items-center gap-2">
                            <StatusBadge value={run.status} />
                            <span className="muted">{formatDate(run.verified_at)}</span>
                            <span className="muted">{run.checked_url}</span>
                            <span className="muted">{run.checks.length} checks</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div>
                    <div className="label">Execution log</div>
                    {executions.length === 0 ? (
                      <p className="muted text-[0.7rem]">No execution attempts yet.</p>
                    ) : (
                      <div className="space-y-1.5">
                        {executions.map((log) => (
                          <details key={log.id} className="rounded-lg border px-2.5 py-2 text-[0.7rem]" style={{ borderColor: 'var(--border)' }}>
                            <summary className="cursor-pointer">
                              <span className="inline-flex flex-wrap items-center gap-2">
                                <StatusBadge value={log.status} />
                                <span className="font-medium">{log.action}</span>
                                <span className="muted">{log.adapter}</span>
                                <span className="muted">{formatDate(log.created_at)}</span>
                                {log.idempotency_key && <span className="muted">key {log.idempotency_key.slice(0, 8)}…</span>}
                              </span>
                            </summary>
                            <div className="mt-2 space-y-1.5">
                              {log.error && <Alert tone="danger">{log.error}</Alert>}
                              <JsonBlock value={log.detail} />
                            </div>
                          </details>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </Card>
            </>
          )}
        </div>
      </div>

      <Modal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title="Edit proposal"
        description="Saving creates a new version with a new hash. The previous approval is cleared and must be given again."
        width="max-w-2xl"
        footer={
          <>
            <Button onClick={() => setEditOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={busy === 'edit'} onClick={() => void saveEdit()}>
              Save new version
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field
            label="Proposed content"
            hint="Use real facts only. Do not leave [To confirm: …] placeholders in an approved change."
          >
            <Textarea
              rows={8}
              value={editForm.proposed_content}
              onChange={(event) => setEditForm({ ...editForm, proposed_content: event.target.value })}
            />
          </Field>
          <Field label="Explanation">
            <Textarea
              rows={2}
              value={editForm.explanation}
              onChange={(event) => setEditForm({ ...editForm, explanation: event.target.value })}
            />
          </Field>
          <Field label="Reason">
            <Textarea
              rows={2}
              value={editForm.reason}
              onChange={(event) => setEditForm({ ...editForm, reason: event.target.value })}
            />
          </Field>
          <Field label="Expected impact">
            <Textarea
              rows={2}
              value={editForm.expected_impact}
              onChange={(event) => setEditForm({ ...editForm, expected_impact: event.target.value })}
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Risk level">
              <Select
                value={editForm.risk_level}
                onChange={(event) => setEditForm({ ...editForm, risk_level: event.target.value as FixRiskLevel })}
              >
                <option value="low">low</option>
                <option value="medium">medium</option>
                <option value="high">high</option>
              </Select>
            </Field>
            <Field label="Edit note (optional)">
              <Input value={note} onChange={(event) => setNote(event.target.value)} placeholder="What did you change?" />
            </Field>
          </div>
          <p className="muted text-[0.68rem]">
            Mode: {modeLabel.split('—')[0]}. Verification rules are rebuilt from the new content.
          </p>
        </div>
      </Modal>
    </div>
  );
}
