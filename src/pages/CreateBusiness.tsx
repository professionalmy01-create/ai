import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { Business, BusinessStatus, ModuleKey } from '@shared/types';
import { repo } from '@/lib/client';
import { BUSINESS_TEMPLATES, INDUSTRY_LABEL, MODULE_LABEL, TEMPLATE_BY_SLUG } from '@/lib/templates';
import { useApp } from '@/state/AppContext';
import {
  Alert,
  Badge,
  Button,
  Card,
  Field,
  Input,
  PageHeader,
  Select,
  Textarea,
  cn,
} from '@/components/ui';
import { Icon } from '@/components/icons';

const ALL_MODULES = Object.keys(MODULE_LABEL) as ModuleKey[];

export function CreateBusinessPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { session, toast } = useApp();
  const preset = TEMPLATE_BY_SLUG[params.get('template') ?? ''] ?? BUSINESS_TEMPLATES[0];
  const [templateSlug, setTemplateSlug] = useState(preset.slug);
  const template = TEMPLATE_BY_SLUG[templateSlug] ?? BUSINESS_TEMPLATES[0];
  const [step, setStep] = useState(1);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [industry, setIndustry] = useState(template.industry);
  const [businessType, setBusinessType] = useState('');
  const [status, setStatus] = useState<BusinessStatus>('active');
  const [objectives, setObjectives] = useState(template.objectives.join('\n'));
  const [modules, setModules] = useState<ModuleKey[]>(template.modules);
  const [scaffold, setScaffold] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const suggestions = useMemo(
    () => ({ integrations: template.integrations, workflows: template.workflows }),
    [template],
  );

  const chooseTemplate = (slug: string) => {
    const next = TEMPLATE_BY_SLUG[slug];
    if (!next) return;
    setTemplateSlug(slug);
    setIndustry(next.industry);
    setModules(next.modules);
    setObjectives(next.objectives.join('\n'));
  };

  const toggleModule = (module: ModuleKey) => {
    setModules((current) =>
      current.includes(module) ? current.filter((m) => m !== module) : [...current, module],
    );
  };

  const create = async () => {
    if (!name.trim()) {
      setStep(2);
      setError('Give the business a name.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const business = await repo.insert('businesses', {
        name: name.trim(),
        description: description.trim(),
        industry,
        business_type: businessType.trim() || template.name,
        objectives: objectives.split('\n').map((v) => v.trim()).filter(Boolean),
        status,
        template_slug: templateSlug,
        created_by: session?.user.id,
        updated_at: new Date().toISOString(),
      });
      await repo.insert('business_configurations', {
        business_id: business.id,
        enabled_modules: modules,
        settings: { currency: 'EUR', timezone: 'Europe/Lisbon' },
        updated_at: new Date().toISOString(),
      });

      if (scaffold) {
        for (const suggestion of suggestions.integrations) {
          await repo.insert('integrations', {
            business_id: business.id,
            name: suggestion.name,
            provider: 'custom',
            kind: suggestion.kind,
            base_url: '',
            auth_type: 'none',
            auth_config: {},
            mapping: [],
            expected_schema: [],
            timeout_ms: 10_000,
            status: 'untested',
            last_tested_at: null,
            last_error: null,
          });
        }
        for (const suggestion of suggestions.workflows) {
          const workflow = await repo.insert('workflows', {
            business_id: business.id,
            name: suggestion.name,
            description: suggestion.description,
            trigger_type: suggestion.trigger,
            trigger_event: 'manual.trigger',
            status: 'draft',
            retry_max_attempts: 2,
            retry_backoff_seconds: 30,
            updated_at: new Date().toISOString(),
          });
          await repo.insert('workflow_nodes', {
            workflow_id: workflow.id,
            type: 'trigger',
            name: 'Start',
            config: { event: 'manual.trigger' },
            position: { x: 40, y: 80 },
            next: null,
          });
        }
      }

      await repo.log('business.created', 'business', business.id, {
        template: templateSlug,
        modules,
        scaffolded: scaffold,
      });
      await repo.notify(
        'Business created',
        `${business.name} is ready. Connect a system and build the first workflow.`,
        'success',
      );
      toast('Business created.', 'success');
      navigate(`/businesses/${business.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Create business"
        description="Create → configure → connect. Choose the operating shape first; you can change every part later."
        actions={
          <Button icon="templates" onClick={() => navigate('/templates')}>
            Compare templates
          </Button>
        }
      />

      <div className="mb-4 flex items-center gap-2 text-xs">
        {['Template', 'Profile', 'Operations'].map((label, index) => (
          <div key={label} className="flex items-center gap-2">
            <button
              onClick={() => setStep(index + 1)}
              className={cn(
                'flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium',
                step === index + 1 ? 'text-white' : 'muted',
              )}
              style={{ background: step === index + 1 ? 'var(--accent)' : 'var(--panel-2)' }}
            >
              <span>{index + 1}</span>
              {label}
            </button>
            {index < 2 && <Icon name="arrow" size={10} className="opacity-40" />}
          </div>
        ))}
      </div>

      {error && <div className="mb-3"><Alert tone="danger">{error}</Alert></div>}

      {step === 1 && (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          {BUSINESS_TEMPLATES.map((option) => (
            <button
              key={option.slug}
              onClick={() => chooseTemplate(option.slug)}
              className={cn('card p-4 text-left transition-colors')}
              style={templateSlug === option.slug ? { borderColor: 'var(--accent)', boxShadow: '0 0 0 2px var(--accent-soft)' } : undefined}
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold">{option.name}</span>
                {templateSlug === option.slug && <Icon name="check" size={15} className="text-[var(--accent)]" />}
              </div>
              <p className="muted mt-1 text-[0.7rem] leading-relaxed">{option.description}</p>
              <div className="muted mt-2 text-[0.65rem]">
                {option.modules.length} modules · {option.integrations.length} systems · {option.workflows.length} workflows
              </div>
            </button>
          ))}
          <div className="md:col-span-2 xl:col-span-4 flex justify-end">
            <Button variant="primary" icon="arrow" onClick={() => setStep(2)}>Continue to profile</Button>
          </div>
        </div>
      )}

      {step === 2 && (
        <Card className="p-5">
          <div className="grid gap-4 lg:grid-cols-2">
            <Field label="Business name" hint="Shown across the workspace and in audit records.">
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Northwind Travel" autoFocus />
            </Field>
            <Field label="Business type" hint="For example: tour operator, online store, clinic, SaaS product.">
              <Input value={businessType} onChange={(e) => setBusinessType(e.target.value)} placeholder={template.name} />
            </Field>
            <Field label="Industry">
              <Select value={industry} onChange={(e) => setIndustry(e.target.value as Business['industry'])}>
                {Object.entries(INDUSTRY_LABEL).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </Select>
            </Field>
            <Field label="Initial status" hint="Draft keeps the business out of automation until you are ready.">
              <Select value={status} onChange={(e) => setStatus(e.target.value as BusinessStatus)}>
                <option value="active">Active</option>
                <option value="draft">Draft</option>
                <option value="paused">Paused</option>
              </Select>
            </Field>
            <Field label="Description" className="lg:col-span-2">
              <Textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What this business does and which systems it depends on." />
            </Field>
            <Field label="Business objectives" hint="One objective per line. Used to describe what reliability protects." className="lg:col-span-2">
              <Textarea value={objectives} onChange={(e) => setObjectives(e.target.value)} />
            </Field>
          </div>
          <div className="mt-4 flex justify-between">
            <Button icon="arrow" onClick={() => setStep(1)}>Back</Button>
            <Button variant="primary" icon="arrow" onClick={() => setStep(3)}>Configure operations</Button>
          </div>
        </Card>
      )}

      {step === 3 && (
        <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
          <Card className="p-5">
            <h3 className="text-sm font-semibold">Enabled modules</h3>
            <p className="muted mt-1 text-xs">Only modules relevant to this business should be on. Sensitive modules raise recovery risk.</p>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {ALL_MODULES.map((module) => {
                const enabled = modules.includes(module);
                return (
                  <button
                    key={module}
                    onClick={() => toggleModule(module)}
                    className="flex items-center justify-between rounded-lg border px-3 py-2 text-left text-xs"
                    style={{
                      borderColor: enabled ? 'var(--accent)' : 'var(--border)',
                      background: enabled ? 'var(--accent-soft)' : 'transparent',
                    }}
                  >
                    <span>
                      <span className="font-medium">{MODULE_LABEL[module]}</span>
                      <span className="muted block text-[0.65rem]">
                        {module === 'billing' ? 'High sensitivity' : module === 'customers' ? 'Medium sensitivity' : 'Operational'}
                      </span>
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

            <label className="mt-4 flex items-start gap-2 rounded-lg p-3" style={{ background: 'var(--panel-2)' }}>
              <input type="checkbox" checked={scaffold} onChange={(e) => setScaffold(e.target.checked)} className="mt-0.5" />
              <span className="text-xs">
                <span className="font-medium">Scaffold suggested systems and workflows</span>
                <span className="muted block text-[0.68rem]">
                  Creates {suggestions.integrations.length} integration registrations (untested, no credentials) and {suggestions.workflows.length} draft workflows with a trigger node.
                </span>
              </span>
            </label>

            <div className="mt-4 flex justify-between">
              <Button onClick={() => setStep(2)}>Back</Button>
              <Button variant="primary" icon="plus" loading={busy} onClick={() => void create()}>
                Create business
              </Button>
            </div>
          </Card>

          <Card className="p-5">
            <h3 className="text-sm font-semibold">Review</h3>
            <div className="mt-3 space-y-2 text-xs">
              <div className="flex justify-between"><span className="muted">Template</span><span className="font-medium">{template.name}</span></div>
              <div className="flex justify-between"><span className="muted">Name</span><span className="font-medium">{name || '—'}</span></div>
              <div className="flex justify-between"><span className="muted">Industry</span><span className="font-medium">{INDUSTRY_LABEL[industry]}</span></div>
              <div className="flex justify-between"><span className="muted">Status</span><span className="font-medium capitalize">{status}</span></div>
              <div className="flex justify-between"><span className="muted">Modules</span><span className="font-medium">{modules.length}</span></div>
            </div>
            <div className="mt-3 flex flex-wrap gap-1">
              {modules.map((module) => <Badge key={module} tone="neutral">{MODULE_LABEL[module]}</Badge>)}
            </div>
            <div className="mt-4 border-t pt-3" style={{ borderColor: 'var(--border)' }}>
              <div className="muted mb-1.5 text-[0.65rem] font-semibold uppercase tracking-[0.06em]">Suggested systems</div>
              {suggestions.integrations.map((integration) => (
                <div key={integration.name} className="mb-1.5 text-[0.7rem]">
                  <span className="font-medium">{integration.name}</span>
                  <span className="muted block leading-snug">{integration.description}</span>
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
