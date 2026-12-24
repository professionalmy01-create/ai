/**
 * Reads the Supabase server credentials from the Edge Function environment.
 *
 * Supabase injects named keys as JSON dictionaries:
 *   SUPABASE_SECRET_KEYS={"default":"sb_secret_..."}
 *   SUPABASE_PUBLISHABLE_KEYS={"default":"sb_publishable_..."}
 *
 * Older projects expose the plain strings SUPABASE_SERVICE_ROLE_KEY (secret)
 * and SUPABASE_ANON_KEY (publishable). Self-hosted setups may expose the
 * singular SUPABASE_SECRET_KEY / SUPABASE_PUBLISHABLE_KEY.
 *
 * This module is pure. It reads no global state and has no imports, so tests
 * pass their own environment. It never puts a key value in an error message.
 */

export type EnvSource = (name: string) => string | undefined;

/** A safe configuration error. The message never holds a credential. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

interface KeySpec {
  /** Named keys as a JSON object. Highest priority. */
  plural: string;
  /** Single key as a plain string, used by self-hosted setups. */
  singular: string;
  /** Legacy plain string. */
  legacy: string;
  kind: 'secret' | 'publishable';
  /** Human name for errors, never a value. */
  label: string;
}

const SECRET_KEY: KeySpec = {
  plural: 'SUPABASE_SECRET_KEYS',
  singular: 'SUPABASE_SECRET_KEY',
  legacy: 'SUPABASE_SERVICE_ROLE_KEY',
  kind: 'secret',
  label: 'server secret key',
};

const PUBLISHABLE_KEY: KeySpec = {
  plural: 'SUPABASE_PUBLISHABLE_KEYS',
  singular: 'SUPABASE_PUBLISHABLE_KEY',
  legacy: 'SUPABASE_ANON_KEY',
  kind: 'publishable',
  label: 'publishable key',
};

const DEFAULT_KEY_NAME = 'default';

function readValue(env: EnvSource, name: string): string | null {
  const raw = env(name);
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  return value === '' ? null : value;
}

/**
 * Parse a named-key dictionary. Returns null when the variable is absent or
 * holds an empty object, so the caller can fall back to the older variables.
 */
function readDictionary(env: EnvSource, name: string): Record<string, string> | null {
  const raw = readValue(env, name);
  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Do not echo the value: it may be a credential.
    throw new ConfigError(`${name} is not valid JSON. Check the value in Edge Function secrets.`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ConfigError(`${name} must be a JSON object of named keys, for example {"default":"..."}.`);
  }

  const dictionary: Record<string, string> = {};
  for (const [keyName, keyValue] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof keyValue === 'string' && keyValue.trim() !== '') {
      dictionary[keyName] = keyValue.trim();
    }
  }
  return Object.keys(dictionary).length > 0 ? dictionary : null;
}

function pickKey(dictionary: Record<string, string>, spec: KeySpec): string {
  const named = dictionary[DEFAULT_KEY_NAME];
  if (named) return named;
  const names = Object.keys(dictionary);
  if (names.length === 1) return dictionary[names[0]];
  throw new ConfigError(
    `${spec.plural} has no "${DEFAULT_KEY_NAME}" key. Add a "${DEFAULT_KEY_NAME}" entry, or keep only one key.`,
  );
}

/** Refuse a key of the wrong kind, so a client key is never used as a server key. */
function checkKind(value: string, source: string, spec: KeySpec): void {
  if (spec.kind === 'secret' && value.startsWith('sb_publishable_')) {
    throw new ConfigError(`${source} holds a publishable key. Set a secret key instead.`);
  }
  if (spec.kind === 'publishable' && value.startsWith('sb_secret_')) {
    throw new ConfigError(
      `${source} holds a secret key. A secret key must stay on the server. Use a publishable key.`,
    );
  }
}

function resolveKey(env: EnvSource, spec: KeySpec): string {
  const dictionary = readDictionary(env, spec.plural);
  if (dictionary) {
    const value = pickKey(dictionary, spec);
    checkKind(value, spec.plural, spec);
    return value;
  }

  const singular = readValue(env, spec.singular);
  if (singular) {
    checkKind(singular, spec.singular, spec);
    return singular;
  }

  const legacy = readValue(env, spec.legacy);
  if (legacy) {
    checkKind(legacy, spec.legacy, spec);
    return legacy;
  }

  throw new ConfigError(
    `${spec.label} is not configured. Set ${spec.plural}, ${spec.singular} or ${spec.legacy} for this project.`,
  );
}

/** Secret (service role) key. Server side only. Never return this to a browser. */
export function resolveSecretKey(env: EnvSource): string {
  return resolveKey(env, SECRET_KEY);
}

/** Publishable (anon) key. Safe for the browser, but only used on the server here. */
export function resolvePublishableKey(env: EnvSource): string {
  return resolveKey(env, PUBLISHABLE_KEY);
}

/** The project URL, with a message that names the missing variable. */
export function resolveSupabaseUrl(env: EnvSource): string {
  const url = readValue(env, 'SUPABASE_URL');
  if (!url) throw new ConfigError('SUPABASE_URL is not configured for this function.');
  return url;
}
