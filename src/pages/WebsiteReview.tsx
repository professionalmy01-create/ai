import { useState } from 'react';
import type { Integration, Severity, SiteFinding } from '@shared/types';
import type { SiteScanResult } from '@shared/siteScan';
import { repo } from '@/lib/client';
import { formatDate, useAsync } from '@/lib/hooks';
import { canWrite, type IntegrationTestResult } from '@/lib/repo';
import { recordScanFindings, type ScanSaveSummary } from '@/lib/siteReview';
import { useApp } from '@/state/AppContext';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  Field,
  IconButton,
  Input,
  Modal,
  PageHeader,
  Select,
  Spinner,
  Tabs,
  Textarea,
} from '@/components/ui';

const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'low'];

const severityTone = (severity: Severity) =>
  severity === 'critical' || severity === 'high' ? 'danger' : severity === 'medium' ? 'warning' : 'neutral';

const statusTone = (status: SiteFinding['status']) =>
  status === 'fixed' ? 'success' : status === 'ignored' ? 'neutral' : 'danger';

const statusLabel = (status: SiteFinding['status']) =>
  status === 'fixed' ? 'Fixed' : status === 'ignored' ? 'Ignored' : 'Open';

interface CheckForm {
  business_id: string;
  name: string;
  url: string;
  timeout_ms: number;
}

interface FindingForm {
  business_id: string;
  url: string;
  title: string;
  detail: string;
  severity: Severity;
}

const emptyFinding = (businessId: string, url: string): FindingForm => ({
  business_id: businessId,
  url,
  title: '',
  detail: '',
  severity: 'medium',
});

export function WebsiteReviewPage() {
  const { session, toast } = useApp();
  const writable = canWrite(session?.role ?? null);
  const [tab, setTab] = useState<'all' | 'open' | 'fixed' | 'ignored'>('all');
  const [businessFilter, setBusinessFilter] = useState('all');
  const [checkForm, setCheckForm] = useState<CheckForm>({
    business_id: '',
    name: '',
    url: '',
    timeout_ms: 15_000,
  });
  const [checkResult, setCheckResult] = useState<{ integration: Integration; result: IntegrationTestResult } | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [scanResult, setScanResult] = useState<{
    integration: Integration;
    result: SiteScanResult;
    summary: ScanSaveSummary;
  } | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [findingOpen, setFindingOpen] = useState(false);
  const [findingForm, setFindingForm] = useState<FindingForm>(emptyFinding('', ''));
  const [busy, setBusy] = useState(false);

  const query = useAsync(async () => {
    const [businesses, integrations, findings, logs] = await Promise.all([
      repo.list('businesses'),
      repo.list('integrations'),
      repo.list('site_findings'),
      repo.list('audit_logs'),
    ]);
    return { businesses, integrations, findings, logs };
  }, []);

  const data = query.data;
  const businessName = (id: string) => data?.businesses.find((b) => b.id === id)?.name ?? 'Unknown business';
  const sites = (data?.integrations ?? []).filter(
    (integration) => integration.auth_type === 'none' && /^https?:\/\//.test(integration.base_url),
  );
  const lastUrl = checkResult?.integration.base_url ?? sites[0]?.base_url ?? '';

  /** Read the live page from the server, then save the problems it found. */
  const scanSite = async (integration: Integration, announce = true) => {
    setScanning(true);
    setScanError(null);
    try {
      const result = await repo.scanWebsite(integration.base_url, integration.timeout_ms || 15_000);
      const summary = await recordScanFindings(repo, {
        integration,
        businessId: integration.business_id,
        result,
        actorEmail: session?.user.email ?? '',
      });
      setScanResult({ integration, result, summary });
      if (announce) {
        toast(
          result.error
            ? result.error
            : `AIRE read the page and found ${result.issues.length} problem${result.issues.length === 1 ? '' : 's'}.`,
          result.error ? 'error' : 'info',
        );
      }
      query.reload();
    } catch (error) {
      setScanError(error instanceof Error ? error.message : String(error));
    } finally {
      setScanning(false);
    }
  };

  const runCheck = async () => {
    const url = checkForm.url.trim();
    if (!/^https?:\/\/[^\s]+$/.test(url)) {
      setCheckError('Enter the full address, starting with http:// or https://.');
      return;
    }
    if (!checkForm.business_id && !data?.businesses[0]?.id) {
      setCheckError('Select a business.');
      return;
    }
    setChecking(true);
    setCheckError(null);
    setScanResult(null);
    setScanError(null);
    try {
      const businessId = checkForm.business_id || data?.businesses[0]?.id || '';
      const name = checkForm.name.trim() || new URL(url).hostname;
      const existing = sites.find((site) => site.base_url === url && site.business_id === businessId);
      let integration = existing;
      if (!integration) {
        integration = await repo.insert('integrations', {
          business_id: businessId,
          name,
          provider: 'website',
          kind: 'rest',
          base_url: url,
          auth_type: 'none',
          auth_config: {},
          mapping: [],
          expected_schema: [],
          timeout_ms: Number(checkForm.timeout_ms) || 15_000,
          status: 'untested',
          last_tested_at: null,
          last_error: null,
        });
        await repo.log('integration.registered', 'integration', integration.id, {
          provider: 'website',
          kind: 'rest',
        });
      }
      const result = await repo.testIntegration(integration.id);
      setCheckResult({ integration, result });
      toast(result.ok ? 'The site answered.' : 'The site did not answer.', result.ok ? 'success' : 'error');
      if (result.ok) {
        await scanSite(integration, false);
      } else {
        query.reload();
      }
    } catch (error) {
      setCheckError(error instanceof Error ? error.message : String(error));
    } finally {
      setChecking(false);
    }
  };

  const recheck = async (integration: Integration) => {
    setChecking(true);
    setCheckError(null);
    try {
      const result = await repo.testIntegration(integration.id);
      setCheckResult({ integration, result });
      toast(result.ok ? 'The site answered.' : 'The site did not answer.', result.ok ? 'success' : 'error');
      query.reload();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setChecking(false);
    }
  };

  const openFinding = () => {
    setFindingForm(emptyFinding(businessFilter !== 'all' ? businessFilter : data?.businesses[0]?.id ?? '', lastUrl));
    setFindingOpen(true);
  };

  const saveFinding = async () => {
    if (!findingForm.title.trim()) return toast('Write the problem in one line.', 'error');
    if (!findingForm.business_id) return toast('Select a business.', 'error');
    setBusy(true);
    try {
      const now = new Date().toISOString();
      const created = await repo.insert('site_findings', {
        business_id: findingForm.business_id,
        integration_id: sites.find((site) => site.base_url === findingForm.url)?.id ?? null,
        url: findingForm.url.trim(),
        title: findingForm.title.trim(),
        detail: findingForm.detail.trim(),
        severity: findingForm.severity,
        status: 'open',
        created_by: session?.user.email ?? '',
        updated_at: now,
        fixed_at: null,
      });
      await repo.log('site_finding.added', 'site_finding', created.id, {
        title: created.title,
        severity: created.severity,
        url: created.url,
      });
      toast('Problem recorded.', 'success');
      setFindingOpen(false);
      query.reload();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy(false);
    }
  };

  const setStatus = async (finding: SiteFinding, status: SiteFinding['status']) => {
    try {
      const now = new Date().toISOString();
      await repo.update('site_findings', finding.id, {
        status,
        updated_at: now,
        fixed_at: status === 'fixed' ? now : null,
      });
      await repo.log(`site_finding.${status}`, 'site_finding', finding.id, { title: finding.title });
      toast(status === 'fixed' ? 'Marked fixed.' : status === 'ignored' ? 'Marked ignored.' : 'Reopened.', 'success');
      query.reload();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  };

  const removeFinding = async (finding: SiteFinding) => {
    if (!window.confirm(`Delete “${finding.title}”? Its audit records stay.`)) return;
    try {
      await repo.remove('site_findings', finding.id);
      await repo.log('site_finding.deleted', 'site_finding', finding.id, { title: finding.title });
      toast('Problem deleted.', 'success');
      query.reload();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  };

  if (query.loading) return <Spinner label="Reading reviews…" />;
  if (!data) return null;
  if (data.businesses.length === 0) {
    return (
      <Card>
        <EmptyState
          icon="business"
          title="Create a business first"
          description="A review belongs to a business. Create one, then check its website."
        />
      </Card>
    );
  }

  const findings = data.findings.filter((finding) => {
    if (businessFilter !== 'all' && finding.business_id !== businessFilter) return false;
    if (tab !== 'all' && finding.status !== tab) return false;
    return true;
  });
  const openCount = data.findings.filter((f) => f.status === 'open').length;
  const fixedCount = data.findings.filter((f) => f.status === 'fixed').length;

  return (
    <div>
      <PageHeader
        title="Website review"
        description="AIRE reads the live page from the server, lists the problems its checks find, and keeps the status and the audit record."
        actions={
          <>
            <Button icon="refresh" onClick={query.reload}>Refresh</Button>
            <Button variant="primary" icon="plus" onClick={openFinding} disabled={!writable}>
              Add problem
            </Button>
          </>
        }
      />

      <div className="mb-4">
        <Alert tone="neutral" title="What this page can and cannot do">
          AIRE downloads the page on the server and reads the HTML. It looks for placeholder
          counters, phone numbers that are all zeros, dead links, missing share tags and repeated
          text. It does not run JavaScript, so text that appears only after scripts load is not
          read. It does not test email delivery. Add a problem yourself for anything only you can
          see. Every problem, fix and reopen is saved in the audit log.
        </Alert>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <Card>
          <CardHeader
            title="Check a website"
            description="Register the site with authentication “None”. AIRE asks it to answer, then reads the live page from the server."
          />
          <div className="space-y-3 px-5 pb-4">
            {checkError && <Alert tone="danger">{checkError}</Alert>}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Business">
                <Select
                  value={checkForm.business_id || data.businesses[0]?.id}
                  onChange={(e) => setCheckForm({ ...checkForm, business_id: e.target.value })}
                >
                  {data.businesses.map((business) => (
                    <option key={business.id} value={business.id}>{business.name}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Name (optional)">
                <Input
                  value={checkForm.name}
                  onChange={(e) => setCheckForm({ ...checkForm, name: e.target.value })}
                  placeholder="Main website"
                />
              </Field>
            </div>
            <Field label="Website address" hint="The full public address, starting with https://">
              <Input
                value={checkForm.url}
                onChange={(e) => setCheckForm({ ...checkForm, url: e.target.value })}
                placeholder="https://example.com/"
              />
            </Field>
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Timeout (ms)" className="w-32">
                <Input
                  type="number"
                  min={1000}
                  max={60000}
                  value={checkForm.timeout_ms}
                  onChange={(e) => setCheckForm({ ...checkForm, timeout_ms: Number(e.target.value) })}
                />
              </Field>
              <Button
                variant="primary"
                icon="bolt"
                loading={checking || scanning}
                disabled={!writable}
                onClick={() => void runCheck()}
              >
                Register, check and scan
              </Button>
            </div>

            {checkResult && (
              <div className="rounded-xl border p-3" style={{ borderColor: 'var(--border)' }}>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={checkResult.result.ok ? 'success' : 'danger'}>
                    {checkResult.result.ok ? 'Passed' : 'Failed'}
                  </Badge>
                  <span className="muted text-xs">
                    {checkResult.result.mode === 'browser_reachability'
                      ? `Live · ${checkResult.result.durationMs} ms`
                      : `HTTP ${checkResult.result.status} · ${checkResult.result.durationMs} ms`}
                  </span>
                  {checkResult.result.simulated && <Badge tone="warning">Simulated</Badge>}
                </div>
                <div className="mt-2 break-all text-xs font-medium">{checkResult.integration.base_url}</div>
                <p className="muted mt-1 text-[0.7rem] leading-relaxed">{checkResult.result.detail}</p>
              </div>
            )}

            {scanError && <Alert tone="danger">{scanError}</Alert>}

            {scanResult && (
              <div className="rounded-xl border p-3" style={{ borderColor: 'var(--border)' }}>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={scanResult.result.error ? 'danger' : 'success'}>
                    {scanResult.result.error ? 'Not read' : 'Page read'}
                  </Badge>
                  <span className="muted text-xs">
                    HTTP {scanResult.result.status || '—'} ·{' '}
                    {Math.max(1, Math.round(scanResult.result.bytes / 1024))} KB ·{' '}
                    {scanResult.result.textLength.toLocaleString('en-US')} characters of text
                  </span>
                </div>
                <div className="mt-2 break-all text-xs font-medium">{scanResult.result.finalUrl}</div>
                {scanResult.result.error ? (
                  <p className="muted mt-1 text-[0.7rem] leading-relaxed">{scanResult.result.error}</p>
                ) : (
                  <>
                    <p className="muted mt-1 text-[0.7rem] leading-relaxed">
                      {scanResult.result.issues.length === 0
                        ? 'No problem matched the checks on this page.'
                        : `${scanResult.result.issues.length} problem${scanResult.result.issues.length === 1 ? '' : 's'} found. ${scanResult.summary.added} added, ${scanResult.summary.reopened} reopened, ${scanResult.summary.existing} already open, ${scanResult.summary.ignored} ignored.`}
                    </p>
                    <ul className="mt-2 space-y-1.5">
                      {scanResult.result.issues.map((issue) => (
                        <li key={issue.key} className="flex items-start gap-2 text-[0.72rem]">
                          <Badge tone={severityTone(issue.severity)}>{issue.severity}</Badge>
                          <div className="min-w-0">
                            <div className="font-medium">{issue.title}</div>
                            <div className="muted leading-snug">{issue.detail}</div>
                          </div>
                        </li>
                      ))}
                    </ul>
                    <div className="mt-2 space-y-1">
                      {scanResult.result.checks.map((check) => (
                        <div key={check.name} className="muted flex items-start gap-2 text-[0.65rem]">
                          <span className="w-8 shrink-0 font-medium">{check.passed ? 'Pass' : 'Fail'}</span>
                          <span className="font-medium">{check.name}</span>
                          <span className="min-w-0 break-words">{check.detail}</span>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </Card>

        <Card>
          <CardHeader
            title="Sites you track"
            description="Every public site registered with authentication “None” in this workspace."
          />
          <div className="px-5 pb-4">
            {sites.length === 0 ? (
              <p className="muted py-6 text-center text-xs">No site registered yet. Use the form on the left.</p>
            ) : (
              <div className="space-y-2">
                {sites.map((site) => (
                  <div
                    key={site.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2"
                    style={{ borderColor: 'var(--border)' }}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium">{site.name}</div>
                      <div className="muted max-w-[240px] truncate text-[0.65rem]">{site.base_url}</div>
                      <div className="muted text-[0.62rem]">
                        {businessName(site.business_id)} · last test {site.last_tested_at ? formatDate(site.last_tested_at) : 'never'}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Badge tone={site.status === 'connected' ? 'success' : site.status === 'error' ? 'danger' : 'neutral'}>
                        {site.status}
                      </Badge>
                      <Button size="sm" variant="ghost" icon="bolt" loading={checking} disabled={!writable} onClick={() => void recheck(site)}>
                        Check again
                      </Button>
                      <Button size="sm" variant="ghost" icon="globe" loading={scanning} disabled={!writable} onClick={() => void scanSite(site)}>
                        Scan page
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Card>
      </div>

      <Card className="mt-3">
        <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3" style={{ borderColor: 'var(--border)' }}>
          <Tabs
            tabs={[
              { value: 'all', label: 'All', count: data.findings.length },
              { value: 'open', label: 'Open', count: openCount },
              { value: 'fixed', label: 'Fixed', count: fixedCount },
              { value: 'ignored', label: 'Ignored', count: data.findings.filter((f) => f.status === 'ignored').length },
            ]}
            value={tab}
            onChange={setTab}
          />
          <div className="ml-auto">
            <Select value={businessFilter} onChange={(e) => setBusinessFilter(e.target.value)} className="w-auto">
              <option value="all">All businesses</option>
              {data.businesses.map((business) => (
                <option key={business.id} value={business.id}>{business.name}</option>
              ))}
            </Select>
          </div>
        </div>

        {findings.length === 0 ? (
          <EmptyState
            icon="globe"
            title={data.findings.length ? 'No problem matches this filter' : 'No problems recorded'}
            description="Check a site and AIRE lists what its checks find. Add a problem yourself for anything only you can see."
            action={<Button variant="primary" icon="plus" onClick={openFinding} disabled={!writable}>Add problem</Button>}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th>Problem</th>
                  <th>Business</th>
                  <th>Severity</th>
                  <th>Status</th>
                  <th>Updated</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {findings.map((finding) => (
                  <tr key={finding.id}>
                    <td>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium">{finding.title}</span>
                        {finding.source === 'scan' && <Badge tone="neutral">Read by AIRE</Badge>}
                      </div>
                      {finding.detail && <div className="muted max-w-[420px] text-[0.68rem] leading-snug">{finding.detail}</div>}
                      {finding.url && <div className="muted max-w-[280px] truncate text-[0.62rem]">{finding.url}</div>}
                    </td>
                    <td className="muted">{businessName(finding.business_id)}</td>
                    <td><Badge tone={severityTone(finding.severity)}>{finding.severity}</Badge></td>
                    <td><Badge tone={statusTone(finding.status)}>{statusLabel(finding.status)}</Badge></td>
                    <td className="muted whitespace-nowrap">{formatDate(finding.updated_at ?? finding.created_at)}</td>
                    <td>
                      <div className="flex justify-end gap-1">
                        {finding.status === 'open' ? (
                          <Button size="sm" variant="ghost" icon="check" disabled={!writable} onClick={() => void setStatus(finding, 'fixed')}>
                            Fixed
                          </Button>
                        ) : (
                          <Button size="sm" variant="ghost" icon="refresh" disabled={!writable} onClick={() => void setStatus(finding, 'open')}>
                            Reopen
                          </Button>
                        )}
                        {finding.status !== 'ignored' && (
                          <Button size="sm" variant="ghost" icon="close" disabled={!writable} onClick={() => void setStatus(finding, 'ignored')}>
                            Ignore
                          </Button>
                        )}
                        <IconButton icon="trash" label="Delete problem" variant="danger" disabled={!writable} onClick={() => void removeFinding(finding)} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card className="mt-3">
        <div className="px-5 pt-4 pb-2">
          <h3 className="text-[0.9375rem] font-semibold">Review history</h3>
          <p className="muted mt-0.5 text-xs">Who added, fixed, ignored or deleted a problem.</p>
        </div>
        <div className="max-h-[260px] overflow-y-auto px-5 pb-4">
          {data.logs.filter((log) => log.resource_type === 'site_finding').length === 0 ? (
            <p className="muted text-xs">No review events yet.</p>
          ) : (
            <div className="space-y-2">
              {data.logs.filter((log) => log.resource_type === 'site_finding').slice(0, 20).map((log) => (
                <div
                  key={log.id}
                  className="flex items-start justify-between gap-3 border-b py-1.5 text-xs last:border-b-0"
                  style={{ borderColor: 'var(--border)' }}
                >
                  <div>
                    <span className="font-medium">{log.action.replace(/\./g, ' · ')}</span>
                    <span className="muted ml-2 text-[0.65rem]">{String(log.detail.title ?? '')}</span>
                    <span className="muted ml-2 text-[0.65rem]">{log.actor_email}</span>
                  </div>
                  <span className="muted whitespace-nowrap text-[0.65rem]">{formatDate(log.created_at)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </Card>

      <Modal
        open={findingOpen}
        onClose={() => setFindingOpen(false)}
        title="Add a problem"
        description="Write one problem per row. You can mark it fixed after you change the site."
        footer={
          <>
            <Button onClick={() => setFindingOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={() => void saveFinding()}>Save problem</Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Problem" hint="For example: the counter row shows 0+ in every box.">
            <Input value={findingForm.title} onChange={(e) => setFindingForm({ ...findingForm, title: e.target.value })} />
          </Field>
          <Field label="Detail (optional)" hint="Where it is on the page, and what to change.">
            <Textarea
              rows={3}
              value={findingForm.detail}
              onChange={(e) => setFindingForm({ ...findingForm, detail: e.target.value })}
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Business">
              <Select
                value={findingForm.business_id}
                onChange={(e) => setFindingForm({ ...findingForm, business_id: e.target.value })}
              >
                {data.businesses.map((business) => (
                  <option key={business.id} value={business.id}>{business.name}</option>
                ))}
              </Select>
            </Field>
            <Field label="Severity">
              <Select
                value={findingForm.severity}
                onChange={(e) => setFindingForm({ ...findingForm, severity: e.target.value as Severity })}
              >
                {SEVERITIES.map((severity) => (
                  <option key={severity} value={severity}>{severity}</option>
                ))}
              </Select>
            </Field>
            <Field label="Page">
              <Input value={findingForm.url} onChange={(e) => setFindingForm({ ...findingForm, url: e.target.value })} placeholder="https://example.com/" />
            </Field>
          </div>
        </div>
      </Modal>
    </div>
  );
}
