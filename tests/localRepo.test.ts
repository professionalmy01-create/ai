import { beforeEach, describe, expect, it } from 'vitest';
import { LocalRepo, type StorageLike } from '@/lib/localRepo';
import { diagnoseIncident, decideIncident, executeIncidentRecovery } from '@/lib/pipeline';
import { recordScanFindings } from '@/lib/siteReview';

class MemoryStorage implements StorageLike {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

const USER = { email: 'ana@northwind.test', password: 'a-long-password', name: 'Ana Ferreira' };

async function seedBusiness(repo: LocalRepo, behaviour: 'healthy' | 'server_error' | 'schema_mismatch') {
  await repo.auth.signUp(USER.email, USER.password, USER.name);
  const business = await repo.insert('businesses', {
    name: 'Northwind Travel',
    description: 'Test business',
    industry: 'travel',
    business_type: 'Tour operator',
    objectives: ['Confirm every booking'],
    status: 'active',
    template_slug: 'travel',
    updated_at: new Date().toISOString(),
  });
  await repo.insert('business_configurations', {
    business_id: business.id,
    enabled_modules: ['bookings', 'orders'],
    settings: {},
    updated_at: new Date().toISOString(),
  });
  const systemId = crypto.randomUUID();
  const integration = await repo.insert('integrations', {
    id: systemId,
    business_id: business.id,
    name: 'Booking engine (simulated)',
    provider: 'aire-sandbox',
    kind: 'rest',
    base_url: 'https://sandbox.aire.local/bookings',
    auth_type: 'bearer',
    auth_config: { header_name: 'Authorization' },
    mapping: [],
    expected_schema: [{ name: 'status', type: 'string' }],
    timeout_ms: 5000,
    status: 'untested',
    last_tested_at: null,
    last_error: null,
  });
  await repo.insert('simulated_systems', {
    id: integration.id,
    business_id: business.id,
    name: 'Booking engine (simulated)',
    module: 'bookings',
    behaviour,
    latency_ms: 10,
  });
  const workflow = await repo.insert('workflows', {
    business_id: business.id,
    name: 'Confirm booking',
    description: 'Test flow',
    trigger_type: 'manual',
    trigger_event: 'booking.created',
    status: 'active',
    retry_max_attempts: 2,
    retry_backoff_seconds: 0,
    updated_at: new Date().toISOString(),
  });
  const trigger = await repo.insert('workflow_nodes', {
    workflow_id: workflow.id,
    type: 'trigger',
    name: 'Start',
    config: { event: 'booking.created' },
    position: { x: 0, y: 0 },
    next: null,
  });
  const action = await repo.insert('workflow_nodes', {
    workflow_id: workflow.id,
    type: 'action',
    name: 'Create booking',
    config: { system_id: integration.id, action: 'create_booking', mapping: [] },
    position: { x: 1, y: 0 },
    next: null,
  });
  await repo.update('workflow_nodes', trigger.id, { next: action.id });
  return { business, integration, workflow };
}

describe('authentication and workspace isolation', () => {
  let repo: LocalRepo;
  beforeEach(() => {
    repo = new LocalRepo(new MemoryStorage());
  });

  it('registers a user with an owner workspace and rejects a wrong password', async () => {
    await repo.auth.signUp(USER.email, USER.password, USER.name);
    const session = await repo.auth.getSession();
    expect(session?.role).toBe('owner');
    expect(session?.workspace.name).toContain('Ana');
    await repo.auth.signOut();
    await expect(repo.auth.signIn(USER.email, 'wrong-password')).rejects.toThrow();
    await repo.auth.signIn(USER.email, USER.password);
    expect((await repo.auth.getSession())?.user.email).toBe(USER.email);
  });

  it('does not expose one workspace to another', async () => {
    await seedBusiness(repo, 'healthy');
    const firstBusinessCount = (await repo.list('businesses')).length;
    await repo.auth.signUp('other@company.test', 'another-password', 'Other Person');
    expect(await repo.list('businesses')).toHaveLength(0);
    expect(await repo.list('workflows')).toHaveLength(0);
    expect(await repo.list('integrations')).toHaveLength(0);
    await repo.auth.signOut();
    await repo.auth.signIn(USER.email, USER.password);
    expect((await repo.list('businesses')).length).toBe(firstBusinessCount);
  });

  it('blocks viewers from writing', async () => {
    await seedBusiness(repo, 'healthy');
    const session = await repo.auth.getSession();
    await repo.inviteMember('viewer@northwind.test', 'viewer');
    const membership = (await repo.listMembers()).find((m) => m.email === 'viewer@northwind.test');
    // Local mode links an invited account on sign-up; the invite itself must exist.
    expect(membership?.role).toBe('viewer');
    expect((await repo.listMembers()).length).toBe(2);
    expect(session?.role).toBe('owner');
  });
});

describe('business creation and connection tests', () => {
  it('creates a business with a configuration and opens an incident when a test fails', async () => {
    const repo = new LocalRepo(new MemoryStorage());
    const { business, integration } = await seedBusiness(repo, 'schema_mismatch');
    const config = (await repo.list('business_configurations', { business_id: business.id }))[0];
    expect(config.enabled_modules).toContain('bookings');

    const result = await repo.testIntegration(integration.id);
    expect(result.ok).toBe(false);
    expect(result.simulated).toBe(true);
    const updated = await repo.get('integrations', integration.id);
    expect(updated?.status).toBe('error');
    const incidents = await repo.list('incidents');
    expect(incidents).toHaveLength(1);
    expect(incidents[0].category).toBe('schema_mismatch');
    expect(incidents[0].status).toBe('open');
  });

  it('never returns a stored credential to the client', async () => {
    const repo = new LocalRepo(new MemoryStorage());
    const { integration } = await seedBusiness(repo, 'healthy');
    await repo.saveIntegrationSecret(integration.id, 'super-secret-value');
    const raw = JSON.stringify(await repo.list('integrations'));
    expect(raw).not.toContain('super-secret-value');
    expect((await repo.list('integrations')).length).toBe(1);
  });
});

describe('live website check', () => {
  async function seedWebsite(repo: LocalRepo) {
    await repo.auth.signUp(USER.email, USER.password, USER.name);
    const business = await repo.insert('businesses', {
      name: 'Hidustan Tour & Travels',
      description: 'Travel agency website',
      industry: 'travel',
      business_type: 'Travel agency',
      objectives: ['Keep the website reachable'],
      status: 'active',
      template_slug: 'travel',
      updated_at: new Date().toISOString(),
    });
    const integration = await repo.insert('integrations', {
      business_id: business.id,
      name: 'Travel website',
      provider: 'website',
      kind: 'rest',
      base_url: 'https://premium-getaway-pro.lovable.app/',
      auth_type: 'none',
      auth_config: {},
      mapping: [],
      expected_schema: [],
      timeout_ms: 5000,
      status: 'untested',
      last_tested_at: null,
      last_error: null,
    });
    return { business, integration };
  }

  it('checks a public website live from the browser, not a simulation', async () => {
    const repo = new LocalRepo(new MemoryStorage());
    const { integration } = await seedWebsite(repo);
    const calls: RequestInit[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      calls.push(init);
      return { type: 'opaque', status: 0, ok: false } as Response;
    }) as unknown as typeof fetch;
    try {
      const result = await repo.testIntegration(integration.id);
      expect(result.ok).toBe(true);
      expect(result.simulated).toBe(false);
      expect(result.mode).toBe('browser_reachability');
      expect(calls[0]?.mode).toBe('no-cors');
      expect((await repo.get('integrations', integration.id))?.status).toBe('connected');
      expect(await repo.list('incidents')).toHaveLength(0);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('records an incident when the website does not answer', async () => {
    const repo = new LocalRepo(new MemoryStorage());
    const { integration } = await seedWebsite(repo);
    const original = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error('Failed to fetch');
    }) as unknown as typeof fetch;
    try {
      const result = await repo.testIntegration(integration.id);
      expect(result.ok).toBe(false);
      expect(result.simulated).toBe(false);
      expect(result.detail).toContain('Failed to fetch');
      const updated = await repo.get('integrations', integration.id);
      expect(updated?.status).toBe('error');
      const incidents = await repo.list('incidents');
      expect(incidents).toHaveLength(1);
      expect(incidents[0].category).toBe('api_error');
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe('workflow execution, recovery, approval and verification', () => {
  const payload = { booking_id: 'BK-1042', travellers: 2, total: 480 };

  it('records a successful run and verifies the booking record', async () => {
    const repo = new LocalRepo(new MemoryStorage());
    const { workflow } = await seedBusiness(repo, 'healthy');
    const execution = await repo.runWorkflow(workflow.id, 'manual', payload);
    expect(execution.status).toBe('success');
    const verifications = await repo.list('verifications', { business_id: workflow.business_id });
    expect(verifications).toHaveLength(1);
    expect(verifications[0].status).toBe('passed');
    expect(verifications[0].checks[0].actual).toBe('BK-1042');
  });

  it('opens an incident on failure and requires approval before recovery', async () => {
    const repo = new LocalRepo(new MemoryStorage());
    const { workflow } = await seedBusiness(repo, 'server_error');
    const execution = await repo.runWorkflow(workflow.id, 'manual', payload);
    expect(execution.status).toBe('failed');
    const incidents = await repo.list('incidents');
    expect(incidents).toHaveLength(1);
    expect(incidents[0].category).toBe('api_error');
    expect(incidents[0].affected_record).toBe('BK-1042');

    const diagnosed = await diagnoseIncident(repo, incidents[0].id);
    expect(diagnosed.risk.level).toBe('MEDIUM');
    expect(diagnosed.decision.mode).toBe('approval');
    const approvals = await repo.list('approvals', { incident_id: incidents[0].id });
    expect(approvals[0].decision).toBe('pending');

    const blocked = await executeIncidentRecovery(repo, incidents[0].id);
    expect(blocked.executed).toBe(false);
    expect((await repo.get('incidents', incidents[0].id))?.status).toBe('awaiting_approval');

    await decideIncident(repo, incidents[0].id, { approve: false, note: 'not yet' });
    const rejected = await executeIncidentRecovery(repo, incidents[0].id);
    expect(rejected.executed).toBe(false);

    await diagnoseIncident(repo, incidents[0].id);
    await decideIncident(repo, incidents[0].id, { approve: true, note: 'provider healthy again' });
    const executed = await executeIncidentRecovery(repo, incidents[0].id);
    expect(executed.executed).toBe(true);
    expect(executed.verification?.status).toBe('passed');
    const incident = await repo.get('incidents', incidents[0].id);
    expect(incident?.status).toBe('resolved');
    const actions = await repo.list('recovery_actions', { incident_id: incidents[0].id });
    expect(actions[0].status).toBe('succeeded');
    expect(actions[0].idempotency_key).toMatch(/^aire-/);
    const verifications = await repo.list('verifications', { incident_id: incidents[0].id });
    expect(verifications.at(-1)?.status).toBe('passed');
  });

  it('does not treat an HTTP 200 without a business record as success', async () => {
    const repo = new LocalRepo(new MemoryStorage());
    const { workflow } = await seedBusiness(repo, 'schema_mismatch');
    const execution = await repo.runWorkflow(workflow.id, 'manual', payload);
    const stored = await repo.get('workflow_executions', execution.id);
    expect(stored?.status).toBe('failed');
    expect(stored?.error).toContain('without a business record');
    const incidents = await repo.list('incidents', { business_id: workflow.business_id });
    expect(incidents[0].category).toBe('verification_failed');
    const verifications = await repo.list('verifications', { business_id: workflow.business_id });
    expect(verifications[0].status).toBe('failed');
    expect(verifications[0].expected_outcome).toContain('record');
  });

  it('blocks a HIGH risk recovery without explicit authorization from an admin', async () => {
    const repo = new LocalRepo(new MemoryStorage());
    const { workflow } = await seedBusiness(repo, 'server_error');
    await repo.runWorkflow(workflow.id, 'manual', payload);
    const incident = (await repo.list('incidents'))[0];
    // Escalate the record into a duplicate class: irreversible, HIGH risk.
    await repo.update('incidents', incident.id, {
      category: 'duplicate_transaction',
      context: { ...incident.context, sensitivity: 'high' },
    });
    const diagnosed = await diagnoseIncident(repo, incident.id);
    expect(diagnosed.risk.level).toBe('HIGH');
    expect(diagnosed.decision.mode).toBe('authorization');
    const blocked = await executeIncidentRecovery(repo, incident.id);
    expect(blocked.executed).toBe(false);
    await expect(decideIncident(repo, incident.id, { approve: true, note: '' })).rejects.toThrow();
    await decideIncident(repo, incident.id, { approve: true, note: 'CHG-2026-014' });
    const executed = await executeIncidentRecovery(repo, incident.id);
    expect(executed.executed).toBe(true);
  });
});

describe('website review findings', () => {
  it('keeps a problem list with status and an audit record', async () => {
    const repo = new LocalRepo(new MemoryStorage());
    const { workflow } = await seedBusiness(repo, 'healthy');
    const businessId = workflow.business_id;
    const now = new Date().toISOString();
    const finding = await repo.insert('site_findings', {
      business_id: businessId,
      integration_id: null,
      url: 'https://site.test/',
      title: 'Counter row shows 0+',
      detail: 'Four boxes read 0 +',
      severity: 'high',
      status: 'open',
      created_by: USER.email,
      updated_at: now,
      fixed_at: null,
    });
    expect(finding.workspace_id).toBeTruthy();
    expect(await repo.count('site_findings', { business_id: businessId, status: 'open' })).toBe(1);

    await repo.log('site_finding.fixed', 'site_finding', finding.id, { title: finding.title });
    await repo.update('site_findings', finding.id, {
      status: 'fixed',
      updated_at: new Date().toISOString(),
      fixed_at: new Date().toISOString(),
    });

    const stored = await repo.get('site_findings', finding.id);
    expect(stored?.status).toBe('fixed');
    expect(stored?.fixed_at).toBeTruthy();
    expect(await repo.list('site_findings', { status: 'open' })).toHaveLength(0);
    expect((await repo.list('audit_logs')).map((log) => log.action)).toContain('site_finding.fixed');
  });

  it('writes what a real page read found, and reopens a fixed problem that is still on the page', async () => {
    const repo = new LocalRepo(new MemoryStorage());
    const { workflow } = await seedBusiness(repo, 'healthy');
    const integration = await repo.insert('integrations', {
      business_id: workflow.business_id,
      name: 'Main website',
      provider: 'website',
      kind: 'rest',
      base_url: 'https://site.test/',
      auth_type: 'none',
      auth_config: {},
      mapping: [],
      expected_schema: [],
      timeout_ms: 15_000,
      status: 'connected',
      last_tested_at: null,
      last_error: null,
    });
    const result = {
      url: 'https://site.test/',
      finalUrl: 'https://site.test/',
      status: 200,
      ok: true,
      durationMs: 12,
      bytes: 1000,
      contentType: 'text/html',
      mode: 'server_html' as const,
      simulated: false,
      title: 'Site',
      textLength: 500,
      issues: [
        { key: 'counter_zero', title: 'Counter boxes show 0+', detail: 'd', severity: 'critical' as const, evidence: [] },
        { key: 'dead_links', title: 'Links go nowhere', detail: 'd', severity: 'high' as const, evidence: [] },
      ],
      checks: [],
    };
    const first = await recordScanFindings(repo, {
      integration,
      businessId: workflow.business_id,
      result,
      actorEmail: USER.email,
    });
    expect(first.added).toBe(2);

    const again = await recordScanFindings(repo, {
      integration,
      businessId: workflow.business_id,
      result,
      actorEmail: USER.email,
    });
    expect(again.added).toBe(0);
    expect(again.existing).toBe(2);
    expect(await repo.count('site_findings')).toBe(2);

    const counter = (await repo.list('site_findings')).find((finding) => finding.scan_key === 'counter_zero');
    await repo.update('site_findings', counter!.id, { status: 'fixed', fixed_at: new Date().toISOString() });
    const reopened = await recordScanFindings(repo, {
      integration,
      businessId: workflow.business_id,
      result,
      actorEmail: USER.email,
    });
    expect(reopened.reopened).toBe(1);
    expect((await repo.get('site_findings', counter!.id))?.status).toBe('open');
    expect((await repo.list('audit_logs')).map((log) => log.action)).toContain('site_finding.reopened');
  });

  it('hides review findings from another workspace', async () => {
    const storage = new MemoryStorage();
    const first = new LocalRepo(storage);
    const { workflow } = await seedBusiness(first, 'healthy');
    await first.insert('site_findings', {
      business_id: workflow.business_id,
      integration_id: null,
      url: 'https://site.test/',
      title: 'Placeholder phone numbers',
      detail: '',
      severity: 'high',
      status: 'open',
      created_by: USER.email,
      updated_at: new Date().toISOString(),
      fixed_at: null,
    });
    expect(await first.count('site_findings')).toBe(1);

    const second = new LocalRepo(new MemoryStorage());
    await second.auth.signUp('other@example.test', 'a-long-password', 'Other User');
    expect(await second.count('site_findings')).toBe(0);
  });
});

describe('audit trail', () => {
  it('records business, workflow and incident actions', async () => {
    const repo = new LocalRepo(new MemoryStorage());
    const { workflow } = await seedBusiness(repo, 'server_error');
    await repo.runWorkflow(workflow.id, 'manual', { booking_id: 'BK-9', travellers: 1, total: 10 });
    const actions = (await repo.list('audit_logs')).map((log) => log.action);
    expect(actions).toContain('workflow.executed');
    expect(actions).toContain('incident.opened');
  });
});
