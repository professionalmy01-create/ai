import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { ModuleKey } from '@shared/types';
import { repo } from '@/lib/client';
import { formatDate, timeAgo, useAsync } from '@/lib/hooks';
import { INDUSTRY_LABEL, MODULE_LABEL, MODULE_SENSITIVITY } from '@/lib/templates';
import { canWrite } from '@/lib/repo';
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
  PageHeader,
  Select,
  Spinner,
  StatusBadge,
  cn,
} from '@/components/ui';
import { Icon } from '@/components/icons';

const ALL_MODULES = Object.keys(MODULE_LABEL) as ModuleKey[];

export function BusinessDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { session, toast } = useApp();
  const writable = canWrite(session?.role ?? null);
  const [modules, setModules] = useState<ModuleKey[]>([]);
  const [currency, setCurrency] = useState('EUR');
  const [timezone, setTimezone] = useState('Europe/Lisbon');
  const [saving, setSaving] = useState(false);

  const query = useAsync(async () => {
    const business = await repo.get('businesses', id);
    if (!business) return null;
    const [configs, integrations, workflows, incidents, executions, verifications] = await Promise.all([
      repo.list('business_configurations', { business_id: id }),
      repo.list('integrations', { business_id: id }),
      repo.list('workflows', { business_id: id }),
      repo.list('incidents', { business_id: id }),
      repo.list('workflow_executions', { business_id: id }),
      repo.list('verifications', { business_id: id }),
    ]);
    return { business, config: configs[0] ?? null, integrations, workflows, incidents, executions, verifications };
  }, [id]);

  useEffect(() => {
    if (query.data?.config) {
      setModules(query.data.config.enabled_modules);
      setCurrency(String(query.data.config.settings.currency ?? 'EUR'));
      setTimezone(String(query.data.config.settings.timezone ?? 'Europe/Lisbon'));
    }
  }, [query.data?.config]);

  if (query.loading) return <Spinner label="Loading business…" />;
  if (query.error) return <ErrorNote message={query.error} onRetry={query.reload} />;
  if (!query.data) {
    return (
      <Card>
        <EmptyState icon="business" title="Business not found" description="It may belong to another workspace, or it was removed." action={<Button onClick={() => navigate('/businesses')}>Back to businesses</Button>} />
      </Card>
    );
  }

  const { business, config, integrations, workflows, incidents, executions, verifications } = query.data;

  const saveConfiguration = async () => {
    setSaving(true);
    try {
      const payload = {
        enabled_modules: modules,
        settings: { ...(config?.settings ?? {}), currency, timezone },
        updated_at: new Date().toISOString(),
      };
      if (config) await repo.update('business_configurations', config.id, payload);
      else await repo.insert('business_configurations', { business_id: business.id, ...payload });
      await repo.log('business.configuration_updated', 'business', business.id, { modules });
      toast('Configuration saved.', 'success');
      query.reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setSaving(false);
    }
  };

  const setStatus = async (status: string) => {
    try {
      await repo.update('businesses', business.id, { status, updated_at: new Date().toISOString() });
      await repo.log('business.status_changed', 'business', business.id, { status });
      toast(`Business set to ${status}.`, 'success');
      query.reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const openIncidents = incidents.filter((i) => i.status !== 'resolved');

  return (
    <div>
      <div className="mb-4">
        <Link to="/businesses" className="muted text-xs hover:underline">← All businesses</Link>
      </div>
      <PageHeader
        title={business.name}
        description={business.description || 'No description yet.'}
        actions={
          <>
            <StatusBadge value={business.status} />
            {writable && (
              <>
                <Button icon="plug" onClick={() => navigate(`/integrations?business=${business.id}&new=1`)}>Add system</Button>
                <Button icon="workflow" onClick={() => navigate(`/workflows?business=${business.id}&new=1`)}>New workflow</Button>
                <Select value={business.status} onChange={(e) => void setStatus(e.target.value)} className="w-auto">
                  <option value="active">Active</option>
                  <option value="paused">Paused</option>
                  <option value="draft">Draft</option>
                  <option value="archived">Archived</option>
                </Select>
              </>
            )}
          </>
        }
      />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="p-4">
          <div className="muted text-[0.7rem] uppercase tracking-[0.05em]">Modules enabled</div>
          <div className="kpi-value mt-1">{modules.length}</div>
        </Card>
        <Card className="p-4">
          <div className="muted text-[0.7rem] uppercase tracking-[0.05em]">Systems</div>
          <div className="kpi-value mt-1">{integrations.length}</div>
          <div className="muted text-[0.68rem]">{integrations.filter((i) => i.status === 'connected').length} connected</div>
        </Card>
        <Card className="p-4">
          <div className="muted text-[0.7rem] uppercase tracking-[0.05em]">Workflows</div>
          <div className="kpi-value mt-1">{workflows.length}</div>
          <div className="muted text-[0.68rem]">{executions.length} runs</div>
        </Card>
        <Card className="p-4">
          <div className="muted text-[0.7rem] uppercase tracking-[0.05em]">Open incidents</div>
          <div className="kpi-value mt-1" style={{ color: openIncidents.length ? 'var(--danger)' : undefined }}>{openIncidents.length}</div>
          <div className="muted text-[0.68rem]">{verifications.length} verifications</div>
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-[1.35fr_1fr]">
        <Card>
          <CardHeader
            title="Operational configuration"
            description="Enable only the modules this business runs. Billing and customer data raise recovery risk."
            action={writable && <Button size="sm" variant="primary" loading={saving} onClick={() => void saveConfiguration()}>Save</Button>}
          />
          <div className="grid gap-2 px-5 pb-3 sm:grid-cols-2">
            {ALL_MODULES.map((module) => {
              const enabled = modules.includes(module);
              const sensitivity = MODULE_SENSITIVITY[module];
              return (
                <button
                  key={module}
                  disabled={!writable}
                  onClick={() => setModules((current) => (enabled ? current.filter((m) => m !== module) : [...current, module]))}
                  className={cn('flex items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition-colors')}
                  style={{
                    borderColor: enabled ? 'var(--accent)' : 'var(--border)',
                    background: enabled ? 'var(--accent-soft)' : 'transparent',
                    opacity: writable ? 1 : 0.7,
                  }}
                >
                  <span>
                    <span className="font-medium">{MODULE_LABEL[module]}</span>
                    <span className="muted block text-[0.65rem] capitalize">{sensitivity} sensitivity</span>
                  </span>
                  <span
                    className="flex h-4 w-4 items-center justify-center rounded"
                    style={{ background: enabled ? 'var(--accent)' : 'var(--panel)', border: '1px solid var(--border-strong)', color: '#fff' }}
                  >
                    {enabled && <Icon name="check" size={10} />}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="grid gap-3 border-t px-5 py-3 sm:grid-cols-2" style={{ borderColor: 'var(--border)' }}>
            <Field label="Currency">
              <Input value={currency} onChange={(e) => setCurrency(e.target.value)} disabled={!writable} />
            </Field>
            <Field label="Timezone">
              <Input value={timezone} onChange={(e) => setTimezone(e.target.value)} disabled={!writable} />
            </Field>
          </div>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader title="Business profile" />
            <div className="space-y-1.5 px-5 pb-4 text-xs">
              <div className="flex justify-between"><span className="muted">Industry</span><span>{INDUSTRY_LABEL[business.industry]}</span></div>
              <div className="flex justify-between"><span className="muted">Type</span><span>{business.business_type || '—'}</span></div>
              <div className="flex justify-between"><span className="muted">Template</span><span className="capitalize">{business.template_slug ?? 'custom'}</span></div>
              <div className="flex justify-between"><span className="muted">Created</span><span>{formatDate(business.created_at)}</span></div>
              <div className="flex justify-between"><span className="muted">Updated</span><span>{formatDate(business.updated_at)}</span></div>
            </div>
            <div className="border-t px-5 py-3" style={{ borderColor: 'var(--border)' }}>
              <div className="muted mb-1.5 text-[0.65rem] font-semibold uppercase tracking-[0.06em]">Objectives</div>
              {business.objectives.length === 0 ? (
                <p className="muted text-xs">No objectives recorded.</p>
              ) : (
                <ul className="space-y-1 text-xs">
                  {business.objectives.map((objective) => (
                    <li key={objective} className="flex gap-1.5">
                      <Icon name="arrow" size={10} className="mt-1 shrink-0 opacity-40" />
                      {objective}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Card>

          <Card>
            <CardHeader title="Reliability history" description="Latest incidents for this business" action={<Link to="/incidents" className="muted text-xs hover:underline">All</Link>} />
            <div className="px-5 pb-4">
              {incidents.length === 0 ? (
                <p className="muted text-xs">No incidents recorded.</p>
              ) : (
                <div className="space-y-2">
                  {incidents.slice(0, 4).map((incident) => (
                    <Link key={incident.id} to={`/incidents/${incident.id}`} className="flex items-center justify-between gap-2 text-xs hover:underline">
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{incident.title}</span>
                        <span className="muted text-[0.65rem]">{incident.category.replace(/_/g, ' ')} · {timeAgo(incident.created_at)}</span>
                      </span>
                      <StatusBadge value={incident.status} />
                    </Link>
                  ))}
                </div>
              )}
            </div>
          </Card>
        </div>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader
            title="Connected systems"
            action={<Button size="sm" icon="plus" onClick={() => navigate(`/integrations?business=${business.id}&new=1`)} disabled={!writable}>Add</Button>}
          />
          <div className="px-5 pb-4">
            {integrations.length === 0 ? (
              <p className="muted text-xs">No integration registered yet.</p>
            ) : (
              <div className="space-y-2">
                {integrations.map((integration) => (
                  <div key={integration.id} className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2" style={{ borderColor: 'var(--border)' }}>
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium">{integration.name}</div>
                      <div className="muted truncate text-[0.65rem]">{integration.base_url || 'No endpoint set'}</div>
                    </div>
                    <StatusBadge value={integration.status} />
                  </div>
                ))}
              </div>
            )}
            <Button size="sm" variant="ghost" icon="arrow" className="mt-3" onClick={() => navigate(`/integrations?business=${business.id}`)}>Manage integrations</Button>
          </div>
        </Card>

        <Card>
          <CardHeader
            title="Workflows"
            action={<Button size="sm" icon="plus" onClick={() => navigate(`/workflows?business=${business.id}&new=1`)} disabled={!writable}>Add</Button>}
          />
          <div className="px-5 pb-4">
            {workflows.length === 0 ? (
              <p className="muted text-xs">No workflow yet.</p>
            ) : (
              <div className="space-y-2">
                {workflows.map((workflow) => (
                  <Link key={workflow.id} to={`/workflows/${workflow.id}`} className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 hover:bg-[var(--panel-2)]" style={{ borderColor: 'var(--border)' }}>
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium">{workflow.name}</div>
                      <div className="muted truncate text-[0.65rem]">{workflow.trigger_type} · retry ×{workflow.retry_max_attempts}</div>
                    </div>
                    <StatusBadge value={workflow.status} />
                  </Link>
                ))}
              </div>
            )}
          </div>
        </Card>
      </div>

      {!config && (
        <div className="mt-4">
          <Alert tone="warning" title="No configuration row">
            This business has no configuration record yet. Save the configuration above to create it.
          </Alert>
        </div>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        <Badge tone="neutral">Created {formatDate(business.created_at)}</Badge>
        <Badge tone="neutral">ID {business.id.slice(0, 12)}…</Badge>
      </div>
    </div>
  );
}
