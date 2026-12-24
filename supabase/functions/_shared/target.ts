import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { validateSchema } from './engine.ts';
import type {
  ApiCallRequest,
  ApiCallResult,
  AuthoritativeRecord,
  Integration,
  SimBehaviour,
  SimulatedRecord,
} from './types.ts';
import { decryptSecret } from './crypto.ts';

function kindForAction(action: string): SimulatedRecord['kind'] {
  if (/booking/i.test(action)) return 'booking';
  if (/invoice/i.test(action)) return 'invoice';
  if (/payment/i.test(action)) return 'payment';
  if (/inventory|stock/i.test(action)) return 'inventory';
  if (/customer/i.test(action)) return 'customer';
  return 'order';
}

/**
 * Simulated test doubles. They persist records so the verification engine can
 * compare the expected business outcome with the stored one. Every response is
 * marked `simulated: true`.
 */
async function simulate(
  admin: SupabaseClient,
  system: {
    id: string;
    business_id: string;
    name: string;
    behaviour: SimBehaviour;
    latency_ms: number;
  },
  request: ApiCallRequest,
  timeoutMs: number,
): Promise<ApiCallResult> {
  const latency = system.latency_ms;
  if (system.behaviour === 'timeout') {
    return {
      status: 0,
      ok: false,
      durationMs: Math.max(latency, timeoutMs + 250),
      body: null,
      error: `Upstream timeout after ${timeoutMs} ms`,
      simulated: true,
    };
  }
  if (system.behaviour === 'auth_error') {
    return { status: 401, ok: false, durationMs: latency, body: { error: 'invalid_token' }, simulated: true };
  }
  if (system.behaviour === 'server_error') {
    return { status: 503, ok: false, durationMs: latency, body: { error: 'upstream_unavailable' }, simulated: true };
  }
  if (system.behaviour === 'schema_mismatch') {
    return { status: 200, ok: true, durationMs: latency, body: { accepted: true }, simulated: true };
  }
  if (system.behaviour === 'duplicate' && request.method !== 'GET') {
    return {
      status: 409,
      ok: false,
      durationMs: latency,
      body: { error: 'duplicate_reference' },
      simulated: true,
    };
  }
  if (request.method === 'GET' || request.path === '/__recover') {
    return {
      status: 200,
      ok: true,
      durationMs: latency,
      body: { status: 'ok', service: system.name },
      simulated: true,
    };
  }
  if (request.path === '/__test') {
    return {
      status: 200,
      ok: true,
      durationMs: latency,
      body: { status: 'ok', reference: `SYS-${system.id.slice(0, 4)}` },
      simulated: true,
    };
  }

  const body = (request.body ?? {}) as Record<string, unknown>;
  const payload = (body.payload ?? {}) as Record<string, unknown>;
  const action = String(body.action ?? request.path.replace('/', ''));
  if (/notification/i.test(action)) {
    return { status: 200, ok: true, durationMs: latency, body: { status: 'sent' }, simulated: true };
  }
  const kind = kindForAction(action);
  const reference =
    String(payload.reference ?? payload.order_id ?? payload.booking_id ?? payload.invoice_id ?? '') ||
    `${kind.slice(0, 3).toUpperCase()}-${Date.now().toString(36).toUpperCase()}`;
  const record = {
    system_id: system.id,
    business_id: system.business_id,
    kind,
    reference,
    payload: { ...payload, reference, status: payload.status ?? 'recorded' },
  };
  const { error } = await admin.from('simulated_records').insert(record);
  if (error) throw new Error(error.message);
  return {
    status: 201,
    ok: true,
    durationMs: latency,
    simulated: true,
    body: {
      ok: true,
      record: {
        kind,
        reference,
        total: payload.total,
        quantity: payload.quantity,
        status: payload.status ?? 'recorded',
      },
    },
  };
}

export interface TargetResolution {
  result: ApiCallResult;
  schemaIssues: string[];
  integration: Integration | null;
  simulated: boolean;
}

/** Route a call to a simulated system or to a real provider. */
export async function callTarget(
  admin: SupabaseClient,
  request: ApiCallRequest,
): Promise<TargetResolution> {
  const { data: integration } = await admin
    .from('integrations')
    .select('*')
    .eq('id', request.integrationId)
    .maybeSingle();

  if (!integration) {
    return {
      result: { status: 0, ok: false, durationMs: 0, body: null, error: 'Integration not found.', simulated: false },
      schemaIssues: [],
      integration: null,
      simulated: false,
    };
  }

  const { data: system } = await admin
    .from('simulated_systems')
    .select('*')
    .eq('id', request.integrationId)
    .maybeSingle();

  if (system) {
    const result = await simulate(admin, system, request, integration.timeout_ms ?? 10_000);
    return { result, schemaIssues: [], integration, simulated: true };
  }

  if (!integration.base_url) {
    return {
      result: {
        status: 0,
        ok: false,
        durationMs: 0,
        body: null,
        simulated: false,
        error: 'This integration has no endpoint configured.',
      },
      schemaIssues: [],
      integration,
      simulated: false,
    };
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    ...request.headers,
  };
  if (request.idempotencyKey) headers['Idempotency-Key'] = request.idempotencyKey;

  if (integration.auth_type !== 'none') {
    const { data: credential } = await admin
      .from('integration_credentials')
      .select('cipher, iv')
      .eq('integration_id', integration.id)
      .maybeSingle();
    if (!credential) {
      return {
        result: {
          status: 0,
          ok: false,
          durationMs: 0,
          body: null,
          simulated: false,
          error: 'No credential is stored for this integration.',
        },
        schemaIssues: [],
        integration,
        simulated: false,
      };
    }
    const secret = await decryptSecret(credential.cipher, credential.iv);
    const header = String(integration.auth_config?.header_name ?? 'Authorization');
    if (integration.auth_type === 'bearer') headers[header] = `Bearer ${secret}`;
    else if (integration.auth_type === 'api_key') headers[header] = secret;
    else {
      const [username, ...rest] = secret.split(':');
      headers[header] = `Basic ${btoa(`${username}:${rest.join(':')}`)}`;
    }
  }

  const url = `${integration.base_url.replace(/\/$/, '')}${request.path.startsWith('/') ? request.path : `/${request.path}`}`;
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), integration.timeout_ms ?? 10_000);
  try {
    const response = await fetch(url, {
      method: request.method,
      headers,
      body: request.method === 'GET' ? undefined : JSON.stringify(request.body ?? {}),
      signal: controller.signal,
    });
    const durationMs = Date.now() - started;
    const text = await response.text();
    let body: unknown = text;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    const schemaIssues = validateSchema(body, integration.expected_schema ?? []);
    return {
      result: { status: response.status, ok: response.ok, durationMs, body, simulated: false },
      schemaIssues,
      integration,
      simulated: false,
    };
  } catch (error) {
    const durationMs = Date.now() - started;
    const aborted = error instanceof Error && /abort/i.test(error.message);
    return {
      result: {
        status: 0,
        ok: false,
        durationMs,
        body: null,
        simulated: false,
        error: aborted
          ? `Upstream timeout after ${integration.timeout_ms} ms`
          : error instanceof Error
            ? error.message
            : String(error),
      },
      schemaIssues: [],
      integration,
      simulated: false,
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Read the authoritative business record. Simulated records come first. */
export async function lookupRecord(
  admin: SupabaseClient,
  businessId: string,
  reference: string,
  systemId?: string | null,
): Promise<AuthoritativeRecord | null> {
  const { data: records } = await admin
    .from('simulated_records')
    .select('*')
    .eq('business_id', businessId)
    .eq('reference', reference);
  if (records && records.length > 1) return null; // duplicate: not authoritative
  if (records && records.length === 1) {
    const record = records[0];
    return {
      reference: record.reference,
      total: record.payload?.total === undefined ? undefined : Number(record.payload.total),
      quantity: record.payload?.quantity === undefined ? undefined : Number(record.payload.quantity),
      status: record.payload?.status === undefined ? undefined : String(record.payload.status),
      raw: record.payload,
      source: 'simulated',
    };
  }

  if (systemId) {
    const { data: integration } = await admin
      .from('integrations')
      .select('id, base_url')
      .eq('id', systemId)
      .maybeSingle();
    if (integration?.base_url) {
      const { result } = await callTarget(admin, {
        integrationId: integration.id,
        method: 'GET',
        path: `/records/${encodeURIComponent(reference)}`,
      });
      const body = result.body as Record<string, unknown> | null;
      if (result.ok && body && (body.reference === reference || body.id === reference)) {
        return {
          reference: String(body.reference ?? body.id),
          total: body.total === undefined ? undefined : Number(body.total),
          quantity: body.quantity === undefined ? undefined : Number(body.quantity),
          status: body.status === undefined ? undefined : String(body.status),
          raw: body,
          source: 'integration',
        };
      }
    }
  }
  return null;
}
