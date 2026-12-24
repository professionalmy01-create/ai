import { LocalRepo, type StorageLike } from './localRepo';
import { SupabaseRepo } from './supabaseRepo';
import type { Repo } from './repo';

const url = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim();
const anonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim();

export const supabaseConfigured = Boolean(url && anonKey);

function browserStorage(): StorageLike {
  try {
    const probe = '__aire_probe__';
    window.localStorage.setItem(probe, '1');
    window.localStorage.removeItem(probe);
    return window.localStorage;
  } catch {
    const map = new Map<string, string>();
    return {
      getItem: (key) => map.get(key) ?? null,
      setItem: (key, value) => void map.set(key, value),
      removeItem: (key) => void map.delete(key),
    };
  }
}

export const repo: Repo =
  supabaseConfigured && url && anonKey
    ? new SupabaseRepo(url, anonKey)
    : new LocalRepo(browserStorage());

export const repoMode = repo.mode;

export const modeLabel =
  repo.mode === 'supabase'
    ? 'Supabase connected'
    : 'Local mode — data stays in this browser';
