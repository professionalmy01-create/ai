import {
  buildVerificationChecks,
  detectFailure,
  newId,
  readPath,
  runWorkflowGraph,
} from '@shared/engine';
import type { PublicPageRead, SiteScanResult } from '@shared/siteScan';
import {
  approvalExpiry,
  checkPageFreshness,
  evaluateFixActionGate,
  evaluateFixVerification,
  isAdapterId,
  proposalApprovalBlockers,
  proposalHash,
  proposalSnapshot,
  type WebsiteAuditResult,
} from '@shared/fixes';
import type {
  ApiCallRequest,
  ApiCallResult,
  Approval,
  AuditLog,
  Business,
  BusinessConfiguration,
  FixApproval,
  FixApprovalStatus,
  FixExecutionLog,
  FixExecutionStatus,
  FixProposal,
  FixPublication,
  Incident,
  Integration,
  Membership,
  Notification,
  Profile,
  RecoveryAction,
  RecoveryPlan,
  Role,
  SimBehaviour,
  SimulatedRecord,
  SimulatedSystem,
  SiteFinding,
  VerificationRecord,
  VerificationRun,
  WebsiteAdapterId,
  WebsiteAudit,
  WebsiteFinding,
  Workflow,
  WorkflowExecution,
  WorkflowNode,
  Workspace,
} from '@shared/types';
import { MODULE_SENSITIVITY, TEMPLATE_BY_SLUG } from './templates';
import {
  RepoError,
  canAdmin,
  canWrite,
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

/** Tables that hold fix workflow history. No client update or delete. */
const FIX_HISTORY_TABLES: TableName[] = ['website_audits', 'fix_approvals', 'fix_execution_logs', 'verification_runs'];
/** Tables written only by the server (or by the local engine on its own behalf). */
const FIX_SERVER_TABLES: TableName[] = ['fix_execution_logs', 'fix_publications', 'verification_runs'];
/** Every fix workflow table is kept as history and cannot be deleted. */
const FIX_ALL_TABLES: TableName[] = [
  'website_audits',
  'website_findings',
  'fix_proposals',
  'fix_approvals',
  'fix_execution_logs',
  'fix_publications',
  'verification_runs',
];
/** Statuses that only the server may set after execution or verification. */
const SERVER_PROPOSAL_STATUSES = ['applied', 'preview_deployed', 'publish_approved', 'published', 'verified', 'failed'];
const SERVER_FINDING_STATUSES = ['applied', 'verified', 'failed'];

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface LocalUser {
  id: string;
  email: string;
  password_hash: string;
  salt: string;
}

interface CredentialRow {
  id: string;
  integration_id: string;
  workspace_id: string;
  cipher: string;
  iv: string;
  updated_at: string;
}

interface LocalDb {
  version: number;
  users: LocalUser[];
  profiles: Profile[];
  workspaces: Workspace[];
  memberships: Membership[];
  businesses: Business[];
  business_configurations: BusinessConfiguration[];
  integrations: Integration[];
  credentials: CredentialRow[];
  workflows: Workflow[];
  workflow_nodes: WorkflowNode[];
  workflow_executions: WorkflowExecution[];
  incidents: Incident[];
  recovery_actions: RecoveryAction[];
  approvals: Approval[];
  verifications: VerificationRecord[];
  audit_logs: AuditLog[];
  notifications: Notification[];
  simulated_systems: SimulatedSystem[];
  simulated_records: SimulatedRecord[];
  site_findings: SiteFinding[];
  website_audits: WebsiteAudit[];
  website_findings: WebsiteFinding[];
  fix_proposals: FixProposal[];
  fix_approvals: FixApproval[];
  fix_execution_logs: FixExecutionLog[];
  fix_publications: FixPublication[];
  verification_runs: VerificationRun[];
  session: { user_id: string; workspace_id: string } | null;
}

const DB_KEY = 'aire.local.db.v1';
const KEY_KEY = 'aire.local.key.v1';
const iso = () => new Date().toISOString();

function emptyDb(): LocalDb {
  return {
    version: 1,
    users: [],
    profiles: [],
    workspaces: [],
    memberships: [],
    businesses: [],
    business_configurations: [],
    integrations: [],
    credentials: [],
    workflows: [],
    workflow_nodes: [],
    workflow_executions: [],
    incidents: [],
    recovery_actions: [],
    approvals: [],
    verifications: [],
    audit_logs: [],
    notifications: [],
    simulated_systems: [],
    simulated_records: [],
    site_findings: [],
    website_audits: [],
    website_findings: [],
    fix_proposals: [],
    fix_approvals: [],
    fix_execution_logs: [],
    fix_publications: [],
    verification_runs: [],
    session: null,
  };
}

const toB64 = (buf: ArrayBuffer | Uint8Array): string => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};

const fromB64 = (value: string): Uint8Array => {
  const raw = atob(value);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
};

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return toB64(digest);
}

function recordKindForAction(action: string): SimulatedRecord['kind'] {
  if (/booking/i.test(action)) return 'booking';
  if (/invoice/i.test(action)) return 'invoice';
  if (/payment/i.test(action)) return 'payment';
  if (/inventory|stock/i.test(action)) return 'inventory';
  if (/customer/i.test(action)) return 'customer';
  return 'order';
}

/**
 * Local engine: a browser-persisted implementation of the same contracts the
 * Supabase adapter uses. It keeps the product usable before a Supabase project is
 * connected. Data stays in this browser and every provider call is simulated.
 */
export class LocalRepo implements Repo {
  readonly mode = 'local' as const;
  private db: LocalDb;
  private storage: StorageLike;
  private keyCache: CryptoKey | null = null;
  private clock: () => Date;
  /** In-flight locks that stop two publications or two applies at the same time. */
  private actionLocks = new Set<string>();

  constructor(storage: StorageLike, options?: { now?: () => Date }) {
    this.storage = storage;
    this.clock = options?.now ?? (() => new Date());
    this.db = this.load();
  }

  private nowIso(): string {
    return this.clock().toISOString();
  }

  private load(): LocalDb {
    try {
      const raw = this.storage.getItem(DB_KEY);
      if (!raw) return emptyDb();
      const parsed = JSON.parse(raw) as LocalDb;
      return { ...emptyDb(), ...parsed };
    } catch {
      return emptyDb();
    }
  }

  private save(): void {
    this.storage.setItem(DB_KEY, JSON.stringify(this.db));
  }

  /* ----------------------------- auth ----------------------------- */

  private sessionRow(): Session | null {
    if (!this.db.session) return null;
    const profile = this.db.profiles.find((p) => p.id === this.db.session?.user_id);
    const workspace = this.db.workspaces.find((w) => w.id === this.db.session?.workspace_id);
    if (!profile || !workspace) return null;
    const membership = this.db.memberships.find(
      (m) => m.workspace_id === workspace.id && m.user_id === profile.id,
    );
    if (!membership) return null;
    return { user: profile, workspace, role: membership.role };
  }

  get authApi() {
    return {
      getSession: async (): Promise<Session | null> => this.sessionRow(),
      signUp: async (email: string, password: string, fullName: string) => {
        const clean = email.trim().toLowerCase();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(clean)) throw new RepoError('Enter a valid email address.');
        if (password.length < 8) throw new RepoError('Use a password with at least 8 characters.');
        if (this.db.users.some((u) => u.email === clean)) throw new RepoError('An account with this email exists.');
        const salt = toB64(crypto.getRandomValues(new Uint8Array(16)));
        const userId = newId('usr');
        const profile: Profile = {
          id: userId,
          email: clean,
          full_name: fullName.trim() || clean.split('@')[0],
          created_at: iso(),
        };
        const user: LocalUser = {
          id: userId,
          email: clean,
          salt,
          password_hash: await sha256(`${salt}:${password}`),
        };
        this.db.users.push(user);
        this.db.profiles.push(profile);

        const invite = this.db.memberships.find((m) => m.email === clean && !m.user_id);
        if (invite) {
          invite.user_id = userId;
          this.db.session = { user_id: userId, workspace_id: invite.workspace_id };
        } else {
          const workspace: Workspace = {
            id: newId('ws'),
            name: `${profile.full_name.split(' ')[0]}'s workspace`,
            slug: clean.split('@')[0].replace(/[^a-z0-9]+/g, '-'),
            owner_id: userId,
            created_at: iso(),
          };
          this.db.workspaces.push(workspace);
          this.db.memberships.push({
            id: newId('mem'),
            workspace_id: workspace.id,
            user_id: userId,
            email: clean,
            role: 'owner',
            created_at: iso(),
          });
          this.db.session = { user_id: userId, workspace_id: workspace.id };
        }
        this.save();
        return { needsConfirmation: false };
      },
      signIn: async (email: string, password: string) => {
        const clean = email.trim().toLowerCase();
        const user = this.db.users.find((u) => u.email === clean);
        if (!user) throw new RepoError('Email or password is not correct.');
        const hash = await sha256(`${user.salt}:${password}`);
        if (hash !== user.password_hash) throw new RepoError('Email or password is not correct.');
        const membership = this.db.memberships.find((m) => m.user_id === user.id);
        if (!membership) throw new RepoError('This account is not a member of a workspace.');
        this.db.session = { user_id: user.id, workspace_id: membership.workspace_id };
        this.save();
      },
      signOut: async () => {
        this.db.session = null;
        this.save();
      },
      resetPassword: async (email: string) => {
        const exists = this.db.users.some((u) => u.email === email.trim().toLowerCase());
        return exists
          ? 'Local mode cannot send email. Use Supabase mode for password recovery emails, or sign in with the password you chose.'
          : 'If this email has an account, a recovery email would be sent in Supabase mode.';
      },
      updatePassword: async () => {
        throw new RepoError('Password reset is not available in local mode. Use Supabase for recovery emails.');
      },
      startLocalDemo: async () => {
        const email = 'demo@aire.local';
        const password = 'aire-demo-2026';
        const existing = this.db.users.find((u) => u.email === email);
        if (!existing) {
          await this.authApi.signUp(email, password, 'Demo Operator');
        } else {
          await this.authApi.signIn(email, password);
        }
      },
    };
  }

  get auth() {
    return this.authApi;
  }

  /* --------------------------- guardrails -------------------------- */

  private ws(): string {
    const session = this.db.session;
    if (!session) throw new RepoError('Sign in to continue.');
    return session.workspace_id;
  }

  private role(): Role | null {
    return this.sessionRow()?.role ?? null;
  }

  private requireWrite(): void {
    if (!canWrite(this.role())) throw new RepoError('Your role cannot change this workspace.');
  }

  private businessInWorkspace(businessId: unknown): Business | undefined {
    return this.db.businesses.find((b) => b.id === businessId && b.workspace_id === this.ws());
  }

  private inScope(table: TableName, row: Record<string, unknown>): boolean {
    const ws = this.ws();
    if (table === 'workspaces') return row.id === ws;
    if (typeof row.workspace_id === 'string') return row.workspace_id === ws;
    if (table === 'business_configurations' || table === 'simulated_records') {
      return Boolean(this.businessInWorkspace(row.business_id));
    }
    if (table === 'workflow_nodes') {
      const wf = this.db.workflows.find((w) => w.id === row.workflow_id);
      return Boolean(wf && wf.workspace_id === ws);
    }
    return false;
  }

  private resolveWorkspace(table: TableName, row: Record<string, unknown>): string {
    const ws = this.ws();
    if (table === 'workspaces') return String(row.id ?? ws);
    if (table === 'business_configurations' || table === 'simulated_records') {
      const business = this.businessInWorkspace(row.business_id);
      if (!business) throw new RepoError('Business not found in this workspace.');
      return business.workspace_id;
    }
    if (table === 'workflow_nodes') {
      const wf = this.db.workflows.find((w) => w.id === row.workflow_id);
      if (!wf || wf.workspace_id !== ws) throw new RepoError('Workflow not found in this workspace.');
      return wf.workspace_id;
    }
    return ws;
  }

  private rowsFor<K extends TableName>(table: K): Record<string, unknown>[] {
    const source = (this.db as unknown as Record<string, unknown>)[table];
    return Array.isArray(source) ? (source as Record<string, unknown>[]) : [];
  }

  /* ------------------------- generic storage ----------------------- */

  async list<K extends TableName>(
    table: K,
    filter?: Partial<TableMap[K]>,
    order?: { column: string; ascending?: boolean },
  ): Promise<TableMap[K][]> {
    const filters = Object.entries((filter ?? {}) as Record<string, unknown>).filter(
      ([, v]) => v !== undefined,
    );
    let rows = this.rowsFor(table)
      .filter((row) => this.inScope(table, row))
      .filter((row) => filters.every(([k, v]) => row[k] === v));
    const column = order?.column ?? 'created_at';
    rows = rows.sort((a, b) => {
      const av = a[column];
      const bv = b[column];
      if (av === bv) return 0;
      if (av === undefined || av === null) return 1;
      if (bv === undefined || bv === null) return -1;
      return av > bv ? 1 : -1;
    });
    if (order?.ascending !== true) rows.reverse();
    return rows.map((r) => ({ ...r }) as unknown as TableMap[K]);
  }

  async get<K extends TableName>(table: K, id: string): Promise<TableMap[K] | null> {
    const row = this.rowsFor(table).find((r) => r.id === id);
    if (!row || !this.inScope(table, row)) return null;
    return { ...row } as unknown as TableMap[K];
  }

  async insert<K extends TableName>(table: K, input: object): Promise<TableMap[K]> {
    if (table === 'memberships' || table === 'workspaces') {
      if (!canAdmin(this.role())) throw new RepoError('Only owners and admins can change membership.');
    } else {
      this.requireWrite();
    }
    if (FIX_SERVER_TABLES.includes(table)) {
      throw new RepoError('This record is written by the server only.');
    }
    const row: Record<string, unknown> = { ...(input as Record<string, unknown>) };
    if (table === 'fix_approvals') {
      return (await this.insertFixApproval(row)) as unknown as TableMap[K];
    }
    if (FIX_ALL_TABLES.includes(table)) {
      row.workspace_id = this.ws();
      delete row.id;
    } else if (table !== 'workspaces' && !row.workspace_id) {
      row.workspace_id = this.resolveWorkspace(table, row);
    }
    if (table === 'website_audits') await this.prepareNewAudit(row);
    if (table === 'website_findings') await this.prepareNewFinding(row);
    if (table === 'fix_proposals') await this.prepareNewProposal(row);
    return this.insertRaw(table, row);
  }

  /** Internal write for server-owned states and history rows. Never exposed. */
  private updateRaw(table: TableName, id: string, patch: Record<string, unknown>): Record<string, unknown> {
    const rows = this.rowsFor(table);
    const index = rows.findIndex((r) => r.id === id);
    if (index < 0) throw new RepoError('Record not found.');
    const merged: Record<string, unknown> = {
      ...rows[index],
      ...patch,
      id,
      workspace_id: rows[index].workspace_id,
    };
    rows[index] = merged;
    this.save();
    return { ...merged };
  }

  private async prepareNewAudit(row: Record<string, unknown>): Promise<void> {
    if (!this.businessInWorkspace(row.business_id)) throw new RepoError('Business not found in this workspace.');
    const actor = await this.currentActor();
    row.id = newId('aud');
    row.website_url = String(row.website_url ?? '');
    row.page_url = String(row.page_url ?? row.website_url);
    row.http_status = Number(row.http_status ?? 0);
    row.status = row.status === 'failed' ? 'failed' : 'completed';
    row.page_title = String(row.page_title ?? '');
    row.page_hash = String(row.page_hash ?? '');
    row.summary = row.summary && typeof row.summary === 'object' ? row.summary : {};
    row.created_by = actor.id;
    row.created_by_email = actor.email;
    row.created_at = this.nowIso();
  }

  private async prepareNewFinding(row: Record<string, unknown>): Promise<void> {
    const ws = this.ws();
    if (!this.businessInWorkspace(row.business_id)) throw new RepoError('Business not found in this workspace.');
    if (row.audit_id && !this.db.website_audits.some((a) => a.id === row.audit_id && a.workspace_id === ws)) {
      throw new RepoError('Audit not found in this workspace.');
    }
    const actor = await this.currentActor();
    row.id = newId('wfd');
    row.audit_id = row.audit_id ?? null;
    row.integration_id = row.integration_id ?? null;
    row.status = 'open';
    row.source = row.source === 'manual' ? 'manual' : 'audit';
    row.detected_at = this.nowIso();
    row.updated_at = row.detected_at;
    row.page_hash = String(row.page_hash ?? '');
    row.evidence = Array.isArray(row.evidence) ? row.evidence : [];
    row.context = row.context && typeof row.context === 'object' ? row.context : {};
    row.created_by = actor.email;
    row.created_at = row.detected_at;
  }

  private async prepareNewProposal(row: Record<string, unknown>): Promise<void> {
    const ws = this.ws();
    const finding = this.db.website_findings.find((f) => f.id === row.finding_id && f.workspace_id === ws);
    if (!finding) throw new RepoError('Finding not found in this workspace.');
    if (this.db.fix_proposals.some((p) => p.finding_id === finding.id)) {
      throw new RepoError('A proposal already exists for this finding.');
    }
    const actor = await this.currentActor();
    row.id = newId('fpr');
    row.workspace_id = ws;
    row.version = 1;
    row.original_content = String(row.original_content ?? finding.original_content);
    row.proposed_content = String(row.proposed_content ?? '');
    row.explanation = String(row.explanation ?? '');
    row.reason = String(row.reason ?? '');
    row.expected_impact = String(row.expected_impact ?? '');
    row.risk_level = row.risk_level === 'high' || row.risk_level === 'medium' ? row.risk_level : 'low';
    row.requires_user_input = Boolean(row.requires_user_input);
    row.missing_info = Array.isArray(row.missing_info) ? row.missing_info : [];
    row.verification = row.verification && typeof row.verification === 'object' ? row.verification : { rules: [] };
    row.status = 'preview_ready';
    row.edited_by = null;
    row.edited_at = null;
    row.approved_by = null;
    row.approved_by_email = null;
    row.approved_at = null;
    row.approved_hash = null;
    row.approved_version = null;
    row.final_approved_content = null;
    row.created_by = actor.email;
    row.created_at = this.nowIso();
    row.updated_at = row.created_at;
    const hash = await proposalHash(row as unknown as FixProposal);
    row.content_hash = hash;
    row.initial_proposal = proposalSnapshot({ ...(row as unknown as FixProposal), content_hash: hash });
  }

  private insertRaw<K extends TableName>(table: K, row: Record<string, unknown>): TableMap[K] {
    const now = iso();
    if (!row.id) row.id = newId(table.slice(0, 3));
    if (!row.created_at) row.created_at = now;
    if (table === 'incidents' && !row.context) row.context = {};
    if (table === 'incidents' && !row.attempts) row.attempts = 0;
    const target = this.rowsFor(table);
    if (target.some((r) => r.id === row.id)) throw new RepoError('A record with this id exists.');
    target.push(row);
    this.save();
    return { ...row } as unknown as TableMap[K];
  }

  async update<K extends TableName>(table: K, id: string, patch: object): Promise<TableMap[K]> {
    if (table === 'memberships' || table === 'workspaces') {
      if (!canAdmin(this.role())) throw new RepoError('Only owners and admins can change membership.');
    } else {
      this.requireWrite();
    }
    if (FIX_HISTORY_TABLES.includes(table)) {
      throw new RepoError('This record is append-only and cannot be changed.');
    }
    if (table === 'fix_publications') {
      throw new RepoError('Publication records are written by the server only.');
    }
    const rows = this.rowsFor(table);
    const index = rows.findIndex((r) => r.id === id);
    if (index < 0 || !this.inScope(table, rows[index])) throw new RepoError('Record not found.');
    const old = rows[index];
    const clean: Record<string, unknown> = { ...(patch as Record<string, unknown>) };
    delete clean.id;
    delete clean.created_at;
    if (table === 'website_findings') {
      const merged: Record<string, unknown> = { ...old, ...clean, id, workspace_id: old.workspace_id };
      for (const key of ['business_id', 'finding_code', 'page_url', 'detected_at', 'page_hash', 'created_by', 'audit_id', 'source']) {
        merged[key] = old[key];
      }
      if (SERVER_FINDING_STATUSES.includes(String(merged.status)) && merged.status !== old.status) {
        throw new RepoError('This finding status is set by the server after execution or verification.');
      }
      merged.updated_at = this.nowIso();
      rows[index] = merged;
      this.save();
      return { ...merged } as unknown as TableMap[K];
    }
    if (table === 'fix_proposals') {
      return (await this.updateProposalRow(old, clean)) as unknown as TableMap[K];
    }
    if (FIX_ALL_TABLES.includes(table)) {
      clean.workspace_id = old.workspace_id;
    }
    const merged: Record<string, unknown> = { ...old, ...clean, id };
    rows[index] = merged;
    this.save();
    return { ...merged } as unknown as TableMap[K];
  }

  /** Client edits to a proposal: hash is recomputed and an old approval is cleared. */
  private async updateProposalRow(
    old: Record<string, unknown>,
    clean: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const rows = this.rowsFor('fix_proposals');
    const index = rows.findIndex((r) => r.id === old.id);
    if (index < 0) throw new RepoError('Record not found.');
    const merged: Record<string, unknown> = { ...old };
    for (const key of [
      'proposed_content',
      'explanation',
      'reason',
      'expected_impact',
      'risk_level',
      'requires_user_input',
      'missing_info',
      'verification',
      'version',
      'edited_by',
      'edited_at',
    ]) {
      if (key in clean) merged[key] = clean[key];
    }
    merged.id = old.id;
    merged.workspace_id = old.workspace_id;
    merged.finding_id = old.finding_id;
    merged.initial_proposal = old.initial_proposal;
    merged.original_content = old.original_content;
    merged.created_by = old.created_by;
    merged.created_at = old.created_at;
    const oldVersion = Number(old.version ?? 1);
    if (Number(merged.version ?? 1) < oldVersion) merged.version = oldVersion;
    const hash = await proposalHash(merged as unknown as FixProposal);
    const changed = hash !== old.content_hash;
    merged.content_hash = hash;
    if (changed) {
      // Stale approval protection: any content change needs a new approval.
      merged.status = 'preview_ready';
      merged.approved_by = null;
      merged.approved_by_email = null;
      merged.approved_at = null;
      merged.approved_hash = null;
      merged.approved_version = null;
      merged.final_approved_content = null;
      merged.updated_at = this.nowIso();
    } else {
      merged.status = old.status;
      merged.approved_by = old.approved_by;
      merged.approved_by_email = old.approved_by_email;
      merged.approved_at = old.approved_at;
      merged.approved_hash = old.approved_hash;
      merged.approved_version = old.approved_version;
      merged.final_approved_content = old.final_approved_content;
      merged.updated_at = old.updated_at;
    }
    rows[index] = merged;
    this.save();
    return { ...merged };
  }

  async remove(table: TableName, id: string): Promise<void> {
    if (table === 'memberships' || table === 'workspaces') {
      if (!canAdmin(this.role())) throw new RepoError('Only owners and admins can change membership.');
    } else {
      this.requireWrite();
    }
    if (FIX_ALL_TABLES.includes(table)) {
      throw new RepoError('Fix workflow records are kept as history and cannot be deleted.');
    }
    const rows = this.rowsFor(table);
    const row = rows.find((r) => r.id === id);
    if (!row || !this.inScope(table, row)) throw new RepoError('Record not found.');
    if (table === 'memberships' && row.role === 'owner') throw new RepoError('The owner cannot be removed.');
    const index = rows.indexOf(row);
    rows.splice(index, 1);
    this.save();
  }

  async count(table: TableName, filter: Record<string, unknown> = {}): Promise<number> {
    return this.rowsFor(table)
      .filter((row) => this.inScope(table, row))
      .filter((row) => Object.entries(filter).every(([key, value]) => row[key] === value)).length;
  }

  async currentActor(): Promise<{ id: string; email: string; role: Role }> {
    const session = this.sessionRow();
    if (!session) throw new RepoError('Sign in to continue.');
    return { id: session.user.id, email: session.user.email, role: session.role };
  }

  async log(
    action: string,
    resourceType: string,
    resourceId: string,
    detail: Record<string, unknown> = {},
  ): Promise<void> {
    const actor = await this.currentActor();
    this.insertRaw('audit_logs', {
      id: newId('log'),
      workspace_id: this.ws(),
      actor_id: actor.id,
      actor_email: actor.email,
      action,
      resource_type: resourceType,
      resource_id: resourceId,
      detail,
      created_at: iso(),
    });
  }

  async notify(title: string, body: string, kind: Notification['kind']): Promise<void> {
    const actor = await this.currentActor();
    this.insertRaw('notifications', {
      id: newId('ntf'),
      workspace_id: this.ws(),
      user_id: actor.id,
      title,
      body,
      kind,
      read: false,
      created_at: iso(),
    });
  }

  /* --------------------------- membership -------------------------- */

  async listMembers(): Promise<Membership[]> {
    return this.list('memberships', { workspace_id: this.ws() });
  }

  async inviteMember(email: string, role: Role): Promise<Membership> {
    if (!canAdmin(this.role())) throw new RepoError('Only owners and admins can invite members.');
    const clean = email.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(clean)) throw new RepoError('Enter a valid email address.');
    if (this.db.memberships.some((m) => m.workspace_id === this.ws() && m.email === clean)) {
      throw new RepoError('This email is already a member.');
    }
    const existingUser = this.db.users.find((u) => u.email === clean);
    const membership = this.insertRaw('memberships', {
      id: newId('mem'),
      workspace_id: this.ws(),
      user_id: existingUser?.id ?? null,
      email: clean,
      role,
      created_at: iso(),
    });
    await this.log('member.invited', 'membership', membership.id, { email: clean, role });
    return membership;
  }

  async removeMember(id: string): Promise<void> {
    await this.remove('memberships', id);
    await this.log('member.removed', 'membership', id, {});
  }

  async changeMemberRole(id: string, role: Role): Promise<void> {
    await this.update('memberships', id, { role });
    await this.log('member.role_changed', 'membership', id, { role });
  }

  /* ---------------------------- secrets ---------------------------- */

  private async key(): Promise<CryptoKey> {
    if (this.keyCache) return this.keyCache;
    let raw = this.storage.getItem(KEY_KEY);
    if (!raw) {
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      raw = toB64(bytes);
      this.storage.setItem(KEY_KEY, raw);
    }
    const key = await crypto.subtle.importKey(
      'raw',
      fromB64(raw) as unknown as BufferSource,
      'AES-GCM',
      false,
      ['encrypt', 'decrypt'],
    );
    this.keyCache = key;
    return key;
  }

  async saveIntegrationSecret(integrationId: string, secret: string): Promise<void> {
    this.requireWrite();
    const integration = await this.get('integrations', integrationId);
    if (!integration) throw new RepoError('Integration not found.');
    if (!secret.trim()) throw new RepoError('Enter a credential value.');
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv as unknown as BufferSource },
      await this.key(),
      new TextEncoder().encode(secret.trim()) as unknown as BufferSource,
    );
    const rows = this.db.credentials;
    const existing = rows.find((r) => r.integration_id === integrationId);
    const row: CredentialRow = {
      id: existing?.id ?? newId('crd'),
      integration_id: integrationId,
      workspace_id: integration.workspace_id,
      cipher: toB64(cipher),
      iv: toB64(iv),
      updated_at: iso(),
    };
    if (existing) Object.assign(existing, row);
    else rows.push(row);
    this.save();
    await this.log('integration.credential_saved', 'integration', integrationId, {
      encryption: 'AES-256-GCM',
    });
  }

  private async hasSecret(integrationId: string): Promise<boolean> {
    return this.db.credentials.some((c) => c.integration_id === integrationId);
  }

  /* ------------------------- simulated systems --------------------- */

  private async systemFor(id: string): Promise<SimulatedSystem | undefined> {
    const row = this.db.simulated_systems.find((s) => s.id === id);
    if (!row) return undefined;
    return this.businessInWorkspace(row.business_id) ? row : undefined;
  }

  private simulate(
    system: SimulatedSystem,
    request: ApiCallRequest,
  ): { result: ApiCallResult; record: SimulatedRecord | null } {
    const behaviour: SimBehaviour = system.behaviour;
    const latency = system.latency_ms;
    const integration = this.db.integrations.find((i) => i.id === system.id);
    const timeout = integration?.timeout_ms ?? 10_000;
    const make = (status: number, body: unknown, ok: boolean, duration = latency): ApiCallResult => ({
      status,
      ok,
      durationMs: duration,
      body,
      simulated: true,
    });

    if (behaviour === 'timeout') {
      return {
        result: {
          status: 0,
          ok: false,
          durationMs: Math.max(latency, timeout + 250),
          body: null,
          error: `Upstream timeout after ${timeout} ms`,
          simulated: true,
        },
        record: null,
      };
    }
    if (behaviour === 'auth_error') {
      return { result: make(401, { error: 'invalid_token' }, false), record: null };
    }
    if (behaviour === 'server_error') {
      return { result: make(503, { error: 'upstream_unavailable' }, false), record: null };
    }
    if (behaviour === 'schema_mismatch') {
      return { result: make(200, { accepted: true }, true), record: null };
    }
    if (behaviour === 'duplicate' && request.method !== 'GET') {
      return {
        result: make(409, { error: 'duplicate_reference', reference: readPath(request.body, 'payload.reference') }, false),
        record: null,
      };
    }

    if (request.method === 'GET' || request.path === '/__recover') {
      return { result: make(200, { status: 'ok', service: system.name }, true), record: null };
    }
    if (request.path === '/__test') {
      return {
        result: make(200, { status: 'ok', reference: `SYS-${system.id.slice(-4).toUpperCase()}` }, true),
        record: null,
      };
    }

    const payload = (readPath(request.body, 'payload') ?? {}) as Record<string, unknown>;
    const rawAction = String((request.body as Record<string, unknown> | undefined)?.action ?? request.path.replace('/', ''));
    const action = rawAction === '__recover' ? 'create_order' : rawAction;
    const kind = recordKindForAction(action);
    if (/notification/i.test(action)) {
      return { result: make(200, { status: 'sent' }, true), record: null };
    }
    const reference =
      String(payload.reference ?? payload.order_id ?? payload.booking_id ?? payload.invoice_id ?? '') ||
      `${kind.slice(0, 3).toUpperCase()}-${Date.now().toString(36).toUpperCase()}`;
    const record: SimulatedRecord = {
      id: newId('srec'),
      system_id: system.id,
      business_id: system.business_id,
      kind,
      reference,
      payload: { ...payload, reference, status: payload.status ?? 'recorded' },
      created_at: iso(),
    };
    this.db.simulated_records.push(record);
    this.save();
    return {
      result: make(201, { ok: true, record: { kind, reference, total: payload.total, status: payload.status ?? 'recorded', quantity: payload.quantity } }, true),
      record,
    };
  }

  async callIntegration(request: ApiCallRequest): Promise<ApiCallResult> {
    const system = await this.systemFor(request.integrationId);
    if (system) return this.simulate(system, request).result;
    const integration = this.db.integrations.find(
      (i) => i.id === request.integrationId && i.workspace_id === this.ws(),
    );
    if (integration) {
      return {
        status: 0,
        ok: false,
        durationMs: 0,
        body: null,
        simulated: false,
        error:
          'Local mode cannot call a live provider. Connect Supabase and use the integration-test Edge Function for real HTTP calls.',
      };
    }
    return {
      status: 0,
      ok: false,
      durationMs: 0,
      body: null,
      simulated: false,
      error: 'Target system not found in this workspace.',
    };
  }

  /* -------------------------- integrations ------------------------- */

  /**
   * Live check of a public website from this browser.
   * A cross-origin GET in opaque mode cannot read the status or the body, but a
   * request that resolves proves the host answered. This is a reachability
   * check, never an operation result.
   */
  private async probeWebsite(integration: Integration): Promise<IntegrationTestResult> {
    const timeout = integration.timeout_ms || 10_000;
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    let error: string | null = null;
    let answered = false;
    try {
      await fetch(integration.base_url, {
        method: 'GET',
        mode: 'no-cors',
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'follow',
        signal: controller.signal,
      });
      answered = true;
    } catch (e) {
      const aborted = e instanceof Error && /abort/i.test(e.message);
      error = aborted
        ? `No answer within ${timeout} ms`
        : e instanceof Error
          ? e.message
          : String(e);
    } finally {
      clearTimeout(timer);
    }
    const durationMs = Date.now() - started;
    const detail = answered
      ? 'The site answered this browser. Status and content are not readable across domains, so AIRE checks reachability only.'
      : (error ?? 'The site did not answer.');

    await this.update('integrations', integration.id, {
      status: answered ? 'connected' : 'error',
      last_tested_at: iso(),
      last_error: answered ? null : detail,
    });
    await this.log('integration.tested', 'integration', integration.id, {
      ok: answered,
      mode: 'browser_reachability',
      duration_ms: durationMs,
    });

    if (!answered) {
      const finding = detectFailure(
        { status: 0, ok: false, durationMs, body: null, error: detail, method: 'GET', path: '/' },
        { timeoutMs: timeout },
      );
      if (finding) {
        await this.insert('incidents', {
          workspace_id: integration.workspace_id,
          business_id: integration.business_id,
          integration_id: integration.id,
          workflow_id: null,
          category: finding.category,
          severity: finding.severity,
          title: `${integration.name} did not answer`,
          evidence: finding.evidence,
          diagnosis: null,
          business_impact: `The website ${integration.base_url} did not answer a live check. Visitors and dependent operations cannot be trusted until it is back.`,
          status: 'open',
          risk: null,
          affected_record: null,
          attempts: 0,
          context: { kind: 'connection', system_id: integration.id },
        });
        await this.notify('Website did not answer', `${integration.name}: ${detail}`, 'error');
      }
    }

    return {
      ok: answered,
      status: 0,
      durationMs,
      detail,
      mode: 'browser_reachability',
      simulated: false,
      checks: [
        {
          name: 'Website answered',
          passed: answered,
          detail: answered
            ? `Live response in ${durationMs} ms. Not simulated.`
            : detail,
        },
      ],
    };
  }

  async testIntegration(integrationId: string): Promise<IntegrationTestResult> {
    this.requireWrite();
    const integration = await this.get('integrations', integrationId);
    if (!integration) throw new RepoError('Integration not found.');
    const system = await this.systemFor(integrationId);
    // A public website with no credential is checked live from the browser.
    if (!system && integration.auth_type === 'none' && /^https?:\/\//i.test(integration.base_url.trim())) {
      return this.probeWebsite(integration);
    }
    const started = Date.now();
    const result = system
      ? this.simulate(system, { integrationId, method: 'GET', path: '/__test' }).result
      : await this.callIntegration({ integrationId, method: 'GET', path: '/__test' });
    const duration = result.durationMs || Date.now() - started;
    const checks = [
      {
        name: 'Endpoint reachable',
        passed: result.status > 0 && result.status < 500 && !/timeout/i.test(result.error ?? ''),
        detail: `HTTP ${result.status || 'no response'} in ${duration} ms`,
      },
      {
        name: 'Credential present',
        passed: integration.auth_type === 'none' || (await this.hasSecret(integrationId)),
        detail:
          integration.auth_type === 'none'
            ? 'No credential needed'
            : (await this.hasSecret(integrationId))
              ? 'Stored and encrypted'
              : 'No credential saved for this integration',
      },
      {
        name: 'Schema matches',
        passed: detectFailure(
          { ...result, durationMs: duration },
          { expectedSchema: integration.expected_schema, timeoutMs: integration.timeout_ms },
        ) === null,
        detail: `${integration.expected_schema.map((f) => f.name).join(', ') || 'no schema defined'}`,
      },
    ];
    const ok = checks.every((c) => c.passed);
    const finding = detectFailure(
      { ...result, durationMs: duration },
      { expectedSchema: integration.expected_schema, timeoutMs: integration.timeout_ms },
    );

    await this.update('integrations', integrationId, {
      status: ok ? 'connected' : 'error',
      last_tested_at: iso(),
      last_error: ok ? null : (finding?.evidence.join('; ') ?? result.error ?? 'Connection test failed'),
    });
    await this.log('integration.tested', 'integration', integrationId, {
      ok,
      status: result.status,
      simulated: result.simulated,
    });

    if (!ok && finding) {
      const incident = await this.insert('incidents', {
        workspace_id: integration.workspace_id,
        business_id: integration.business_id,
        integration_id: integration.id,
        workflow_id: null,
        category: finding.category,
        severity: finding.severity,
        title: `${finding.category.replace(/_/g, ' ')} on ${integration.name}`,
        evidence: finding.evidence,
        diagnosis: null,
        business_impact: `Connection test for ${integration.name} did not pass. Dependent operations cannot be trusted until it is fixed.`,
        status: 'open',
        risk: null,
        affected_record: null,
        attempts: 0,
        context: { kind: 'connection', system_id: integration.id },
      });
      await this.notify(
        'Integration test failed',
        `${integration.name}: ${finding.evidence[0] ?? finding.category}`,
        'error',
      );
      await this.log('incident.opened', 'incident', incident.id, { category: finding.category });
    }

    return {
      ok,
      status: result.status,
      durationMs: duration,
      detail: ok ? 'Connection test passed.' : (finding?.evidence[0] ?? result.error ?? 'Test failed.'),
      checks,
      simulated: result.simulated,
    };
  }

  /**
   * Read the live page from the server-side reader.
   * A browser cannot read another site's HTML, so local mode asks the dev or
   * preview server for the page. Static hosting has no reader: the error then
   * says so, and points to the `site-scan` Edge Function.
   */
  async scanWebsite(url: string, timeoutMs = 15_000): Promise<SiteScanResult> {
    this.requireWrite();
    if (typeof window === 'undefined' || !window.location?.origin) {
      throw new RepoError('Website reads need the app server. Run the app with "npm run dev".');
    }
    let response: Response;
    try {
      response = await fetch(`${window.location.origin}/api/site-scan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, timeout_ms: timeoutMs }),
      });
    } catch {
      throw new RepoError(
        'AIRE could not reach its page reader. Run the app with "npm run dev", or connect Supabase and deploy the site-scan function.',
      );
    }
    const payload = (await response.json().catch(() => null)) as (SiteScanResult & { error?: string }) | null;
    if (!response.ok || !payload || !Array.isArray(payload.issues)) {
      throw new RepoError(
        payload?.error ??
          'AIRE could not read the page. Run the app with "npm run dev", or connect Supabase and deploy the site-scan function.',
      );
    }
    await this.log('site.scanned', 'website', payload.finalUrl || url, {
      status: payload.status,
      bytes: payload.bytes,
      text_length: payload.textLength,
      issues: payload.issues.length,
      mode: payload.mode,
    });
    return payload;
  }

  /* --------------------------- workflows --------------------------- */

  async runWorkflow(
    workflowId: string,
    triggerSource: string,
    payload: Record<string, unknown>,
  ): Promise<WorkflowExecution> {
    this.requireWrite();
    const workflow = await this.get('workflows', workflowId);
    if (!workflow) throw new RepoError('Workflow not found.');
    if (workflow.status === 'paused') throw new RepoError('This workflow is paused.');
    if (triggerSource !== 'manual' && workflow.status !== 'active') {
      throw new RepoError('Only active workflows run from events. Activate the workflow first.');
    }
    const nodes = await this.list('workflow_nodes', { workflow_id: workflow.id });
    const ordered = [...nodes].sort((a, b) => a.position.x - b.position.x);
    const run = await runWorkflowGraph(
      workflow,
      ordered,
      { trigger: triggerSource, payload, variables: {} },
      (request) => this.callIntegration(request),
    );

    const execution = await this.insert('workflow_executions', {
      workflow_id: workflow.id,
      workspace_id: workflow.workspace_id,
      business_id: workflow.business_id,
      status: run.status === 'success' ? 'success' : 'failed',
      trigger_source: triggerSource,
      started_at: run.startedAt,
      finished_at: run.finishedAt,
      steps: run.steps,
      idempotency_key: `aire-${workflow.id.slice(-6)}-${Date.parse(run.startedAt) || Date.now()}`,
      error: run.error,
    });
    await this.log('workflow.executed', 'workflow', workflow.id, {
      execution_id: execution.id,
      status: execution.status,
    });

    if (run.status === 'failed') {
      await this.openIncidentFromExecution(workflow, ordered, execution, run);
    } else {
      const failures = await this.verifyExecution(workflow, execution, run.steps);
      if (failures.length > 0) {
        const failure = failures[0];
        await this.update('workflow_executions', execution.id, {
          status: 'failed',
          error: failure.reason,
        });
        await this.openVerificationIncident(workflow, ordered, execution, failures);
      } else {
        await this.notify('Workflow completed', `${workflow.name} finished successfully and the outcome was verified.`, 'success');
      }
    }
    return execution;
  }

  private async openIncidentFromExecution(
    workflow: Workflow,
    nodes: WorkflowNode[],
    execution: WorkflowExecution,
    run: Awaited<ReturnType<typeof runWorkflowGraph>>,
  ): Promise<void> {
    const failedStep = run.steps.find((s) => s.status === 'failed');
    if (!failedStep) return;
    const node = nodes.find((n) => n.id === failedStep.nodeId);
    const targetId = String(node?.config.integration_id ?? node?.config.system_id ?? '');
    const integration = this.db.integrations.find((i) => i.id === targetId) ?? null;
    const system = await this.systemFor(targetId);
    const statusMatch = /HTTP (\d{3})/.exec(failedStep.error ?? '');
    const status = statusMatch ? Number(statusMatch[1]) : 0;
    const observation = {
      ok: false,
      status,
      durationMs: 0,
      error: failedStep.error,
      method: String(node?.config.method ?? 'POST'),
      path: String(node?.config.path ?? '/'),
      body: null,
    };
    const finding = detectFailure(observation, {
      expectedSchema: integration?.expected_schema ?? [],
      timeoutMs: integration?.timeout_ms ?? 10_000,
    });
    const category = finding?.category ?? 'api_error';
    const triggerPayload = (readPath(execution.steps[0]?.output, 'payload') ?? {}) as Record<string, unknown>;
    const reference =
      String(
        triggerPayload.reference ??
          triggerPayload.order_id ??
          triggerPayload.booking_id ??
          triggerPayload.invoice_id ??
          '',
      ) || null;
    const kind = recordKindForAction(String(node?.config.action ?? 'create_order'));
    const business = await this.get('businesses', workflow.business_id);
    const config = (
      await this.list('business_configurations', { business_id: workflow.business_id })
    )[0];
    const module = config?.enabled_modules.find((m) =>
      kind === 'order' ? m === 'orders' : kind === 'invoice' || kind === 'payment' ? m === 'billing' : true,
    );
    const sensitivity = MODULE_SENSITIVITY[module ?? 'orders'] ?? 'medium';

    const incident = await this.insert('incidents', {
      workspace_id: workflow.workspace_id,
      business_id: workflow.business_id,
      integration_id: integration?.id ?? system?.id ?? null,
      workflow_id: workflow.id,
      category,
      severity: finding?.severity ?? 'high',
      title: `${category.replace(/_/g, ' ')} in ${workflow.name}`,
      evidence: [
        ...(finding?.evidence ?? []),
        `execution ${execution.id} stopped at node "${failedStep.nodeName}"`,
        `payload reference: ${reference ?? 'not provided'}`,
      ],
      diagnosis: null,
      business_impact: `${capitalize(kind)} flow for ${business?.name ?? 'the business'} is incomplete. Dependent ${module ?? 'operations'} cannot be reconciled until the outcome is verified.`,
      status: 'open',
      risk: null,
      affected_record: reference,
      attempts: 0,
      context: {
        kind,
        expected: {
          reference: reference ?? undefined,
          total: triggerPayload.total,
          quantity: triggerPayload.travellers ?? triggerPayload.quantity,
          status: kind === 'payment' ? 'settled' : 'confirmed',
        },
        sensitivity,
        node_id: node?.id,
        system_id: targetId,
      },
    });
    await this.notify(
      'Incident opened',
      `${incident.title} — ${finding?.evidence[0] ?? 'workflow step failed'}`,
      'error',
    );
    await this.log('incident.opened', 'incident', incident.id, {
      execution_id: execution.id,
      category,
    });
  }

  private async verifyExecution(
    workflow: Workflow,
    execution: WorkflowExecution,
    steps: WorkflowExecution['steps'],
  ): Promise<{ reason: string; reference: string | null; kind: SimulatedRecord['kind']; nodeId: string }[]> {
    const failures: { reason: string; reference: string | null; kind: SimulatedRecord['kind']; nodeId: string }[] = [];
    for (const step of steps) {
      if (step.type !== 'action' || step.status !== 'success') continue;
      const output = step.output as Record<string, unknown> | undefined;
      const record = output?.record as Record<string, unknown> | undefined;
      if (!record?.reference) {
        // The provider accepted the call but proved no business record.
        const reason = `Provider returned HTTP 200 for "${step.nodeName}" without a business record. The outcome is unverified.`;
        await this.insert('verifications', {
          workspace_id: workflow.workspace_id,
          business_id: workflow.business_id,
          incident_id: null,
          execution_id: execution.id,
          expected_outcome: 'a business record exists for the operation',
          actual_outcome: 'the provider returned no record',
          checks: [
            {
              name: 'business record exists',
              expected: true,
              actual: false,
              passed: false,
              detail: 'HTTP 200 is not proof of a business outcome',
            },
          ],
          status: 'failed',
          verified_at: iso(),
        });
        failures.push({ reason, reference: null, kind: 'order', nodeId: step.nodeId });
        continue;
      }
      const kind = (record.kind as 'order' | 'invoice' | 'payment' | 'inventory' | 'booking') ?? 'order';
      const expected = {
        reference: String(record.reference),
        total: record.total === undefined ? undefined : Number(record.total),
        quantity: record.quantity === undefined ? undefined : Number(record.quantity),
        status: kind === 'payment' ? 'settled' : (record.status as string | undefined),
      };
      let actual: SimulatedRecord | null = null;
      let duplicateError: string | null = null;
      try {
        actual = await this.findRecord(workflow.business_id, String(record.reference));
      } catch (error) {
        duplicateError = error instanceof Error ? error.message : String(error);
      }
      const checks = buildVerificationChecks(
        kind,
        expected,
        actual
          ? {
              reference: actual.reference,
              total: Number(actual.payload.total),
              quantity: Number(actual.payload.quantity),
              status: String(actual.payload.status ?? ''),
            }
          : null,
      );
      if (duplicateError) {
        checks.push({
          name: 'single authoritative record',
          expected: 1,
          actual: 'more than one',
          passed: false,
          detail: duplicateError,
        });
      }
      const passed = checks.length > 0 && checks.every((c) => c.passed);
      await this.insert('verifications', {
        workspace_id: workflow.workspace_id,
        business_id: workflow.business_id,
        incident_id: null,
        execution_id: execution.id,
        expected_outcome: checks.map((c) => `${c.name}: ${String(c.expected)}`).join('; '),
        actual_outcome: checks.map((c) => `${c.name}: ${String(c.actual)}`).join('; '),
        checks,
        status: passed ? 'passed' : 'failed',
        verified_at: iso(),
      });
      if (!passed) {
        failures.push({
          reason: `Verification failed for "${step.nodeName}": the stored record does not match the expected outcome.`,
          reference: String(record.reference),
          kind,
          nodeId: step.nodeId,
        });
      }
    }
    return failures;
  }

  private async openVerificationIncident(
    workflow: Workflow,
    nodes: WorkflowNode[],
    execution: WorkflowExecution,
    failures: { reason: string; reference: string | null; kind: SimulatedRecord['kind']; nodeId: string }[],
  ): Promise<void> {
    const failure = failures[0];
    const node = nodes.find((n) => n.id === failure.nodeId);
    const systemId = String(node?.config.integration_id ?? node?.config.system_id ?? '');
    const triggerPayload = (readPath(execution.steps[0]?.output, 'payload') ?? {}) as Record<string, unknown>;
    const reference =
      failure.reference ??
      String(triggerPayload.reference ?? triggerPayload.order_id ?? triggerPayload.booking_id ?? '') ??
      null;
    const incident = await this.insert('incidents', {
      workspace_id: workflow.workspace_id,
      business_id: workflow.business_id,
      integration_id: systemId || null,
      workflow_id: workflow.id,
      category: 'verification_failed',
      severity: 'high',
      title: `Unverified outcome in ${workflow.name}`,
      evidence: [
        failure.reason,
        `execution ${execution.id} reported success at the transport layer`,
        `expected record: ${reference ?? 'not provided'}`,
      ],
      diagnosis: null,
      business_impact:
        'The provider accepted the request but the business record cannot be proven. Treat the operation as incomplete until a human verifies it.',
      status: 'open',
      risk: null,
      affected_record: reference,
      attempts: 0,
      context: {
        kind: failure.kind,
        expected: {
          reference: reference ?? undefined,
          total: triggerPayload.total,
          quantity: triggerPayload.travellers ?? triggerPayload.quantity,
          status: failure.kind === 'payment' ? 'settled' : 'confirmed',
        },
        sensitivity: 'high',
        system_id: systemId,
        node_id: node?.id,
      },
    });
    await this.notify('Verification failed', `${incident.title}: ${failure.reason}`, 'error');
    await this.log('incident.opened', 'incident', incident.id, {
      execution_id: execution.id,
      category: 'verification_failed',
    });
  }

  private async findRecord(businessId: string, reference: string): Promise<SimulatedRecord | null> {
    const records = this.db.simulated_records.filter(
      (r) => r.business_id === businessId && r.reference === reference,
    );
    if (records.length > 1) {
      throw new RepoError(
        `Duplicate business record detected for reference ${reference}. This needs reconciliation.`,
      );
    }
    return records[0] ?? null;
  }

  /* -------------------------- reliability -------------------------- */

  async executeRecovery(
    incident: Incident,
    plan: RecoveryPlan,
    integration: Integration | null,
  ): Promise<RecoveryRunResult> {
    this.requireWrite();
    const systemId = String(incident.context?.system_id ?? integration?.id ?? '');
    const system = await this.systemFor(systemId);
    const reference = incident.affected_record ?? `rec-${incident.id.slice(-6)}`;

    if (plan.strategy === 'refresh_credentials') {
      if (!integration) {
        return { ok: false, status: 0, detail: 'No integration is attached to this incident.', simulated: false };
      }
      if (!(await this.hasSecret(integration.id))) {
        return {
          ok: false,
          status: 401,
          detail: 'Save a new credential for this integration, then run the connection test before retrying.',
          simulated: integration.status === 'connected',
        };
      }
      const test = await this.testIntegration(integration.id);
      return {
        ok: test.ok,
        status: test.status,
        detail: test.ok
          ? 'Credential accepted after rotation. The last safe read can now replay.'
          : test.detail,
        simulated: test.simulated,
      };
    }
    if (plan.strategy === 'manual_review') {
      return {
        ok: false,
        status: 0,
        detail: 'Automation is frozen. A human operator must decide this case.',
        simulated: false,
      };
    }
    if (!system) {
      return {
        ok: false,
        status: 0,
        detail: 'No simulated system or live integration is available for this recovery.',
        simulated: false,
      };
    }
    if (system.behaviour === 'auth_error') {
      return { ok: false, status: 401, detail: 'Provider rejected the credential again.', simulated: true };
    }
    if (plan.strategy === 'reconcile_state') {
      const existing = this.db.simulated_records.filter(
        (r) => r.business_id === incident.business_id && r.reference === reference,
      );
      if (existing.length > 1) {
        return {
          ok: false,
          status: 409,
          detail: `${existing.length} records share reference ${reference}. Choose the authoritative one before reconciling.`,
          simulated: true,
        };
      }
      return existing.length === 1
        ? { ok: true, status: 200, detail: `Authoritative record ${reference} read back and matched.`, simulated: true }
        : { ok: false, status: 404, detail: `No authoritative record exists for ${reference}.`, simulated: true };
    }

    // Replay strategies. The simulated provider commits the write exactly once.
    const kind = recordKindForAction(
      String((incident.context?.kind as string) ?? 'order') === 'booking' ? 'create_booking' : 'create_order',
    );
    const existing = this.db.simulated_records.find(
      (r) => r.business_id === incident.business_id && r.reference === reference,
    );
    if (!existing) {
      this.db.simulated_records.push({
        id: newId('srec'),
        system_id: system.id,
        business_id: incident.business_id,
        kind,
        reference,
        payload: {
          reference,
          status: String(incident.context?.expected?.['status'] ?? 'confirmed'),
          total: incident.context?.expected?.['total'],
          quantity: incident.context?.expected?.['quantity'],
          recovered_from: incident.id,
        },
        created_at: iso(),
      });
      this.save();
    }
    return {
      ok: true,
      status: 201,
      detail: `Replayed with idempotency ${plan.idempotencyKey}. Provider now holds one record for ${reference}.`,
      simulated: true,
    };
  }

  async probeRecord(incident: Incident): Promise<AuthoritativeRecord | null> {
    const reference = incident.affected_record;
    if (!reference) return null;
    const matches = this.db.simulated_records.filter(
      (r) => r.business_id === incident.business_id && r.reference === reference,
    );
    if (matches.length !== 1) return null;
    const record = matches[0];
    return {
      reference: record.reference,
      total: record.payload.total === undefined ? undefined : Number(record.payload.total),
      quantity: record.payload.quantity === undefined ? undefined : Number(record.payload.quantity),
      status: record.payload.status === undefined ? undefined : String(record.payload.status),
      raw: record.payload,
      source: 'simulated',
    };
  }

  /* ------------------------- website fixes ------------------------- */

  private fixOutcome(
    proposal: FixProposal | null,
    finding: WebsiteFinding | null,
    ok: boolean,
    message: string,
    status: number,
    executionLog: FixExecutionLog | null,
    publication: FixPublication | null,
    verificationRun: VerificationRun | null,
  ): FixActionOutcome {
    return { ok, message, status, executionLog, publication, verificationRun, proposal, finding };
  }

  private reloadFix(
    workspaceId: string,
    proposalId: string,
  ): { proposal: FixProposal | null; finding: WebsiteFinding | null } {
    const proposal = this.db.fix_proposals.find((p) => p.id === proposalId && p.workspace_id === workspaceId) ?? null;
    const finding = proposal
      ? this.db.website_findings.find((f) => f.id === proposal.finding_id && f.workspace_id === workspaceId) ?? null
      : null;
    return { proposal: proposal ? { ...proposal } : null, finding: finding ? { ...finding } : null };
  }

  /**
   * Record a fix decision. The approving user, the proposal version and the
   * proposal hash always come from the session and the stored proposal, never
   * from the request body. Mirrors the fix_approval_before/after triggers.
   */
  private async insertFixApproval(input: Record<string, unknown>): Promise<FixApproval> {
    const session = this.sessionRow();
    if (!session) throw new RepoError('Sign in to continue.');
    if (session.role === 'viewer') throw new RepoError('Your role cannot decide a fix proposal.');
    const ws = session.workspace.id;
    const proposal = this.db.fix_proposals.find(
      (p) => p.id === String(input.proposal_id ?? '') && p.workspace_id === ws,
    );
    if (!proposal) throw new RepoError('Proposal not found in this workspace.');
    const finding = this.db.website_findings.find((f) => f.id === proposal.finding_id && f.workspace_id === ws);
    if (!finding) throw new RepoError('Finding not found for this proposal.');
    if (SERVER_PROPOSAL_STATUSES.includes(proposal.status)) {
      throw new RepoError('This proposal was already executed or verified and cannot be decided again.');
    }
    const decision = String(input.approval_status ?? '');
    if (!['approved', 'rejected', 'saved', 'edited'].includes(decision)) {
      throw new RepoError('Choose approve, reject, save or edit.');
    }
    const hash = await proposalHash(proposal);
    if (!proposal.content_hash || proposal.content_hash !== hash) {
      throw new RepoError('Proposal integrity check failed. Reload the proposal before you decide.');
    }
    if (decision === 'approved') {
      const blockers = proposalApprovalBlockers(finding, proposal);
      if (blockers.length > 0) throw new RepoError(blockers[0]);
    }
    const now = this.nowIso();
    const approval: FixApproval = {
      id: newId('fap'),
      workspace_id: ws,
      proposal_id: proposal.id,
      finding_id: finding.id,
      approving_user_id: session.user.id,
      approving_user_email: session.user.email,
      approval_status: decision as FixApprovalStatus,
      decision_note: String(input.decision_note ?? input.note ?? '').slice(0, 2000),
      proposal_version: proposal.version,
      proposal_hash: hash,
      approval_expires_at: approvalExpiry(this.clock()),
      original_proposal: { ...proposal.initial_proposal },
      final_proposal: proposalSnapshot({ ...proposal, content_hash: hash }),
      created_at: now,
      decided_at: now,
    };
    this.db.fix_approvals.push(approval);
    if (decision === 'approved') {
      this.updateRaw('fix_proposals', proposal.id, {
        status: 'approved',
        approved_by: session.user.id,
        approved_by_email: session.user.email,
        approved_at: now,
        approved_hash: hash,
        approved_version: proposal.version,
        final_approved_content: proposal.proposed_content,
        updated_at: now,
      });
      this.updateRaw('website_findings', finding.id, { status: 'approved', updated_at: now });
    } else if (decision === 'rejected') {
      this.updateRaw('fix_proposals', proposal.id, { status: 'rejected', updated_at: now });
      this.updateRaw('website_findings', finding.id, { status: 'rejected', updated_at: now });
    } else if (decision === 'saved') {
      this.updateRaw('fix_proposals', proposal.id, { status: 'awaiting_approval', updated_at: now });
      this.updateRaw('website_findings', finding.id, { status: 'awaiting_approval', updated_at: now });
    } else {
      this.updateRaw('fix_proposals', proposal.id, {
        status: 'preview_ready',
        approved_by: null,
        approved_by_email: null,
        approved_at: null,
        approved_hash: null,
        approved_version: null,
        final_approved_content: null,
        updated_at: now,
      });
      this.updateRaw('website_findings', finding.id, { status: 'preview_ready', updated_at: now });
    }
    this.save();
    return { ...approval };
  }

  async auditWebsite(websiteUrl: string, timeoutMs = 15_000): Promise<WebsiteAuditResult> {
    this.requireWrite();
    const base = typeof window !== 'undefined' ? window.location.origin : '';
    let response: Response;
    try {
      response = await fetch(`${base}/api/website-audit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: websiteUrl, timeout_ms: timeoutMs }),
      });
    } catch (error) {
      throw new RepoError(
        `AIRE could not reach the page reader. ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const payload = (await response.json().catch(() => null)) as (WebsiteAuditResult & { error?: string }) | null;
    if (!response.ok || !payload || !Array.isArray(payload.findings)) {
      throw new RepoError(payload?.error ?? 'The page reader did not return an audit result.');
    }
    return payload;
  }

  async readFixPage(url: string, timeoutMs = 15_000): Promise<PublicPageRead> {
    this.requireWrite();
    const base = typeof window !== 'undefined' ? window.location.origin : '';
    const failed = (error: string, status = 0): PublicPageRead => ({
      url,
      finalUrl: url,
      status,
      ok: false,
      html: '',
      contentType: '',
      bytes: 0,
      durationMs: 0,
      error,
    });
    try {
      const response = await fetch(`${base}/api/website-audit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, timeout_ms: timeoutMs, mode: 'page' }),
      });
      const payload = (await response.json().catch(() => null)) as (PublicPageRead & { error?: string }) | null;
      if (payload && typeof payload.ok === 'boolean') return payload;
      return failed(payload?.error ?? `AIRE could not read the live page (HTTP ${response.status}).`, response.status);
    } catch (error) {
      return failed(error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * Local mode follows the same gate as the Supabase workflow. It never writes
   * to a live website: direct operations are blocked with a reason, and the
   * owner applies the patch before running verification.
   */
  async runFixAction(input: FixActionInput): Promise<FixActionOutcome> {
    const session = this.sessionRow();
    if (!session) throw new RepoError('Sign in to continue.');
    const actor = { id: session.user.id, email: session.user.email, role: session.role };
    const ws = session.workspace.id;
    const proposal = this.db.fix_proposals.find((p) => p.id === input.proposalId && p.workspace_id === ws);
    const finding = proposal
      ? this.db.website_findings.find((f) => f.id === proposal.finding_id && f.workspace_id === ws)
      : undefined;
    const platform: WebsiteAdapterId = input.platform && isAdapterId(input.platform) ? input.platform : 'react_vite';
    if (!proposal || !finding) {
      return this.fixOutcome(null, null, false, 'Proposal not found in this workspace.', 404, null, null, null);
    }
    const state = () => this.reloadFix(ws, proposal.id);
    const idempotencyKey =
      input.idempotencyKey && input.idempotencyKey.trim() ? input.idempotencyKey.trim().slice(0, 200) : null;

    // Duplicate request: return the first result and do not run the action again.
    if (idempotencyKey) {
      const existing = this.db.fix_execution_logs.find(
        (l) => l.workspace_id === ws && l.idempotency_key === idempotencyKey,
      );
      if (existing) {
        const current = state();
        if (existing.proposal_id !== proposal.id || existing.action !== input.action) {
          return this.fixOutcome(
            current.proposal,
            current.finding,
            false,
            'This idempotency key was used for a different request.',
            409,
            null,
            null,
            null,
          );
        }
        const pub = existing.detail.publication_id
          ? this.db.fix_publications.find((p) => p.id === existing.detail.publication_id) ?? null
          : null;
        const run = existing.detail.verification_run_id
          ? this.db.verification_runs.find((v) => v.id === existing.detail.verification_run_id) ?? null
          : null;
        const ok = existing.status === 'succeeded';
        const message = String(
          existing.detail.message ?? (ok ? 'This request already completed.' : existing.error ?? 'This request was blocked.'),
        );
        return this.fixOutcome(
          current.proposal,
          current.finding,
          ok,
          message,
          existing.status === 'blocked' ? 409 : 200,
          { ...existing },
          pub ? { ...pub } : null,
          run ? { ...run } : null,
        );
      }
    }

    const writeLog = (
      status: FixExecutionStatus,
      detail: Record<string, unknown>,
      error: string | null,
    ): FixExecutionLog => {
      const row: FixExecutionLog = {
        id: newId('flog'),
        workspace_id: ws,
        proposal_id: proposal.id,
        finding_id: finding.id,
        adapter: platform,
        action: input.action,
        status,
        authorized_by: actor.id,
        authorized_by_email: actor.email,
        idempotency_key: idempotencyKey,
        detail,
        error,
        created_at: this.nowIso(),
      };
      this.db.fix_execution_logs.push(row);
      this.save();
      return { ...row };
    };

    const blocked = async (message: string, status: number, detail: Record<string, unknown> = {}) => {
      const log = writeLog('blocked', { ...detail, message }, message);
      await this.log(`fix.${input.action}_blocked`, 'fix_proposal', proposal.id, {
        action: input.action,
        reason: message,
        adapter: platform,
      });
      const current = state();
      return this.fixOutcome(current.proposal, current.finding, false, message, status, log, null, null);
    };

    const integration = input.integrationId
      ? this.db.integrations.find((i) => i.id === input.integrationId && i.workspace_id === ws)
      : undefined;
    const connection = integration
      ? {
          provider: integration.provider,
          auth_type: integration.auth_type,
          has_credential: this.db.credentials.some((c) => c.integration_id === integration.id),
          status: integration.status,
        }
      : null;
    const approval =
      [...this.db.fix_approvals]
        .filter((a) => a.proposal_id === proposal.id && a.approval_status === 'approved')
        .sort((a, b) => (a.decided_at < b.decided_at ? 1 : -1))[0] ?? null;
    const publication = this.db.fix_publications.find((p) => p.proposal_id === proposal.id) ?? null;

    const lockKey =
      input.action === 'publish'
        ? `${ws}:publish`
        : input.action === 'apply'
          ? `${ws}:apply:${proposal.id}`
          : null;
    if (lockKey) {
      if (this.actionLocks.has(lockKey)) {
        return blocked('Another publication or apply request is already in progress for this workspace.', 409, {
          lock: lockKey,
        });
      }
      this.actionLocks.add(lockKey);
    }

    try {
      if (input.action === 'verify') {
        const gate = evaluateFixActionGate({
          action: 'verify',
          role: actor.role,
          confirm: false,
          adapter: platform,
          connection,
          serverWriteAvailable: false,
          proposal,
          approval,
          publication,
          now: this.clock(),
        });
        if (!gate.allowed) return blocked(gate.reason, gate.status);
        const live = await this.readFixPage(finding.page_url);
        const result = evaluateFixVerification(finding, proposal, live);
        const now = this.nowIso();
        const checkedUrl = live.finalUrl || live.url || finding.page_url;
        const run: VerificationRun = {
          id: newId('vrun'),
          workspace_id: ws,
          finding_id: finding.id,
          proposal_id: proposal.id,
          execution_log_id: null,
          checked_url: checkedUrl,
          status: result.status,
          evidence: result.evidence,
          checks: result.checks,
          verified_at: now,
          created_by: actor.email,
        };
        this.db.verification_runs.push(run);
        this.save();
        const message =
          result.status === 'passed'
            ? 'Verification passed: the live page matches the proposal checks.'
            : result.status === 'failed'
              ? 'Verification failed: the live page does not match the proposal checks.'
              : 'Verification is inconclusive: no rule could be evaluated on the live page.';
        const log = writeLog(
          'succeeded',
          {
            verification_status: result.status,
            verification_run_id: run.id,
            checked_url: checkedUrl,
            message,
            evidence: result.evidence,
          },
          null,
        );
        this.updateRaw('verification_runs', run.id, { execution_log_id: log.id });
        if (result.status === 'passed') {
          this.updateRaw('fix_proposals', proposal.id, { status: 'verified', updated_at: now });
          this.updateRaw('website_findings', finding.id, { status: 'verified', updated_at: now });
        } else if (result.status === 'failed') {
          this.updateRaw('fix_proposals', proposal.id, { status: 'failed', updated_at: now });
          this.updateRaw('website_findings', finding.id, { status: 'failed', updated_at: now });
        }
        await this.log(
          result.status === 'passed'
            ? 'fix.verified'
            : result.status === 'failed'
              ? 'fix.verification_failed'
              : 'fix.verification_inconclusive',
          'fix_proposal',
          proposal.id,
          {
            verification_run_id: run.id,
            status: result.status,
            checked_url: checkedUrl,
            checks_total: result.checks.length,
            checks_failed: result.checks.filter((check) => !check.passed).length,
          },
        );
        const current = state();
        const storedRun = this.db.verification_runs.find((v) => v.id === run.id) ?? run;
        return this.fixOutcome(
          current.proposal,
          current.finding,
          result.status === 'passed',
          message,
          200,
          log,
          null,
          { ...storedRun },
        );
      }

      if (input.action === 'publish') {
        // A publish must confirm the page did not change. This read also
        // holds the publication lock across a real async step.
        const live = await this.readFixPage(finding.page_url);
        const fresh = checkPageFreshness(finding, live);
        if (!fresh.fresh) {
          return blocked(fresh.reason ?? 'The live page changed since the audit.', 409, { freshness: fresh });
        }
      }

      const gate = evaluateFixActionGate({
        action: input.action,
        role: actor.role,
        confirm: input.confirm === true,
        adapter: platform,
        connection,
        serverWriteAvailable: false,
        proposal,
        approval,
        publication,
        now: this.clock(),
      });
      if (!gate.allowed) return blocked(gate.reason, gate.status, { gate: true });

      // Local mode never writes to a live website, even for a supported adapter.
      return blocked(
        'Local mode has no server-side website connection, so AIRE did not write to the site. Use the patch and owner instructions, then run Rescan & verify.',
        409,
      );
    } finally {
      if (lockKey) this.actionLocks.delete(lockKey);
    }
  }

  /* --------------------------- sandbox ----------------------------- */

  async seedSandbox(): Promise<void> {
    this.requireWrite();
    const ws = this.ws();
    const business = await this.insert('businesses', {
      workspace_id: ws,
      created_by: (await this.currentActor()).id,
      name: 'Northwind Travel (sandbox)',
      description:
        'Sandbox workspace with simulated supplier systems. Safe to change or archive.',
      industry: 'travel',
      business_type: 'Tour operator',
      objectives: ['Confirm every booking', 'Reduce supplier mismatches'],
      status: 'active',
      template_slug: 'travel',
    });
    const template = TEMPLATE_BY_SLUG.travel;
    await this.insert('business_configurations', {
      business_id: business.id,
      enabled_modules: template.modules,
      settings: { currency: 'EUR', timezone: 'Europe/Lisbon', sandbox: true },
    });

    const bookingSystem = await this.insert('simulated_systems', {
      workspace_id: ws,
      business_id: business.id,
      name: 'Booking engine (simulated)',
      module: 'bookings',
      behaviour: 'healthy',
      latency_ms: 120,
    });
    const ledgerSystem = await this.insert('simulated_systems', {
      workspace_id: ws,
      business_id: business.id,
      name: 'Payment ledger (simulated)',
      module: 'billing',
      behaviour: 'server_error',
      latency_ms: 90,
    });

    const bookingIntegration = await this.insert('integrations', {
      workspace_id: ws,
      business_id: business.id,
      name: 'Booking engine (simulated)',
      provider: 'aire-sandbox',
      kind: 'rest',
      base_url: 'https://sandbox.aire.local/bookings',
      auth_type: 'bearer',
      auth_config: { header_name: 'Authorization' },
      mapping: [
        { source: 'booking_id', target: 'reference', transform: 'trim' },
        { source: 'traveller.email', target: 'customer_email', transform: 'lower' },
        { source: 'total', target: 'total', transform: 'number' },
      ],
      expected_schema: [{ name: 'status', type: 'string' }],
      timeout_ms: 5000,
      status: 'untested',
      last_tested_at: null,
      last_error: null,
      id: bookingSystem.id,
    });
    // The simulated system keeps the integration id so the same connector
    // resolution works in both modes.
    await this.insert('integrations', {
      workspace_id: ws,
      business_id: business.id,
      name: 'Payment ledger (simulated)',
      provider: 'aire-sandbox',
      kind: 'rest',
      base_url: 'https://sandbox.aire.local/ledger',
      auth_type: 'api_key',
      auth_config: { header_name: 'X-Api-Key' },
      mapping: [
        { source: 'invoice_id', target: 'reference', transform: 'trim' },
        { source: 'amount', target: 'total', transform: 'number' },
      ],
      expected_schema: [{ name: 'status', type: 'string' }],
      timeout_ms: 5000,
      status: 'untested',
      last_tested_at: null,
      last_error: null,
      id: ledgerSystem.id,
    });

    const bookingWorkflow = await this.insert('workflows', {
      workspace_id: ws,
      business_id: business.id,
      name: 'Booking created → supplier confirmation',
      description: 'Confirm a traveller booking with the supplier, then notify the traveller.',
      trigger_type: 'manual',
      trigger_event: 'booking.created',
      status: 'active',
      retry_max_attempts: 3,
      retry_backoff_seconds: 30,
    });
    const trigger = await this.insert('workflow_nodes', {
      workflow_id: bookingWorkflow.id,
      type: 'trigger',
      name: 'Booking received',
      config: { event: 'booking.created' },
      position: { x: 40, y: 80 },
      next: null,
      id: newId('nod'),
    });
    const condition = await this.insert('workflow_nodes', {
      workflow_id: bookingWorkflow.id,
      type: 'condition',
      name: 'Travellers > 0',
      config: { field: 'payload.travellers', operator: 'gt', value: '0', onTrue: null, onFalse: null },
      position: { x: 300, y: 80 },
      next: null,
    });
    const confirm = await this.insert('workflow_nodes', {
      workflow_id: bookingWorkflow.id,
      type: 'action',
      name: 'Confirm booking with supplier',
      config: {
        system_id: bookingIntegration.id,
        action: 'create_booking',
        mapping: [
          { source: 'booking_id', target: 'reference' },
          { source: 'traveller.email', target: 'customer_email' },
          { source: 'total', target: 'total', transform: 'number' },
          { source: 'travellers', target: 'quantity', transform: 'number' },
        ],
      },
      position: { x: 560, y: 80 },
      next: null,
    });
    const notify = await this.insert('workflow_nodes', {
      workflow_id: bookingWorkflow.id,
      type: 'webhook',
      name: 'Notify traveller',
      config: {
        integration_id: bookingIntegration.id,
        path: '/notifications',
        event: 'booking.confirmed',
      },
      position: { x: 820, y: 80 },
      next: null,
    });
    await this.update('workflow_nodes', trigger.id, { next: condition.id });
    await this.update('workflow_nodes', condition.id, {
      config: { ...condition.config, onTrue: confirm.id, onFalse: notify.id },
    });
    await this.update('workflow_nodes', confirm.id, { next: notify.id });

    const paymentWorkflow = await this.insert('workflows', {
      workspace_id: ws,
      business_id: business.id,
      name: 'Payment received → ledger entry',
      description:
        'Record a payment in the ledger. The simulated ledger rejects the write, so this workflow fails on purpose and opens an incident.',
      trigger_type: 'manual',
      trigger_event: 'payment.succeeded',
      status: 'active',
      retry_max_attempts: 2,
      retry_backoff_seconds: 30,
    });
    const payTrigger = await this.insert('workflow_nodes', {
      workflow_id: paymentWorkflow.id,
      type: 'trigger',
      name: 'Payment received',
      config: { event: 'payment.succeeded' },
      position: { x: 40, y: 80 },
      next: null,
    });
    const recordPayment = await this.insert('workflow_nodes', {
      workflow_id: paymentWorkflow.id,
      type: 'action',
      name: 'Write payment to ledger',
      config: {
        system_id: ledgerSystem.id,
        action: 'create_payment',
        mapping: [
          { source: 'invoice_id', target: 'reference' },
          { source: 'amount', target: 'total', transform: 'number' },
          { source: 'status', target: 'status' },
        ],
      },
      position: { x: 320, y: 80 },
      next: null,
    });
    await this.update('workflow_nodes', payTrigger.id, { next: recordPayment.id });

    await this.log('sandbox.seeded', 'business', business.id, {
      integrations: [bookingIntegration.id, ledgerSystem.id],
      workflows: [bookingWorkflow.id, paymentWorkflow.id],
    });
    await this.notify(
      'Sandbox ready',
      'Northwind Travel (sandbox) was created with two simulated systems and two workflows.',
      'success',
    );
  }
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
