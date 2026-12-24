import type { PublicPageRead, SiteScanResult } from '@shared/siteScan';
import type { WebsiteAuditResult } from '@shared/fixes';
import type {
  ApiCallRequest,
  ApiCallResult,
  Approval,
  AuditLog,
  Business,
  BusinessConfiguration,
  FixAction,
  FixApproval,
  FixExecutionLog,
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

export interface TableMap {
  workspaces: Workspace;
  memberships: Membership;
  businesses: Business;
  business_configurations: BusinessConfiguration;
  integrations: Integration;
  workflows: Workflow;
  workflow_nodes: WorkflowNode;
  workflow_executions: WorkflowExecution;
  incidents: Incident;
  recovery_actions: RecoveryAction;
  approvals: Approval;
  verifications: VerificationRecord;
  audit_logs: AuditLog;
  notifications: Notification;
  simulated_systems: SimulatedSystem;
  simulated_records: SimulatedRecord;
  site_findings: SiteFinding;
  website_audits: WebsiteAudit;
  website_findings: WebsiteFinding;
  fix_proposals: FixProposal;
  fix_approvals: FixApproval;
  fix_execution_logs: FixExecutionLog;
  fix_publications: FixPublication;
  verification_runs: VerificationRun;
}

export type TableName = keyof TableMap;

export interface Session {
  user: Profile;
  workspace: Workspace;
  role: Role;
}

export interface IntegrationTestResult {
  ok: boolean;
  status: number;
  durationMs: number;
  detail: string;
  checks: { name: string; passed: boolean; detail?: string }[];
  simulated: boolean;
  /** Set when a public website was checked from the browser instead of a server. */
  mode?: 'browser_reachability';
}

export interface RecoveryRunResult {
  ok: boolean;
  status: number;
  detail: string;
  simulated: boolean;
}

export interface AuthoritativeRecord {
  reference: string;
  total?: number;
  status?: string;
  quantity?: number;
  raw: Record<string, unknown>;
  source: 'simulated' | 'integration';
}

export interface FixActionInput {
  proposalId: string;
  action: FixAction;
  platform?: WebsiteAdapterId;
  integrationId?: string | null;
  note?: string;
  confirm?: boolean;
  /** Client request key. A repeated key returns the first result, not a second run. */
  idempotencyKey?: string;
}

export interface FixActionOutcome {
  ok: boolean;
  message: string;
  status: number;
  executionLog: FixExecutionLog | null;
  publication: FixPublication | null;
  verificationRun: VerificationRun | null;
  proposal: FixProposal | null;
  finding: WebsiteFinding | null;
}

export type RepoMode = 'local' | 'supabase';

export interface Repo {
  mode: RepoMode;
  auth: {
    getSession(): Promise<Session | null>;
    signUp(email: string, password: string, fullName: string): Promise<{ needsConfirmation: boolean }>;
    signIn(email: string, password: string): Promise<void>;
    signOut(): Promise<void>;
    resetPassword(email: string): Promise<string>;
    updatePassword(password: string): Promise<void>;
    startLocalDemo(): Promise<void>;
  };
  list<K extends TableName>(
    table: K,
    filter?: Partial<TableMap[K]>,
    order?: { column: string; ascending?: boolean },
  ): Promise<TableMap[K][]>;
  get<K extends TableName>(table: K, id: string): Promise<TableMap[K] | null>;
  insert<K extends TableName>(table: K, row: object): Promise<TableMap[K]>;
  update<K extends TableName>(table: K, id: string, patch: object): Promise<TableMap[K]>;
  remove(table: TableName, id: string): Promise<void>;
  count(table: TableName, filter?: Record<string, unknown>): Promise<number>;
  log(action: string, resourceType: string, resourceId: string, detail?: Record<string, unknown>): Promise<void>;
  notify(title: string, body: string, kind: Notification['kind']): Promise<void>;
  currentActor(): Promise<{ id: string; email: string; role: Role }>;
  /** Sensitive runtime operations. In Supabase mode these run in Edge Functions. */
  saveIntegrationSecret(integrationId: string, secret: string): Promise<void>;
  testIntegration(integrationId: string): Promise<IntegrationTestResult>;
  /** Read the live page from the server and return the problems the checks found. */
  scanWebsite(url: string, timeoutMs?: number): Promise<SiteScanResult>;
  callIntegration(request: ApiCallRequest): Promise<ApiCallResult>;
  runWorkflow(
    workflowId: string,
    triggerSource: string,
    payload: Record<string, unknown>,
  ): Promise<WorkflowExecution>;
  executeRecovery(incident: Incident, plan: RecoveryPlan, integration: Integration | null): Promise<RecoveryRunResult>;
  probeRecord(incident: Incident): Promise<AuthoritativeRecord | null>;
  seedSandbox(): Promise<void>;
  /** Read a public website on the server and return fix findings grounded in the HTML. */
  auditWebsite(websiteUrl: string, timeoutMs?: number): Promise<WebsiteAuditResult>;
  /** Read a public page through the server. Used to recheck findings before editing. */
  readFixPage(url: string, timeoutMs?: number): Promise<PublicPageRead>;
  /** Apply, preview, approve publication, publish or verify an approved fix. */
  runFixAction(input: FixActionInput): Promise<FixActionOutcome>;
  listMembers(): Promise<Membership[]>;
  inviteMember(email: string, role: Role): Promise<Membership>;
  removeMember(id: string): Promise<void>;
  changeMemberRole(id: string, role: Role): Promise<void>;
}

export class RepoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RepoError';
  }
}

export const canWrite = (role: Role | null): boolean =>
  role === 'owner' || role === 'admin' || role === 'operator';

export const canAdmin = (role: Role | null): boolean => role === 'owner' || role === 'admin';

export const canApprove = (role: Role | null): boolean => canAdmin(role) || role === 'operator';
