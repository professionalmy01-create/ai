import { describe, expect, it } from 'vitest';
import { ConfigError, resolvePublishableKey, resolveSecretKey, resolveSupabaseUrl, type EnvSource } from '@shared/env';

/** Build an environment reader from a plain object. */
function env(values: Record<string, string | undefined>): EnvSource {
  return (name) => values[name];
}

const LEGACY_SECRET = 'eyJhbGciOiJIUzI1NiJ9.legacy-service-role.signature';
const LEGACY_ANON = 'eyJhbGciOiJIUzI1NiJ9.legacy-anon.signature';
const NEW_SECRET = 'sb_secret_server_only_value';
const NEW_PUBLISHABLE = 'sb_publishable_browser_value';

describe('Supabase environment keys', () => {
  describe('new named-key variables', () => {
    it('reads the default secret key from SUPABASE_SECRET_KEYS', () => {
      expect(resolveSecretKey(env({ SUPABASE_SECRET_KEYS: JSON.stringify({ default: NEW_SECRET }) }))).toBe(NEW_SECRET);
    });

    it('reads the default publishable key from SUPABASE_PUBLISHABLE_KEYS', () => {
      expect(
        resolvePublishableKey(env({ SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: NEW_PUBLISHABLE }) })),
      ).toBe(NEW_PUBLISHABLE);
    });

    it('uses the only key when the dictionary has no default entry', () => {
      expect(resolveSecretKey(env({ SUPABASE_SECRET_KEYS: JSON.stringify({ web: NEW_SECRET }) }))).toBe(NEW_SECRET);
    });

    it('refuses a dictionary with several keys and no default', () => {
      const values = {
        SUPABASE_SECRET_KEYS: JSON.stringify({ web: NEW_SECRET, internal: 'sb_secret_second_value' }),
      };
      expect(() => resolveSecretKey(env(values))).toThrow(ConfigError);
      expect(() => resolveSecretKey(env(values))).toThrow(/no "default" key/);
    });

    it('accepts the singular self-hosted variables', () => {
      expect(resolveSecretKey(env({ SUPABASE_SECRET_KEY: NEW_SECRET }))).toBe(NEW_SECRET);
      expect(resolvePublishableKey(env({ SUPABASE_PUBLISHABLE_KEY: NEW_PUBLISHABLE }))).toBe(NEW_PUBLISHABLE);
    });
  });

  describe('legacy variables', () => {
    it('still reads SUPABASE_SERVICE_ROLE_KEY and SUPABASE_ANON_KEY', () => {
      expect(resolveSecretKey(env({ SUPABASE_SERVICE_ROLE_KEY: LEGACY_SECRET }))).toBe(LEGACY_SECRET);
      expect(resolvePublishableKey(env({ SUPABASE_ANON_KEY: LEGACY_ANON }))).toBe(LEGACY_ANON);
    });

    it('prefers the new variables when both forms are set', () => {
      expect(
        resolveSecretKey(
          env({
            SUPABASE_SECRET_KEYS: JSON.stringify({ default: NEW_SECRET }),
            SUPABASE_SERVICE_ROLE_KEY: LEGACY_SECRET,
          }),
        ),
      ).toBe(NEW_SECRET);
    });

    it('takes the legacy key when the new dictionary is empty', () => {
      expect(
        resolveSecretKey(env({ SUPABASE_SECRET_KEYS: '{}', SUPABASE_SERVICE_ROLE_KEY: LEGACY_SECRET })),
      ).toBe(LEGACY_SECRET);
    });

    it('ignores blank values', () => {
      expect(
        resolveSecretKey(env({ SUPABASE_SECRET_KEYS: '   ', SUPABASE_SERVICE_ROLE_KEY: LEGACY_SECRET })),
      ).toBe(LEGACY_SECRET);
    });
  });

  describe('bad configuration', () => {
    it('names the variables to set when nothing is configured', () => {
      const fail = () => resolveSecretKey(env({}));
      expect(fail).toThrow(ConfigError);
      expect(fail).toThrow(/SUPABASE_SECRET_KEYS/);
      expect(fail).toThrow(/SUPABASE_SERVICE_ROLE_KEY/);
    });

    it('reports broken JSON without echoing the value', () => {
      const values = { SUPABASE_SECRET_KEYS: `{${NEW_SECRET}` };
      let message = '';
      try {
        resolveSecretKey(env(values));
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(/not valid JSON/);
      expect(message).toMatch(/SUPABASE_SECRET_KEYS/);
      expect(message).not.toContain(NEW_SECRET);
    });

    it('refuses a publishable key in the secret slot', () => {
      expect(() =>
        resolveSecretKey(env({ SUPABASE_SECRET_KEYS: JSON.stringify({ default: NEW_PUBLISHABLE }) })),
      ).toThrow(/publishable key/);
    });

    it('refuses a secret key in the publishable slot', () => {
      expect(() =>
        resolvePublishableKey(env({ SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: NEW_SECRET }) })),
      ).toThrow(/secret key must stay on the server/i);
    });

    it('never puts a key value in an error message', () => {
      const sources = [
        { SUPABASE_SECRET_KEYS: 'not json ' + NEW_SECRET },
        { SUPABASE_SECRET_KEYS: JSON.stringify({ default: NEW_PUBLISHABLE }) },
        { SUPABASE_SECRET_KEYS: JSON.stringify({ a: NEW_SECRET, b: 'sb_secret_two' }) },
      ];
      for (const values of sources) {
        try {
          resolveSecretKey(env(values));
          throw new Error('expected a configuration error');
        } catch (error) {
          const message = (error as Error).message;
          expect(message).not.toContain(NEW_SECRET);
          expect(message).not.toContain('sb_secret_two');
        }
      }
    });

    it('requires SUPABASE_URL and names it', () => {
      expect(() => resolveSupabaseUrl(env({}))).toThrow(/SUPABASE_URL/);
      expect(resolveSupabaseUrl(env({ SUPABASE_URL: 'https://example.supabase.co' }))).toBe(
        'https://example.supabase.co',
      );
    });
  });
});
