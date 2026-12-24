import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { ApiCallRequest, Integration, MappingRule, SchemaField } from '@shared/types';
import { repo, supabaseConfigured } from '@/lib/client';
import { formatDate, useAsync } from '@/lib/hooks';
import { canWrite } from '@/lib/repo';
import { useApp } from '@/state/AppContext';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNote,
  Field,
  IconButton,
  Input,
  Kv,
  Modal,
  PageHeader,
  Select,
  Spinner,
  StatusBadge,
  Tabs,
} from '@/components/ui';
import { Icon } from '@/components/icons';

interface FormState {
  business_id: string;
  name: string;
  provider: string;
  kind: Integration['kind'];
  base_url: string;
  auth_type: Integration['auth_type'];
  header_name: string;
  timeout_ms: number;
  schema: string;
  mapping: MappingRule[];
}

const emptyForm = (businessId: string): FormState => ({
  business_id: businessId,
  name: '',
  provider: 'custom',
  kind: 'rest',
  base_url: '',
  auth_type: 'bearer',
  header_name: 'Authorization',
  timeout_ms: 10_000,
  schema: 'status:string',
  mapping: [],
});

function parseSchema(raw: string): SchemaField[] {
  return raw
    .split(',')
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => {
      const [name, type] = chunk.split(':');
      const clean = (type ?? 'string').trim() as SchemaField['type'];
      const allowed: SchemaField['type'][] = ['string', 'number', 'boolean', 'object', 'array'];
      return { name: name.trim(), type: allowed.includes(clean) ? clean : 'string' };
    });
}

export function IntegrationsPage() {
  const { session, toast } = useApp();
  const [params] = useSearchParams();
  const writable = canWrite(session?.role ?? null);
  const [businessFilter, setBusinessFilter] = useState(params.get('business') ?? 'all');
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<'all' | 'connected' | 'error' | 'untested'>('all');
  const [formOpen, setFormOpen] = useState(params.get('new') === '1');
  const [editing, setEditing] = useState<Integration | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm(''));
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [secretFor, setSecretFor] = useState<Integration | null>(null);
  const [secret, setSecret] = useState('');
  const [testResult, setTestResult] = useState<{ integration: Integration; result: Awaited<ReturnType<typeof repo.testIntegration>> } | null>(null);
  const [testing, setTesting] = useState<string | null>(null);

  const query = useAsync(async () => {
    const [integrations, businesses, logs] = await Promise.all([
      repo.list('integrations'),
      repo.list('businesses'),
      repo.list('audit_logs'),
    ]);
    return { integrations, businesses, logs };
  }, []);

  useEffect(() => {
    if (query.data?.businesses.length && !form.business_id) {
      setForm((current) => ({ ...current, business_id: query.data?.businesses[0]?.id ?? '' }));
    }
  }, [query.data?.businesses, form.business_id]);

  const businessName = (id: string) => query.data?.businesses.find((b) => b.id === id)?.name ?? 'Unknown business';

  const openCreate = () => {
    setEditing(null);
    setForm(emptyForm(businessFilter !== 'all' ? businessFilter : query.data?.businesses[0]?.id ?? ''));
    setFormError(null);
    setFormOpen(true);
  };

  const openEdit = (integration: Integration) => {
    setEditing(integration);
    setForm({
      business_id: integration.business_id,
      name: integration.name,
      provider: integration.provider,
      kind: integration.kind,
      base_url: integration.base_url,
      auth_type: integration.auth_type,
      header_name: integration.auth_config.header_name ?? 'Authorization',
      timeout_ms: integration.timeout_ms,
      schema: integration.expected_schema.map((f) => `${f.name}:${f.type}`).join(', '),
      mapping: integration.mapping,
    });
    setFormError(null);
    setFormOpen(true);
  };

  const save = async () => {
    if (!form.name.trim()) return setFormError('Give the integration a name.');
    if (!form.business_id) return setFormError('Select a business.');
    if (form.kind !== 'webhook' && !/^https?:\/\//.test(form.base_url) && form.base_url.trim() !== '') {
      return setFormError('The endpoint must start with http:// or https://, or stay empty until it is ready.');
    }
    setBusy(true);
    setFormError(null);
    try {
      const payload = {
        business_id: form.business_id,
        name: form.name.trim(),
        provider: form.provider.trim() || 'custom',
        kind: form.kind,
        base_url: form.base_url.trim(),
        auth_type: form.auth_type,
        auth_config: form.auth_type === 'none' ? {} : { header_name: form.header_name || 'Authorization' },
        mapping: form.mapping.filter((rule) => rule.source.trim() && rule.target.trim()),
        expected_schema: parseSchema(form.schema),
        timeout_ms: Number(form.timeout_ms) || 10_000,
      };
      if (editing) {
        await repo.update('integrations', editing.id, payload);
        await repo.log('integration.updated', 'integration', editing.id, { name: payload.name });
        toast('Integration updated.', 'success');
      } else {
        const created = await repo.insert('integrations', {
          ...payload,
          status: 'untested',
          last_tested_at: null,
          last_error: null,
        });
        await repo.log('integration.registered', 'integration', created.id, {
          provider: payload.provider,
          kind: payload.kind,
        });
        toast('Integration registered. Add a credential and test the connection.', 'success');
      }
      setFormOpen(false);
      query.reload();
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const test = async (integration: Integration) => {
    setTesting(integration.id);
    try {
      const result = await repo.testIntegration(integration.id);
      setTestResult({ integration, result });
      query.reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setTesting(null);
    }
  };

  const saveSecret = async () => {
    if (!secretFor) return;
    setBusy(true);
    try {
      await repo.saveIntegrationSecret(secretFor.id, secret);
      toast('Credential stored encrypted. It never returns to the browser.', 'success');
      setSecretFor(null);
      setSecret('');
      query.reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const setStatus = async (integration: Integration, status: Integration['status']) => {
    try {
      await repo.update('integrations', integration.id, { status });
      await repo.log(status === 'disabled' ? 'integration.disconnected' : 'integration.reconnected', 'integration', integration.id, { status });
      toast(status === 'disabled' ? 'Integration disconnected.' : 'Integration enabled. Test it again.', 'success');
      query.reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const remove = async (integration: Integration) => {
    if (!window.confirm(`Delete ${integration.name}? Its history stays in the audit log.`)) return;
    try {
      await repo.remove('integrations', integration.id);
      await repo.log('integration.deleted', 'integration', integration.id, { name: integration.name });
      toast('Integration deleted.', 'success');
      query.reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const probe = async (integration: Integration) => {
    const request: ApiCallRequest = { integrationId: integration.id, method: 'GET', path: '/' };
    try {
      const result = await repo.callIntegration(request);
      setTestResult({
        integration,
        result: {
          ok: result.ok,
          status: result.status,
          durationMs: result.durationMs,
          simulated: result.simulated,
          detail: result.ok ? 'Read call succeeded.' : (result.error ?? `HTTP ${result.status}`),
          checks: [
            { name: 'Read call', passed: result.ok, detail: `${result.status} in ${result.durationMs} ms` },
            { name: 'Response body', passed: Boolean(result.body), detail: JSON.stringify(result.body).slice(0, 160) },
          ],
        },
      });
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  if (query.loading) return <Spinner label="Loading integrations…" />;
  const data = query.data;
  if (!data) return null;
  const term = search.toLowerCase();
  const rows = data.integrations.filter((integration) => {
    if (businessFilter !== 'all' && integration.business_id !== businessFilter) return false;
    if (tab !== 'all' && integration.status !== tab) return false;
    if (!term) return true;
    return (
      integration.name.toLowerCase().includes(term) ||
      integration.provider.toLowerCase().includes(term) ||
      integration.base_url.toLowerCase().includes(term)
    );
  });

  return (
    <div>
      <PageHeader
        title="Integrations"
        description="Register REST APIs, webhooks and custom endpoints. Credentials are encrypted and used only by server functions."
        actions={
          <>
            <Button icon="refresh" onClick={query.reload}>Refresh</Button>
            <Button variant="primary" icon="plus" onClick={openCreate} disabled={!writable || data.businesses.length === 0}>
              New integration
            </Button>
          </>
        }
      />

      {!supabaseConfigured && (
        <div className="mb-4">
          <Alert tone="warning" title="Local mode">
            Live provider calls need Supabase Edge Functions. In local mode, connection tests and
            workflow calls reach simulated systems only. One exception: a public website with
            authentication “None” gets a live reachability check from this browser.
          </Alert>
        </div>
      )}

      {query.error && <div className="mb-3"><ErrorNote message={query.error} onRetry={query.reload} /></div>}

      {data.businesses.length === 0 ? (
        <Card><EmptyState icon="business" title="Create a business first" description="Integrations belong to a business. Create one, then register the systems it uses." /></Card>
      ) : (
        <Card>
          <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3" style={{ borderColor: 'var(--border)' }}>
            <Tabs
              tabs={[
                { value: 'all', label: 'All', count: data.integrations.length },
                { value: 'connected', label: 'Connected', count: data.integrations.filter((i) => i.status === 'connected').length },
                { value: 'error', label: 'Error', count: data.integrations.filter((i) => i.status === 'error').length },
                { value: 'untested', label: 'Untested', count: data.integrations.filter((i) => i.status === 'untested').length },
              ]}
              value={tab}
              onChange={setTab}
            />
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <Select value={businessFilter} onChange={(e) => setBusinessFilter(e.target.value)} className="w-auto">
                <option value="all">All businesses</option>
                {data.businesses.map((business) => (
                  <option key={business.id} value={business.id}>{business.name}</option>
                ))}
              </Select>
              <div className="relative">
                <Icon name="search" size={14} className="pointer-events-none absolute left-2.5 top-2.5 opacity-50" />
                <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search…" className="w-44 pl-8" />
              </div>
            </div>
          </div>

          {rows.length === 0 ? (
            <EmptyState
              icon="plug"
              title={data.integrations.length ? 'No integration matches this filter' : 'No integrations yet'}
              description="Register the systems your business talks to. Start with a REST API, then add credentials and test the connection."
              action={<Button variant="primary" icon="plus" onClick={openCreate}>Register an integration</Button>}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="table">
                <thead>
                  <tr>
                    <th>Integration</th>
                    <th>Business</th>
                    <th>Kind</th>
                    <th>Auth</th>
                    <th>Status</th>
                    <th>Last test</th>
                    <th>Last error</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((integration) => (
                    <tr key={integration.id}>
                      <td>
                        <div className="font-medium">{integration.name}</div>
                        <div className="muted max-w-[260px] truncate text-[0.65rem]">{integration.base_url || 'No endpoint set'}</div>
                      </td>
                      <td className="muted">{businessName(integration.business_id)}</td>
                      <td><Badge tone="neutral">{integration.kind}</Badge></td>
                      <td className="muted">{integration.auth_type}</td>
                      <td><StatusBadge value={integration.status} /></td>
                      <td className="muted whitespace-nowrap">{integration.last_tested_at ? formatDate(integration.last_tested_at) : 'Never'}</td>
                      <td className="max-w-[220px]">
                        {integration.last_error ? (
                          <span className="badge badge-danger max-w-full truncate" title={integration.last_error}>{integration.last_error}</span>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td>
                        <div className="flex justify-end gap-1">
                          <Button size="sm" variant="ghost" icon="bolt" loading={testing === integration.id} disabled={!writable} onClick={() => void test(integration)}>Test</Button>
                          <Button size="sm" variant="ghost" icon="key" disabled={!writable} onClick={() => { setSecretFor(integration); setSecret(''); }}>Secret</Button>
                          <Button size="sm" variant="ghost" icon="settings" disabled={!writable} onClick={() => openEdit(integration)}>Edit</Button>
                          {integration.status === 'disabled' ? (
                            <Button size="sm" variant="ghost" icon="plug" disabled={!writable} onClick={() => void setStatus(integration, 'untested')}>Enable</Button>
                          ) : (
                            <Button size="sm" variant="ghost" icon="close" disabled={!writable} onClick={() => void setStatus(integration, 'disabled')}>Disable</Button>
                          )}
                          <IconButton icon="external" label="Probe endpoint" onClick={() => void probe(integration)} />
                          <IconButton icon="trash" label="Delete" variant="danger" onClick={() => void remove(integration)} disabled={!writable || session?.role === 'viewer'} />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {data.integrations.length > 0 && (
        <Card className="mt-4">
          <div className="px-5 pt-4 pb-2">
            <h3 className="text-[0.9375rem] font-semibold">Integration history</h3>
            <p className="muted mt-0.5 text-xs">Audit records for registrations, tests, credentials and disconnects.</p>
          </div>
          <div className="max-h-[280px] overflow-y-auto px-5 pb-4">
            {data.logs.filter((l) => l.resource_type === 'integration').length === 0 ? (
              <p className="muted text-xs">No integration events yet.</p>
            ) : (
              <div className="space-y-2">
                {data.logs.filter((l) => l.resource_type === 'integration').slice(0, 20).map((log) => (
                  <div key={log.id} className="flex items-start justify-between gap-3 border-b py-1.5 text-xs last:border-b-0" style={{ borderColor: 'var(--border)' }}>
                    <div>
                      <span className="font-medium">{log.action.replace(/\./g, ' · ')}</span>
                      <span className="muted ml-2 text-[0.65rem]">{log.actor_email}</span>
                    </div>
                    <span className="muted whitespace-nowrap text-[0.65rem]">{formatDate(log.created_at)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Card>
      )}

      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editing ? 'Edit integration' : 'Register integration'}
        description="Only non-secret settings are stored in this form. The credential is saved separately and encrypted."
        width="max-w-2xl"
        footer={
          <>
            <Button onClick={() => setFormOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={() => void save()}>{editing ? 'Save changes' : 'Register'}</Button>
          </>
        }
      >
        <div className="space-y-3">
          {formError && <Alert tone="danger">{formError}</Alert>}
          <div
            className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2"
            style={{ borderColor: 'var(--border)' }}
          >
            <span className="muted text-[0.7rem]">Public website without an API?</span>
            <Button
              size="sm"
              onClick={() =>
                setForm({
                  ...form,
                  provider: 'website',
                  kind: 'rest',
                  auth_type: 'none',
                  schema: '',
                  mapping: [],
                  timeout_ms: 15_000,
                })
              }
            >
              Website check preset
            </Button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Integration name">
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Booking engine" />
            </Field>
            <Field label="Business">
              <Select value={form.business_id} onChange={(e) => setForm({ ...form, business_id: e.target.value })}>
                {data?.businesses.map((business) => (
                  <option key={business.id} value={business.id}>{business.name}</option>
                ))}
              </Select>
            </Field>
            <Field label="Provider">
              <Input value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value })} placeholder="custom" />
            </Field>
            <Field label="Kind">
              <Select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as Integration['kind'] })}>
                <option value="rest">REST API</option>
                <option value="webhook">Webhook</option>
                <option value="custom">Custom endpoint</option>
              </Select>
            </Field>
          </div>
          <Field label="Base URL" hint="Leave empty while the endpoint is not ready. Server functions call this URL.">
            <Input value={form.base_url} onChange={(e) => setForm({ ...form, base_url: e.target.value })} placeholder="https://api.provider.com/v1" />
          </Field>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Authentication">
              <Select value={form.auth_type} onChange={(e) => setForm({ ...form, auth_type: e.target.value as Integration['auth_type'] })}>
                <option value="bearer">Bearer token</option>
                <option value="api_key">API key header</option>
                <option value="basic">Basic auth</option>
                <option value="none">None</option>
              </Select>
            </Field>
            <Field label="Header name" hint="Where the secret is sent.">
              <Input value={form.header_name} onChange={(e) => setForm({ ...form, header_name: e.target.value })} disabled={form.auth_type === 'none'} />
            </Field>
            <Field label="Timeout (ms)">
              <Input type="number" min={1000} max={60000} value={form.timeout_ms} onChange={(e) => setForm({ ...form, timeout_ms: Number(e.target.value) })} />
            </Field>
          </div>
          <Field label="Expected response schema" hint="Comma-separated fields, for example: status:string, reference:string, total:number. A response that breaks this schema is detected as a schema mismatch.">
            <Input value={form.schema} onChange={(e) => setForm({ ...form, schema: e.target.value })} />
          </Field>

          <div>
            <div className="flex items-center justify-between">
              <span className="label mb-0">Data mapping</span>
              <Button size="sm" icon="plus" onClick={() => setForm({ ...form, mapping: [...form.mapping, { source: '', target: '', transform: 'none' }] })}>Add rule</Button>
            </div>
            <p className="muted mt-1 text-[0.7rem]">Map AIRE fields to provider fields. Use dot paths such as <code>traveller.email</code>.</p>
            <div className="mt-2 space-y-2">
              {form.mapping.length === 0 && <p className="muted text-xs">No mapping. The payload is sent as-is.</p>}
              {form.mapping.map((rule, index) => (
                <div key={index} className="flex flex-wrap items-center gap-1.5">
                  <Input
                    className="flex-1"
                    placeholder="source.path"
                    value={rule.source}
                    onChange={(e) => {
                      const mapping = [...form.mapping];
                      mapping[index] = { ...rule, source: e.target.value };
                      setForm({ ...form, mapping });
                    }}
                  />
                  <Icon name="arrow" size={12} className="opacity-40" />
                  <Input
                    className="flex-1"
                    placeholder="target_field"
                    value={rule.target}
                    onChange={(e) => {
                      const mapping = [...form.mapping];
                      mapping[index] = { ...rule, target: e.target.value };
                      setForm({ ...form, mapping });
                    }}
                  />
                  <Select
                    className="w-28"
                    value={rule.transform ?? 'none'}
                    onChange={(e) => {
                      const mapping = [...form.mapping];
                      mapping[index] = { ...rule, transform: e.target.value as MappingRule['transform'] };
                      setForm({ ...form, mapping });
                    }}
                  >
                    <option value="none">none</option>
                    <option value="trim">trim</option>
                    <option value="number">number</option>
                    <option value="lower">lower</option>
                    <option value="upper">upper</option>
                    <option value="boolean">boolean</option>
                  </Select>
                  <IconButton
                    icon="close"
                    label="Remove rule"
                    onClick={() => setForm({ ...form, mapping: form.mapping.filter((_, i) => i !== index) })}
                  />
                </div>
              ))}
            </div>
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(secretFor)}
        onClose={() => setSecretFor(null)}
        title={`Credential for ${secretFor?.name ?? ''}`}
        description="The value is encrypted before it is stored. It is never shown again and never written to logs."
        footer={
          <>
            <Button onClick={() => setSecretFor(null)}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={() => void saveSecret()} disabled={!secret.trim()}>Store encrypted</Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Secret value" hint={secretFor?.auth_type === 'basic' ? 'Format: username:password' : 'Token, API key or password.'}>
            <Input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="••••••••" autoComplete="new-password" />
          </Field>
          <Alert tone="neutral" title="Scope">
            Stored for {secretFor?.provider} · header {secretFor?.auth_config.header_name ?? 'Authorization'}.
          </Alert>
        </div>
      </Modal>

      <Modal
        open={Boolean(testResult)}
        onClose={() => setTestResult(null)}
        title="Connection test"
        description={testResult?.integration.name}
        footer={<Button onClick={() => setTestResult(null)}>Close</Button>}
      >
        {testResult && (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <Badge tone={testResult.result.ok ? 'success' : 'danger'}>
                {testResult.result.ok ? 'Passed' : 'Failed'}
              </Badge>
              <span className="muted text-xs">
                {testResult.result.mode === 'browser_reachability'
                  ? `Live · ${testResult.result.durationMs} ms`
                  : `HTTP ${testResult.result.status} · ${testResult.result.durationMs} ms`}
              </span>
              {testResult.result.simulated && <Badge tone="warning">Simulated</Badge>}
            </div>
            <div className="space-y-1.5">
              {testResult.result.checks.map((check) => (
                <div key={check.name} className="flex items-start justify-between gap-3 rounded-lg border px-3 py-2 text-xs" style={{ borderColor: 'var(--border)' }}>
                  <div>
                    <div className="font-medium">{check.name}</div>
                    {check.detail && <div className="muted text-[0.68rem]">{check.detail}</div>}
                  </div>
                  <Badge tone={check.passed ? 'success' : 'danger'}>{check.passed ? 'pass' : 'fail'}</Badge>
                </div>
              ))}
            </div>
            <Kv label="Detail">{testResult.result.detail}</Kv>
            {!testResult.result.simulated && testResult.result.mode === 'browser_reachability' && (
              <Alert tone="neutral" title="Live reachability check">
                This result came from this browser asking {testResult.integration.base_url} to
                answer. Browsers cannot read status or content from another domain, so AIRE confirms
                that the site answered. Full HTTP and schema checks need Supabase Edge Functions.
              </Alert>
            )}
            {!testResult.result.simulated && testResult.result.mode !== 'browser_reachability' && (
              <Alert tone="neutral" title="Real call">
                This result came from the provider through a server function, not from a simulation.
              </Alert>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
