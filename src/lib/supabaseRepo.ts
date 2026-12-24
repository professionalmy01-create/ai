import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { PublicPageRead, SiteScanResult } from '@shared/siteScan';
import type { WebsiteAuditResult } from '@shared/fixes';
import type {
  ApiCallRequest,
  ApiCallResult,
  Incident,
  Integration,
  Membership,
  Notification,
  Profile,
  RecoveryPlan,
  Role,
  Workspace,
} from '@shared/types';
import {
  RepoError,
  type AuthoritativeRecord,
  type FixActionInput,
  type FixActionOutcome,
  type IntegrationTestResult,
  type RecoveryRunResult,
  type Repo,
  type Session,
  type TableMap,
  type TableName,
} from './repo';

const asError = (error: { message: string } | null, fallback: string): never => {
  throw new RepoError(error?.message ?? fallback);
};

/**
 * Tables without a created_at column use their own timestamp for the default
 * newest-first order. Other tables keep created_at.
 */
const DEFAULT_ORDER_COLUMN: Partial<Record<TableName, string>> = {
  business_configurations: 'updated_at',
  verifications: 'verified_at',
  verification_runs: 'verified_at',
};

/**
 * Supabase adapter. All rows pass through Row Level Security; every provider
 * call, credential read and workflow execution happens in an Edge Function so
 * secrets never reach the browser.
 */
export class SupabaseRepo implements Repo {
  readonly mode = 'supabase' as const;
  private client: SupabaseClient;
  private sessionCache: Session | null = null;

  constructor(url: string, anonKey: string) {
    this.client = createClient(url, anonKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    });
  }

  get raw(): SupabaseClient {
    return this.client;
  }

  private async loadSession(): Promise<Session | null> {
    const { data: auth } = await this.client.auth.getSession();
    const user = auth.session?.user;
    if (!user) {
      this.sessionCache = null;
      return null;
    }
    const { data: profile, error } = await this.client
      .from('profiles')
      .select('*')
      .eq('id', user.id)
      .maybeSingle();
    if (error) asError(error, 'Cannot read your profile.');
    const { data: memberships } = await this.client
      .from('memberships')
      .select('*, workspaces(*)')
      .eq('user_id', user.id)
      .order('created_at', { ascending: true })
      .limit(1);
    let membership = memberships?.[0] as
      | (Membership & { workspaces: Workspace | null })
      | undefined;

    if (!membership) {
      // Claim any invitation addressed to this email, otherwise bootstrap a workspace.
      await this.client.rpc('claim_invites');
      const retry = await this.client
        .from('memberships')
        .select('*, workspaces(*)')
        .eq('user_id', user.id)
        .limit(1);
      membership = retry.data?.[0] as typeof membership;
      if (!membership) {
        const name = (profile as Profile | null)?.full_name ?? user.email?.split('@')[0] ?? 'My';
        await this.client.rpc('bootstrap_workspace', { workspace_name: `${name}'s workspace` });
        const created = await this.client
          .from('memberships')
          .select('*, workspaces(*)')
          .eq('user_id', user.id)
          .limit(1);
        membership = created.data?.[0] as typeof membership;
      }
    }
    if (!membership || !membership.workspaces) {
      throw new RepoError('No workspace is available for this account. Check the database policies and try again.');
    }
    this.sessionCache = {
      user:
        (profile as Profile | null) ??
        ({
          id: user.id,
          email: user.email ?? '',
          full_name: user.email?.split('@')[0] ?? 'Member',
          created_at: user.created_at,
        } as Profile),
      workspace: membership.workspaces,
      role: membership.role,
    };
    return this.sessionCache;
  }

  private async session(): Promise<Session> {
    const current = this.sessionCache ?? (await this.loadSession());
    if (!current) throw new RepoError('Sign in to continue.');
    return current;
  }

  private workspaceId(session: Session): string {
    return session.workspace.id;
  }

  get auth() {
    return {
      getSession: async (): Promise<Session | null> => this.loadSession(),
      signUp: async (email: string, password: string, fullName: string) => {
        const { data, error } = await this.client.auth.signUp({
          email,
          password,
          options: { data: { full_name: fullName } },
        });
        if (error) asError(error, 'Registration failed.');
        if (data.session) {
          this.sessionCache = null;
          await this.loadSession();
        }
        return { needsConfirmation: !data.session };
      },
      signIn: async (email: string, password: string) => {
        const { error } = await this.client.auth.signInWithPassword({ email, password });
        if (error) asError(error, 'Sign in failed. Check your email and password.');
        this.sessionCache = null;
        await this.loadSession();
      },
      signOut: async () => {
        await this.client.auth.signOut();
        this.sessionCache = null;
      },
      resetPassword: async (email: string) => {
        const { error } = await this.client.auth.resetPasswordForEmail(email, {
          redirectTo: `${window.location.origin}/reset-password`,
        });
        if (error) asError(error, 'Cannot send the recovery email.');
        return 'A recovery link was sent. Open it to set a new password.';
      },
      updatePassword: async (password: string) => {
        if (password.length < 8) throw new RepoError('Use a password with at least 8 characters.');
        const { error } = await this.client.auth.updateUser({ password });
        if (error) asError(error, 'Cannot update the password.');
      },
      startLocalDemo: async () => {
        throw new RepoError('The local demo is not available while Supabase is connected.');
      },
    };
  }

  async list<K extends TableName>(
    table: K,
    filter?: Partial<TableMap[K]>,
    order?: { column: string; ascending?: boolean },
  ): Promise<TableMap[K][]> {
    const clean = Object.entries((filter ?? {}) as Record<string, unknown>).filter(
      ([, value]) => value !== undefined,
    );
    let query = this.client.from(table).select('*');
    for (const [key, value] of clean) query = query.eq(key, value as never);
    query = query.order(order?.column ?? DEFAULT_ORDER_COLUMN[table] ?? 'created_at', {
      ascending: order?.ascending ?? false,
    });
    const { data, error } = await query;
    if (error) asError(error, `Cannot read ${table}.`);
    return (data ?? []) as TableMap[K][];
  }

  async get<K extends TableName>(table: K, id: string): Promise<TableMap[K] | null> {
    const { data, error } = await this.client.from(table).select('*').eq('id', id).maybeSingle();
    if (error) asError(error, `Cannot read ${table}.`);
    return (data as TableMap[K] | null) ?? null;
  }

  async insert<K extends TableName>(table: K, row: object): Promise<TableMap[K]> {
    const session = await this.session();
    const payload: Record<string, unknown> = { ...(row as Record<string, unknown>) };
    if (!payload.workspace_id && !['business_configurations', 'workflow_nodes', 'simulated_records'].includes(table)) {
      payload.workspace_id = this.workspaceId(session);
    }
    // workflow_nodes has a text primary key with no database default.
    if (table === 'workflow_nodes' && !payload.id) {
      payload.id = crypto.randomUUID();
    }
    const { data, error } = await this.client.from(table).insert(payload).select('*').single();
    if (error) asError(error, `Cannot create ${table}.`);
    return data as TableMap[K];
  }

  async update<K extends TableName>(table: K, id: string, patch: object): Promise<TableMap[K]> {
    const { data, error } = await this.client.from(table).update(patch).eq('id', id).select('*').single();
    if (error) asError(error, `Cannot update ${table}.`);
    return data as TableMap[K];
  }

  async remove(table: TableName, id: string): Promise<void> {
    const { error } = await this.client.from(table).delete().eq('id', id);
    if (error) asError(error, `Cannot delete ${table}.`);
  }

  async count(table: TableName, filter: Record<string, unknown> = {}): Promise<number> {
    let query = this.client.from(table).select('id', { count: 'exact', head: true });
    for (const [key, value] of Object.entries(filter)) {
      if (value !== undefined) query = query.eq(key, value as never);
    }
    const { count, error } = await query;
    if (error) asError(error, `Cannot count ${table}.`);
    return count ?? 0;
  }

  async currentActor(): Promise<{ id: string; email: string; role: Role }> {
    const session = await this.session();
    return { id: session.user.id, email: session.user.email, role: session.role };
  }

  async log(
    action: string,
    resourceType: string,
    resourceId: string,
    detail: Record<string, unknown> = {},
  ): Promise<void> {
    const session = await this.session();
    const { error } = await this.client.from('audit_logs').insert({
      workspace_id: this.workspaceId(session),
      actor_id: session.user.id,
      actor_email: session.user.email,
      action,
      resource_type: resourceType,
      resource_id: resourceId,
      detail,
    });
    if (error) throw new RepoError(error.message);
  }

  async notify(title: string, body: string, kind: Notification['kind']): Promise<void> {
    const session = await this.session();
    const { error } = await this.client.from('notifications').insert({
      workspace_id: this.workspaceId(session),
      user_id: session.user.id,
      title,
      body,
      kind,
    });
    if (error) throw new RepoError(error.message);
  }

  async listMembers(): Promise<Membership[]> {
    const session = await this.session();
    return this.list('memberships', { workspace_id: this.workspaceId(session) });
  }

  async inviteMember(email: string, role: Role): Promise<Membership> {
    const session = await this.session();
    const clean = email.trim().toLowerCase();
    const { data: profile } = await this.client
      .from('profiles')
      .select('id')
      .eq('email', clean)
      .maybeSingle();
    const inserted = await this.insert('memberships', {
      workspace_id: this.workspaceId(session),
      user_id: (profile as { id: string } | null)?.id ?? null,
      email: clean,
      role,
    });
    await this.log('member.invited', 'membership', inserted.id, { email: clean, role });
    return inserted;
  }

  async removeMember(id: string): Promise<void> {
    await this.remove('memberships', id);
    await this.log('member.removed', 'membership', id, {});
  }

  async changeMemberRole(id: string, role: Role): Promise<void> {
    await this.update('memberships', id, { role });
    await this.log('member.role_changed', 'membership', id, { role });
  }

  private async invoke<T>(name: string, body: Record<string, unknown>): Promise<T> {
    const { data, error } = await this.client.functions.invoke(name, { body });
    if (error) {
      let detail = error.message;
      const context = (error as { context?: Response }).context;
      if (context && typeof context.json === 'function') {
        try {
          const parsed = (await context.json()) as { error?: string; message?: string };
          detail = parsed?.error ?? parsed?.message ?? detail;
        } catch {
          /* keep the transport message */
        }
      }
      throw new RepoError(detail || `Edge Function ${name} failed.`);
    }
    return data as T;
  }

  async saveIntegrationSecret(integrationId: string, secret: string): Promise<void> {
    await this.invoke('save-credential', { integration_id: integrationId, secret });
  }

  async testIntegration(integrationId: string): Promise<IntegrationTestResult> {
    return this.invoke<IntegrationTestResult>('integration-test', { integration_id: integrationId });
  }

  async scanWebsite(url: string, timeoutMs = 15_000): Promise<SiteScanResult> {
    try {
      return await this.invoke<SiteScanResult>('site-scan', { url, timeout_ms: timeoutMs });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Say what to do when the function is missing, not just that it failed.
      if (/not found|404|non-2xx|failed to send/i.test(message)) {
        throw new RepoError(
          'The site-scan function did not answer. Deploy it with "supabase functions deploy site-scan", then check AIRE_ALLOWED_ORIGIN holds this app address.',
        );
      }
      throw error;
    }
  }

  async callIntegration(request: ApiCallRequest): Promise<ApiCallResult> {
    return this.invoke<ApiCallResult>('call-integration', { request });
  }

  async runWorkflow(
    workflowId: string,
    triggerSource: string,
    payload: Record<string, unknown>,
  ): Promise<TableMap['workflow_executions']> {
    const result = await this.invoke<{ execution: TableMap['workflow_executions'] }>('workflow-run', {
      workflow_id: workflowId,
      trigger_source: triggerSource,
      payload,
    });
    return result.execution;
  }

  async executeRecovery(
    incident: Incident,
    plan: RecoveryPlan,
    _integration: Integration | null,
  ): Promise<RecoveryRunResult> {
    void plan;
    return this.invoke<RecoveryRunResult>('recover-incident', {
      incident_id: incident.id,
    });
  }

  async probeRecord(incident: Incident): Promise<AuthoritativeRecord | null> {
    const result = await this.invoke<{ record: AuthoritativeRecord | null }>('verify-outcome', {
      incident_id: incident.id,
      reference: incident.affected_record,
      business_id: incident.business_id,
      kind: incident.context?.kind ?? 'order',
    });
    return result.record;
  }

  async seedSandbox(): Promise<void> {
    await this.invoke('seed-sandbox', {});
  }

  async auditWebsite(websiteUrl: string, timeoutMs = 15_000): Promise<WebsiteAuditResult> {
    try {
      return await this.invoke<WebsiteAuditResult>('website-audit', {
        url: websiteUrl,
        timeout_ms: timeoutMs,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/not found|404|non-2xx|failed to send/i.test(message)) {
        throw new RepoError(
          'The website-audit function did not answer. Deploy it with "supabase functions deploy website-audit", then check AIRE_ALLOWED_ORIGIN holds this app address.',
        );
      }
      throw error;
    }
  }

  async readFixPage(url: string, timeoutMs = 15_000): Promise<PublicPageRead> {
    return this.invoke<PublicPageRead>('website-audit', {
      url,
      timeout_ms: timeoutMs,
      mode: 'page',
    });
  }

  async runFixAction(input: FixActionInput): Promise<FixActionOutcome> {
    const fn = input.action === 'verify' ? 'fix-verify' : 'fix-execute';
    try {
      return await this.invoke<FixActionOutcome>(fn, {
        proposal_id: input.proposalId,
        action: input.action,
        platform: input.platform,
        integration_id: input.integrationId ?? null,
        note: input.note ?? '',
        confirm: input.confirm === true,
        idempotency_key: input.idempotencyKey ?? null,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/not found|404|non-2xx|failed to send/i.test(message)) {
        throw new RepoError(
          `The ${fn} function did not answer. Deploy it with "supabase functions deploy ${fn}".`,
        );
      }
      throw error;
    }
  }
}

