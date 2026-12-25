import { enabled } from '../platform/config.mjs';

// Load only the selected stack: importing SQLite routers opens local stores.
export async function loadRuntime() {
  const platform = enabled ? await import('../platform/bootstrap.mjs') : null;
  const auth = enabled ? await import('../platform/auth.mjs') : await import('../auth.mjs');
  const research = platform?.researchRouter ?? (await import('../research.mjs')).default;
  return { platform, auth, research };
}

export type Runtime = Awaited<ReturnType<typeof loadRuntime>>;
