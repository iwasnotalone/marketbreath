import { enabled } from '../platform/config.mjs';

// Load only the selected stack: importing SQLite routers opens local stores.
export async function loadRuntime() {
  const platform = enabled ? await import('../platform/bootstrap.mjs') : null;
  const auth = enabled ? await import('../platform/auth.mjs') : await import('../modules/auth/sqlite-session.repository.ts');
  return { platform, auth };
}

export type Runtime = Awaited<ReturnType<typeof loadRuntime>>;
