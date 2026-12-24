/**
 * AIRE shared domain types.
 * Used by the React client and by the Supabase Edge Functions, so the rules
 * that decide whether a business operation succeeded stay in one place.
 */

export type Role = 'owner' | 'admin' | 'operator' | 'viewer';

export type Industry =
  | 'ecommerce'
  | 'retail'
  | 'travel'
  | 'services'
  | 'saas'
  | 'logistics'
  | 'education'
  | 'custom';

export type ModuleKey =
  | 'customers'
  | 'products'
  | 'orders'
  | 'billing'
  | 'inventory'
  | 'bookings'
  | 'notifications'
  | 'settings';

export type BusinessStatus = 'draft' | 'active' | 'paused' | 'archived';
export type IntegrationKind = 'rest' | 'webhook' | 'custom';
export type AuthType = 'none' | 'bearer' | 'api_key' | 'basic';
export type IntegrationStatus = 'untested' | 'connected' | 'error' | 'disabled';
export type WorkflowStatus = 'draft' | 'active' | 'paused';
export type IncidentStatus = 'open' | 'diagnosed' | 'awaiting_approval' | 'recovering' | 'resolved' | 'failed';
export type Severity = 'low' | 'medium' | 'high' | 'critical';
export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH';
export type FailureCategory =
  | 'api_error'
  | 'timeout'
  | 'schema_mismatch'
  | 'duplicate_transaction'
  | 'not_found'
  | 'authorization'
  | 'rate_limit'
  | 'verification_failed';

export type RecoveryStrategy =
  | 'retry_with_idempotency'
  | 'wait_and_retry'
  | 'refresh_credentials'
  | 'resend_payload'
  | 'reconcile_state'
  | 'void_and_recreate'
  | 'manual_review';

export type NodeType = 'trigger' | 'condition' | 'action' | 'api_request' | 'webhook' | 'delay';

export type SimBehaviour = 'healthy' | 'server_error' | 'timeout' | 'schema_mismatch' | 'duplicate' | 'auth_error';

export interface Profile {
  id: string;
  email: string;
  full_name: string;
  created_at: string;
}

export interface Workspace {
  id: string;
  name: string;
  slug: string;
  owner_id: string;
  created_at: string;
}

export interface Membership {
  id: string;
  workspace_id: string;
  /** Null while an invitation is pending. */
  user_id: string | null;
  email: string;
  role: Role;
  created_at: string;
}

export interface Business {
  id: string;
  workspace_id: string;
  created_by: string;
  name: string;
  description: string;
  industry: Industry;
  business_type: string;
  objectives: string[];
  status: BusinessStatus;
  template_slug: string | null;
  created_at: string;
  updated_at: string;
}

export interface TemplateIntegrationSuggestion {
  name: string;
  kind: IntegrationKind;
  description: string;
}

export interface TemplateWorkflowSuggestion {
  name: string;
  description: string;
  trigger: 'manual' | 'webhook' | 'schedule' | 'event';
}

export interface BusinessTemplate {
  slug: string;
  name: string;
  industry: Industry;
  description: string;
  modules: ModuleKey[];
  integrations: TemplateIntegrationSuggestion[];
  workflows: TemplateWorkflowSuggestion[];
  objectives: string[];
}

export interface BusinessConfiguration {
  id: string;
  business_id: string;
  enabled_modules: ModuleKey[];
  settings: Record<string, unknown>;
  updated_at: string;
}

export interface MappingRule {
  source: string;
  target: string;
  transform?: 'none' | 'trim' | 'number' | 'lower' | 'upper' | 'boolean';
}

export interface Integration {
  id: string;
  workspace_id: string;
  business_id: string;
  name: string;
  provider: string;
  kind: IntegrationKind;
  base_url: string;
  auth_type: AuthType;
  /** Non-secret auth settings only (header name, username, webhook secret hint). */
  auth_config: Record<string, string>;
  mapping: MappingRule[];
  expected_schema: SchemaField[];
  timeout_ms: number;
  status: IntegrationStatus;
  last_tested_at: string | null;
  last_error: string | null;
  created_at: string;
}

export interface SchemaField {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'object' | 'array';
  required?: boolean;
}

export interface Workflow {
  id: string;
  workspace_id: string;
  business_id: string;
  name: string;
  description: string;
  trigger_type: 'manual' | 'webhook' | 'schedule' | 'event';
  trigger_event: string;
  status: WorkflowStatus;
  retry_max_attempts: number;
  retry_backoff_seconds: number;
  created_at: string;
  updated_at: string;
}

export interface ConditionConfig {
  field: string;
  operator: 'eq' | 'neq' | 'gt' | 'lt' | 'contains' | 'exists';
  value: string;
  onTrue: string | null;
  onFalse: string | null;
}

export interface WorkflowNode {
  id: string;
  workflow_id: string;
  type: NodeType;
  name: string;
  config: Record<string, unknown>;
  position: { x: number; y: number };
  next: string | null;
}

export interface ExecutionStep {
  nodeId: string;
  nodeName: string;
  type: NodeType;
  status: 'success' | 'failed' | 'skipped';
  startedAt: string;
  finishedAt: string;
  output?: unknown;
  error?: string;
}

export interface WorkflowExecution {
  id: string;
  workflow_id: string;
  workspace_id: string;
  business_id: string;
  status: 'running' | 'success' | 'failed';
  trigger_source: string;
  started_at: string;
  finished_at: string | null;
  steps: ExecutionStep[];
  idempotency_key: string | null;
  error: string | null;
}

export interface Incident {
  id: string;
  workspace_id: string;
  business_id: string;
  integration_id: string | null;
  workflow_id: string | null;
  category: FailureCategory;
  severity: Severity;
  title: string;
  evidence: string[];
  diagnosis: Diagnosis | null;
  business_impact: string;
  status: IncidentStatus;
  risk: RiskLevel | null;
  affected_record: string | null;
  /** Structured context used by the reliability and verification engines. */
  context: {
    kind?: string;
    expected?: Record<string, unknown>;
    sensitivity?: 'low' | 'medium' | 'high';
    node_id?: string;
    system_id?: string;
    [key: string]: unknown;
  };
  attempts: number;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
}

export interface RecoveryAction {
  id: string;
  incident_id: string;
  workspace_id: string;
  strategy: RecoveryStrategy;
  status: 'planned' | 'blocked' | 'running' | 'succeeded' | 'failed';
  idempotency_key: string;
  plan: string[];
  risk: RiskLevel;
  result: string | null;
  created_at: string;
  executed_at: string | null;
}

export interface Approval {
  id: string;
  incident_id: string;
  recovery_action_id: string;
  workspace_id: string;
  requested_by: string;
  decided_by: string | null;
  decision: 'pending' | 'approved' | 'rejected';
  note: string;
  created_at: string;
  decided_at: string | null;
}

export interface VerificationCheck {
  name: string;
  expected: unknown;
  actual: unknown;
  passed: boolean;
  detail?: string;
}

export interface VerificationRecord {
  id: string;
  incident_id: string | null;
  execution_id: string | null;
  workspace_id: string;
  business_id: string;
  expected_outcome: string;
  actual_outcome: string;
  checks: VerificationCheck[];
  status: 'passed' | 'failed';
  verified_at: string;
}

export interface AuditLog {
  id: string;
  workspace_id: string;
  actor_id: string;
  actor_email: string;
  action: string;
  resource_type: string;
  resource_id: string;
  detail: Record<string, unknown>;
  created_at: string;
}

export interface Notification {
  id: string;
  workspace_id: string;
  user_id: string;
  title: string;
  body: string;
  kind: 'info' | 'warning' | 'error' | 'success';
  read: boolean;
  created_at: string;
}

export type SiteFindingStatus = 'open' | 'fixed' | 'ignored';

/**
 * A problem on a website. The server-side page reader writes the rows it finds;
 * a person can add rows for problems AIRE cannot see. AIRE keeps the status,
 * the owner and the audit record.
 */
export interface SiteFinding {
  id: string;
  workspace_id: string;
  business_id: string;
  integration_id: string | null;
  url: string;
  title: string;
  detail: string;
  severity: Severity;
  status: SiteFindingStatus;
  /** 'manual' when a person wrote it, 'scan' when the page reader found it. */
  source?: 'manual' | 'scan';
  /** Stable check id from the reader, used to avoid duplicates on a re-scan. */
  scan_key?: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  fixed_at: string | null;
}

export interface SimulatedSystem {
  id: string;
  workspace_id: string;
  business_id: string;
  name: string;
  module: ModuleKey;
  behaviour: SimBehaviour;
  latency_ms: number;
  created_at: string;
}

export interface SimulatedRecord {
  id: string;
  system_id: string;
  business_id: string;
  kind: 'order' | 'invoice' | 'payment' | 'inventory' | 'booking' | 'customer';
  reference: string;
  payload: Record<string, unknown>;
  created_at: string;
}

/* ------------------------------------------------------------------ */
/* Reliability engine contracts                                        */
/* ------------------------------------------------------------------ */

export interface ApiObservation {
  status?: number;
  ok: boolean;
  durationMs: number;
  error?: string;
  body?: unknown;
  method?: string;
  path?: string;
  idempotencyKey?: string;
}

export interface Finding {
  category: FailureCategory;
  severity: Severity;
  evidence: string[];
  retryable: boolean;
  detectedAt: string;
}

export interface Diagnosis {
  summary: string;
  cause: string;
  category: FailureCategory;
  confidence: number;
  evidence: string[];
  strategy: RecoveryStrategy;
  reversible: boolean;
  historicalMatches: number;
  matchedIncidentId?: string;
  affectedModule?: string;
}

export interface RecoveryPlan {
  strategy: RecoveryStrategy;
  description: string;
  steps: string[];
  maxAttempts: number;
  backoffSeconds: number;
  idempotencyKey: string;
  reversible: boolean;
}

export interface RiskAssessment {
  level: RiskLevel;
  score: number;
  reasons: string[];
}

export interface RecoveryDecision {
  mode: 'auto' | 'approval' | 'authorization';
  allowed: boolean;
  requiredRole: Role | null;
  reasons: string[];
}

export interface VerificationResult {
  status: 'passed' | 'failed';
  checks: VerificationCheck[];
  expectedOutcome: string;
  actualOutcome: string;
}

export interface ApiCallRequest {
  integrationId: string;
  method: string;
  path: string;
  body?: unknown;
  headers?: Record<string, string>;
  idempotencyKey?: string;
}

export interface ApiCallResult {
  status: number;
  ok: boolean;
  durationMs: number;
  body: unknown;
  error?: string;
  simulated: boolean;
}

export type ApiCaller = (request: ApiCallRequest) => Promise<ApiCallResult>;

export interface WorkflowRunResult {
  status: 'success' | 'failed';
  steps: ExecutionStep[];
  startedAt: string;
  finishedAt: string;
  error: string | null;
  output: Record<string, unknown>;
  calls: ApiObservation[];
}

/* ------------------------------------------------------------------ */
/* Website Fix Preview and Approval Workflow                           */
/* ------------------------------------------------------------------ */

export type FixSeverity = 'critical' | 'high' | 'medium' | 'low';
export type FixFindingStatus =
  | 'open'
  | 'preview_ready'
  | 'awaiting_approval'
  | 'approved'
  | 'rejected'
  | 'applied'
  | 'verified'
  | 'failed';
export type FixProposalStatus =
  | 'preview_ready'
  | 'saved'
  | 'awaiting_approval'
  | 'approved'
  | 'rejected'
  | 'applied'
  | 'preview_deployed'
  | 'publish_approved'
  | 'published'
  | 'verified'
  | 'failed';
export type FixRiskLevel = 'low' | 'medium' | 'high';
export type FixApprovalStatus = 'approved' | 'rejected' | 'saved' | 'edited';
export type WebsiteAdapterId = 'lovable' | 'react_vite' | 'wordpress';
export type FixAction = 'apply' | 'deploy_preview' | 'approve_publish' | 'publish' | 'verify';
export type FixExecutionStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'blocked';
export type FixPublicationStatus = 'preview_ready' | 'awaiting_final_approval' | 'approved' | 'published' | 'failed';
/** 'not_run' is never stored: it is what the UI shows before a run exists. */
export type FixVerificationStatus = 'passed' | 'failed' | 'inconclusive' | 'not_run';

/** A rule the live page must satisfy before a correction counts as verified. */
export type FixVerificationRule =
  | { type: 'absent'; text: string; label?: string }
  | { type: 'present'; text: string; label?: string }
  | { type: 'max_count'; text: string; max: number; label?: string }
  | { type: 'pattern_absent'; pattern: string; flags?: string; label?: string }
  | { type: 'pattern_present'; pattern: string; flags?: string; label?: string };

export interface FixVerification {
  rules: FixVerificationRule[];
}

export interface WebsiteAudit {
  id: string;
  workspace_id: string;
  business_id: string;
  integration_id: string | null;
  website_url: string;
  page_url: string;
  http_status: number;
  status: 'completed' | 'failed';
  page_title: string;
  /** SHA-256 of the visible page text at audit time. Detection of a changed page uses it. */
  page_hash: string;
  summary: Record<string, unknown>;
  created_by: string;
  created_by_email: string;
  created_at: string;
}

export interface WebsiteFinding {
  id: string;
  workspace_id: string;
  business_id: string;
  audit_id: string | null;
  integration_id: string | null;
  finding_code: string;
  website_url: string;
  page_url: string;
  title: string;
  description: string;
  severity: FixSeverity;
  status: FixFindingStatus;
  detected_at: string;
  /** SHA-256 of the visible page text when this finding was detected. */
  page_hash: string;
  original_content: string;
  recommended_correction: string;
  evidence: string[];
  context: Record<string, unknown>;
  source: 'audit' | 'manual';
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface FixProposal {
  id: string;
  workspace_id: string;
  finding_id: string;
  version: number;
  original_content: string;
  proposed_content: string;
  explanation: string;
  reason: string;
  expected_impact: string;
  risk_level: FixRiskLevel;
  requires_user_input: boolean;
  missing_info: string[];
  verification: FixVerification;
  /** First generated proposal snapshot. Never changed by an edit. */
  initial_proposal: Record<string, unknown>;
  /** SHA-256 of the proposal content and version. A change gives a new hash. */
  content_hash: string;
  status: FixProposalStatus;
  edited_by: string | null;
  edited_at: string | null;
  approved_by: string | null;
  approved_by_email: string | null;
  approved_at: string | null;
  /** Hash and version that the last approval covered. Null after an edit. */
  approved_hash: string | null;
  approved_version: number | null;
  final_approved_content: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface FixApproval {
  id: string;
  workspace_id: string;
  proposal_id: string;
  finding_id: string;
  approving_user_id: string | null;
  approving_user_email: string;
  approval_status: FixApprovalStatus;
  decision_note: string;
  /** Version and hash of the proposal at the moment of the decision. */
  proposal_version: number;
  proposal_hash: string;
  approval_expires_at: string;
  original_proposal: Record<string, unknown>;
  final_proposal: Record<string, unknown>;
  created_at: string;
  decided_at: string;
}

export interface FixExecutionLog {
  id: string;
  workspace_id: string;
  proposal_id: string;
  finding_id: string;
  adapter: WebsiteAdapterId | 'none';
  action: FixAction;
  status: FixExecutionStatus;
  authorized_by: string | null;
  authorized_by_email: string;
  /** Client request key. A repeated key returns the first result, not a second run. */
  idempotency_key: string | null;
  detail: Record<string, unknown>;
  error: string | null;
  created_at: string;
}

export interface FixPublication {
  id: string;
  workspace_id: string;
  proposal_id: string;
  finding_id: string;
  adapter: WebsiteAdapterId;
  preview_url: string | null;
  preview_evidence: Record<string, unknown>;
  status: FixPublicationStatus;
  /** Proposal version and hash that this publication is allowed to publish. */
  proposal_version: number;
  proposal_hash: string;
  publish_idempotency_key: string | null;
  final_approved_by: string | null;
  final_approved_by_email: string;
  final_approved_at: string | null;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface VerificationRun {
  id: string;
  workspace_id: string;
  finding_id: string;
  proposal_id: string;
  execution_log_id: string | null;
  checked_url: string;
  status: Exclude<FixVerificationStatus, 'not_run'>;
  evidence: Record<string, unknown>;
  checks: VerificationCheck[];
  verified_at: string;
  created_by: string;
}
