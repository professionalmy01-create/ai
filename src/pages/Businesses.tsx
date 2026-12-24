import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { Business, BusinessStatus } from '@shared/types';
import { repo } from '@/lib/client';
import { formatDate, useAsync } from '@/lib/hooks';
import { INDUSTRY_LABEL } from '@/lib/templates';
import { useApp } from '@/state/AppContext';
import {
  Alert,
  Button,
  Card,
  EmptyState,
  ErrorNote,
  Field,
  Input,
  Modal,
  PageHeader,
  Select,
  Spinner,
  StatusBadge,
  Textarea,
} from '@/components/ui';
import { Icon } from '@/components/icons';
import { canWrite } from '@/lib/repo';

interface EditForm {
  name: string;
  description: string;
  business_type: string;
  industry: Business['industry'];
  status: BusinessStatus;
  objectives: string;
}

const emptyForm = (business: Business): EditForm => ({
  name: business.name,
  description: business.description,
  business_type: business.business_type,
  industry: business.industry,
  status: business.status,
  objectives: business.objectives.join('\n'),
});

export function BusinessesPage() {
  const { session, toast } = useApp();
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<'all' | BusinessStatus>('all');
  const [editing, setEditing] = useState<Business | null>(null);
  const [form, setForm] = useState<EditForm | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const query = useAsync(async () => {
    const [businesses, configs, integrations, workflows, incidents] = await Promise.all([
      repo.list('businesses'),
      repo.list('business_configurations'),
      repo.list('integrations'),
      repo.list('workflows'),
      repo.list('incidents'),
    ]);
    return { businesses, configs, integrations, workflows, incidents };
  }, []);

  const openEdit = (business: Business) => {
    setEditing(business);
    setForm(emptyForm(business));
    setError(null);
  };

  const save = async () => {
    if (!editing || !form) return;
    if (!form.name.trim()) {
      setError('A business needs a name.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await repo.update('businesses', editing.id, {
        name: form.name.trim(),
        description: form.description.trim(),
        business_type: form.business_type.trim(),
        industry: form.industry,
        status: form.status,
        objectives: form.objectives.split('\n').map((line) => line.trim()).filter(Boolean),
        updated_at: new Date().toISOString(),
      });
      await repo.log('business.updated', 'business', editing.id, { name: form.name });
      toast('Business profile saved.', 'success');
      setEditing(null);
      query.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const setBusinessStatus = async (business: Business, next: BusinessStatus) => {
    try {
      await repo.update('businesses', business.id, {
        status: next,
        updated_at: new Date().toISOString(),
      });
      await repo.log(`business.${next === 'archived' ? 'archived' : 'status_changed'}`, 'business', business.id, { status: next });
      toast(next === 'archived' ? 'Business archived.' : `Business set to ${next}.`, 'success');
      query.reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  if (query.loading) return <Spinner label="Loading businesses…" />;

  const data = query.data;
  const term = search.trim().toLowerCase();
  const rows = (data?.businesses ?? []).filter((business) => {
    if (status !== 'all' && business.status !== status) return false;
    if (!term) return true;
    return (
      business.name.toLowerCase().includes(term) ||
      business.business_type.toLowerCase().includes(term) ||
      business.description.toLowerCase().includes(term)
    );
  });

  return (
    <div>
      <PageHeader
        title="My businesses"
        description="Each business has its own profile, modules, systems, workflows and reliability history."
        actions={
          canWrite(session?.role ?? null) && (
            <Button variant="primary" icon="plus" onClick={() => navigate('/businesses/new')}>
              Create business
            </Button>
          )
        }
      />

      {query.error && <div className="mb-3"><ErrorNote message={query.error} onRetry={query.reload} /></div>}

      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3" style={{ borderColor: 'var(--border)' }}>
          <div className="relative min-w-[200px] flex-1">
            <Icon name="search" size={14} className="pointer-events-none absolute left-2.5 top-2.5 opacity-50" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search businesses…"
              className="pl-8"
            />
          </div>
          <Select value={status} onChange={(e) => setStatus(e.target.value as typeof status)} className="w-auto">
            <option value="all">All statuses</option>
            <option value="active">Active</option>
            <option value="draft">Draft</option>
            <option value="paused">Paused</option>
            <option value="archived">Archived</option>
          </Select>
          <span className="muted text-xs">{rows.length} shown</span>
        </div>

        {rows.length === 0 ? (
          <EmptyState
            icon="business"
            title={data?.businesses.length ? 'No business matches this filter' : 'No businesses yet'}
            description={
              data?.businesses.length
                ? 'Change the search or the status filter.'
                : 'Create your first business from a template, or start with the custom template.'
            }
            action={
              <Button icon="plus" variant="primary" onClick={() => navigate('/businesses/new')}>
                Create business
              </Button>
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th>Business</th>
                  <th>Industry</th>
                  <th>Modules</th>
                  <th>Systems</th>
                  <th>Workflows</th>
                  <th>Incidents</th>
                  <th>Status</th>
                  <th>Updated</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((business) => {
                  const config = data?.configs.find((c) => c.business_id === business.id);
                  const integrations = data?.integrations.filter((i) => i.business_id === business.id) ?? [];
                  const workflows = data?.workflows.filter((w) => w.business_id === business.id) ?? [];
                  const incidents = (data?.incidents ?? []).filter(
                    (i) => i.business_id === business.id && i.status !== 'resolved',
                  );
                  return (
                    <tr key={business.id}>
                      <td>
                        <Link to={`/businesses/${business.id}`} className="font-medium hover:underline">
                          {business.name}
                        </Link>
                        <div className="muted mt-0.5 max-w-[240px] truncate text-[0.68rem]">
                          {business.business_type || 'No type set'}
                        </div>
                      </td>
                      <td className="muted">{INDUSTRY_LABEL[business.industry]}</td>
                      <td>{config?.enabled_modules.length ?? 0}</td>
                      <td>
                        <span className="flex items-center gap-1.5">
                          {integrations.length}
                          {integrations.some((i) => i.status === 'error') && (
                            <span className="badge badge-danger">error</span>
                          )}
                        </span>
                      </td>
                      <td>{workflows.length}</td>
                      <td>
                        {incidents.length === 0 ? (
                          <span className="muted">0</span>
                        ) : (
                          <Link to="/incidents" className="badge badge-danger">{incidents.length} open</Link>
                        )}
                      </td>
                      <td><StatusBadge value={business.status} /></td>
                      <td className="muted whitespace-nowrap">{formatDate(business.updated_at)}</td>
                      <td>
                        <div className="flex justify-end gap-1">
                          <Button size="sm" variant="ghost" icon="settings" onClick={() => openEdit(business)} disabled={!canWrite(session?.role ?? null)}>
                            Edit
                          </Button>
                          {business.status === 'archived' ? (
                            <Button size="sm" variant="ghost" icon="refresh" onClick={() => void setBusinessStatus(business, 'active')} disabled={!canWrite(session?.role ?? null)}>
                              Restore
                            </Button>
                          ) : (
                            <Button size="sm" variant="ghost" icon="close" onClick={() => void setBusinessStatus(business, 'archived')} disabled={!canWrite(session?.role ?? null)}>
                              Archive
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal
        open={Boolean(editing && form)}
        onClose={() => setEditing(null)}
        title="Edit business"
        description="The profile drives which modules and reliability policies apply."
        footer={
          <>
            <Button onClick={() => setEditing(null)}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={() => void save()}>Save changes</Button>
          </>
        }
      >
        {form && (
          <div className="space-y-3">
            {error && <Alert tone="danger">{error}</Alert>}
            <Field label="Business name">
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </Field>
            <Field label="Description">
              <Textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Industry">
                <Select value={form.industry} onChange={(e) => setForm({ ...form, industry: e.target.value as Business['industry'] })}>
                  {Object.entries(INDUSTRY_LABEL).map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Business type">
                <Input value={form.business_type} onChange={(e) => setForm({ ...form, business_type: e.target.value })} placeholder="Tour operator, SaaS, clinic…" />
              </Field>
            </div>
            <Field label="Operational objectives" hint="One objective per line.">
              <Textarea value={form.objectives} onChange={(e) => setForm({ ...form, objectives: e.target.value })} />
            </Field>
            <Field label="Status">
              <Select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as BusinessStatus })}>
                <option value="draft">Draft</option>
                <option value="active">Active</option>
                <option value="paused">Paused</option>
                <option value="archived">Archived</option>
              </Select>
            </Field>
          </div>
        )}
      </Modal>
    </div>
  );
}
