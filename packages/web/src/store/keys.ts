import type { AuthKeyStatus, AuthListResult } from "@golem/client";

export type { AuthKeyStatus, AuthListResult };

/**
 * The query key of `auth.list`. `providers.changed` marks it stale when a key is stored or removed, and
 * the page also reads it again when Settings opens, when the link comes back, and when the window is
 * focused. It holds where each key is kept, never a key.
 */
export const KEYS_KEY = ["auth.list"] as const;
