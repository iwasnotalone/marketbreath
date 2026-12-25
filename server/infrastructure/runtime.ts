import { enabled } from '../platform/config.mjs';

// Load only the selected stack: importing SQLite routers opens local stores.
export async function loadRuntime() {
  const platform = enabled ? await import('../platform/bootstrap.mjs') : null;
  const auth = enabled ? await import('../platform/auth.mjs') : await import('../auth.mjs');
  const research = platform?.researchRouter ?? (await import('../research.mjs')).default;
  const admin = enabled ? await import('../platform/admin.mjs') : await import('../admin.mjs');
  return { platform, auth, research, admin: admin.default };
}

export type Runtime = Awaited<ReturnType<typeof loadRuntime>>;