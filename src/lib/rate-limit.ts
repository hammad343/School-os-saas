/**
 * rate-limit.ts — in-memory per-IP failure buckets (P0, Madrasa v7 pattern).
 *
 * The admin login has TWO layers: the per-account lockout in the DB
 * (`loginAdmin` — durable, survives restarts) and this per-IP limit
 * (defense in depth against guessing across many accounts from one
 * address). The IP layer is deliberately in-memory: on this hosting the
 * Node process sleeps after 300s idle, so a bucket cannot outlive the
 * process anyway — and the DB lockout is the layer that must survive.
 * A missing/unreadable IP skips IP limiting (the account lockout still
 * applies) so a proxy that strips headers can never lock everyone out
 * through one shared bucket.
 */

export const ADMIN_LOGIN_IP_MAX_FAILURES = 10;
export const ADMIN_LOGIN_IP_WINDOW_MS = 15 * 60 * 1000;

interface IpBucket {
  failures: number;
  windowStart: number;
}

const buckets = new Map<string, IpBucket>();

function prune(now: number, windowMs: number = ADMIN_LOGIN_IP_WINDOW_MS): void {
  for (const [ip, b] of buckets) {
    if (now - b.windowStart >= windowMs) buckets.delete(ip);
  }
}

/** Is this IP currently allowed another admin-login attempt? */
export function checkAdminLoginIp(
  ip: string | null,
  opts: { maxFailures?: number; windowMs?: number; now?: number } = {},
): { allowed: boolean; retryAfterSeconds: number } {
  if (!ip) return { allowed: true, retryAfterSeconds: 0 };
  const maxFailures = opts.maxFailures ?? ADMIN_LOGIN_IP_MAX_FAILURES;
  const windowMs = opts.windowMs ?? ADMIN_LOGIN_IP_WINDOW_MS;
  // `now` is injectable so tests can prove window expiry without
  // sleeping — under VM load a 60ms window + an 80ms sleep flaked.
  const now = opts.now ?? Date.now();
  prune(now, windowMs);
  const b = buckets.get(ip);
  if (!b) return { allowed: true, retryAfterSeconds: 0 };
  if (now - b.windowStart < windowMs && b.failures >= maxFailures) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(
        1,
        Math.ceil((b.windowStart + windowMs - now) / 1000),
      ),
    };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

/** Record one failed admin-login attempt from this IP. */
export function recordAdminLoginIpFailure(
  ip: string | null,
  opts: { windowMs?: number; now?: number } = {},
): void {
  if (!ip) return;
  const windowMs = opts.windowMs ?? ADMIN_LOGIN_IP_WINDOW_MS;
  const now = opts.now ?? Date.now();
  prune(now, windowMs);
  const b = buckets.get(ip);
  if (!b || now - b.windowStart >= windowMs) {
    buckets.set(ip, { failures: 1, windowStart: now });
    return;
  }
  b.failures += 1;
}

/** Test-only: clear all buckets. */
export function _resetAdminLoginIpBucketsForTests(): void {
  buckets.clear();
}
