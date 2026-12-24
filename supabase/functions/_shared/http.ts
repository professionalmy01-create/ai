import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import {
  ConfigError,
  resolvePublishableKey,
  resolveSecretKey,
  resolveSupabaseUrl,
  type EnvSource,
} from './env.ts';

/** The function runtime environment. Values are read on each call. */
const readEnv: EnvSource = (name) => Deno.env.get(name);

export const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': Deno.env.get('AIRE_ALLOWED_ORIGIN') ?? '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type, x-aire-signature, x-aire-integration',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Vary': 'Origin',
};

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

export function preflight(req: Request): Response | null {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  return null;
}

/**
 * Service-role client. Never leaves the server.
 *
 * Reads SUPABASE_SECRET_KEYS (named JSON dictionary) first, then the singular
 * SUPABASE_SECRET_KEY, then the legacy SUPABASE_SERVICE_ROLE_KEY. The key value
 * is never logged and never put in an error message.
 */
export function adminClient(): SupabaseClient {
  const url = resolveSupabaseUrl(readEnv);
  const key = resolveSecretKey(readEnv);
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export interface CallerContext {
  userId: string;
  email: string;
  workspaceId: string;
  role: 'owner' | 'admin' | 'operator' | 'viewer';
  admin: SupabaseClient;
}

/**
 * Authenticate the request, then confirm workspace membership. A valid JWT
 * without membership is not authorization.
 */
export async function requireMember(
  req: Request,
  opts: { write?: boolean; workspaceId?: string } = {},
): Promise<CallerContext> {
  const url = resolveSupabaseUrl(readEnv);
  const anon = resolvePublishableKey(readEnv);
  const authorization = req.headers.get('Authorization');
  if (!authorization) throw new HttpError(401, 'Missing Authorization header.');

  const userClient = createClient(url, anon, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await userClient.auth.getUser();
  if (error || !data.user) throw new HttpError(401, 'Invalid or expired session.');

  const admin = adminClient();
  const { data: memberships, error: memberError } = await admin
    .from('memberships')
    .select('workspace_id, role')
    .eq('user_id', data.user.id)
    .order('created_at', { ascending: true });
  if (memberError) throw new HttpError(500, memberError.message);
  if (!memberships || memberships.length === 0) throw new HttpError(403, 'This account is not a member of a workspace.');

  const membership = opts.workspaceId
    ? memberships.find((m) => m.workspace_id === opts.workspaceId)
    : memberships[0];
  if (!membership) throw new HttpError(403, 'This account is not a member of that workspace.');

  const role = membership.role as CallerContext['role'];
  if (opts.write && role === 'viewer') {
    throw new HttpError(403, 'Viewers cannot change workspace data.');
  }
  if (opts.write && role === 'operator') {
    // Operators may write; membership changes are blocked by RLS.
  }

  return {
    userId: data.user.id,
    email: data.user.email ?? '',
    workspaceId: membership.workspace_id,
    role,
    admin,
  };
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function audit(
  admin: SupabaseClient,
  ctx: { userId: string; email: string; workspaceId: string },
  action: string,
  resourceType: string,
  resourceId: string,
  detail: Record<string, unknown> = {},
): Promise<void> {
  await admin.from('audit_logs').insert({
    workspace_id: ctx.workspaceId,
    actor_id: ctx.userId,
    actor_email: ctx.email,
    action,
    resource_type: resourceType,
    resource_id: resourceId,
    detail,
  });
}

export async function notify(
  admin: SupabaseClient,
  userId: string,
  workspaceId: string,
  title: string,
  body: string,
  kind: 'info' | 'warning' | 'error' | 'success',
): Promise<void> {
  await admin.from('notifications').insert({ user_id: userId, workspace_id: workspaceId, title, body, kind });
}

export function handleError(error: unknown): Response {
  if (error instanceof HttpError) return json({ error: error.message }, error.status);
  // ConfigError messages are written for the operator and hold no credential.
  if (error instanceof ConfigError) return json({ error: error.message }, 500);
  const message = error instanceof Error ? error.message : String(error);
  return json({ error: message }, 500);
}
