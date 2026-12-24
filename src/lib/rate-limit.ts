/**
 * rate-limit.ts — in-memory per-IP failure buckets (P0, Madrasa v7 pattern).
 *
 * Every login surface has TWO layers: the per-account lockout in the DB
 * (`loginAdmin` / `loginWithPin` — durable, survives restarts) and this
 * per-IP limit (defense in depth against guessing across many accounts
 * from one address). The IP layer is deliberately in-memory: on this
 * hosting the Node process sleeps after 300s idle, so a bucket cannot
 * outlive the process anyway — and the DB lockout is the layer that must
 * survive. A missing/unreadable IP skips IP limiting (the account
 * lockout still applies) so a proxy that strips headers can never lock
 * everyone out through one shared bucket.
 *
 * Reserve/release (C1): `reserveIpAttempt` claims a slot SYNCHRONOUSLY
 * before the slow credential check runs, so parallel requests cannot all
 * slip past the limit before any failure is recorded. A failed login
 * KEEPS its reservation (that is the failure the limit counts); a
 * successful login (or a request that throws before the check runs)
 * RELEASES it, so a good login never burns IP budget.
 */

export const ADMIN_LOGIN_IP_MAX_FAILURES = 10;
export const ADMIN_LOGIN_IP_WINDOW_MS = 15 * 60 * 1000;
/**
 * School PIN login: a whole school can sit behind one NAT address, so
 * the per-IP ceiling is higher than the admin one. The per-account
 * lockout (5 wrong PINs → 15 min) is still the layer that stops anyone
 * guessing a single account; the IP limit only caps guessing ACROSS
 * accounts from one address (20 tries / 15 min).
 */
export const SCHOOL_LOGIN_IP_MAX_FAILURES = 20;
export const SCHOOL_LOGIN_IP_WINDOW_MS = 15 * 60 * 1000;

type IpScope = "admin-login" | "school-login";

interface IpBucket {
  failures: number;
  windowStart: number;
}

const bucketsByScope = new Map<IpScope, Map<string, IpBucket>>();

function scopeBuckets(scope: IpScope): Map<string, IpBucket> {
  let map = bucketsByScope.get(scope);
  if (!map) {
    map = new Map<string, IpBucket>();
    bucketsByScope.set(scope, map);
  }
  return map;
}

function prune(map: Map<string, IpBucket>, now: number, windowMs: number): void {
  for (const [ip, b] of map) {
    if (now - b.windowStart >= windowMs) map.delete(ip);
  }
}

export interface IpLimitOpts {
  maxFailures?: number;
  windowMs?: number;
  /** Injectable so tests can prove window expiry without sleeping. */
  now?: number;
}

function defaultsFor(scope: IpScope): { maxFailures: number; windowMs: number } {
  return scope === "admin-login"
    ? { maxFailures: ADMIN_LOGIN_IP_MAX_FAILURES, windowMs: ADMIN_LOGIN_IP_WINDOW_MS }
    : { maxFailures: SCHOOL_LOGIN_IP_MAX_FAILURES, windowMs: SCHOOL_LOGIN_IP_WINDOW_MS };
}

/** Is this IP currently allowed another login attempt? (Read-only probe.) */
export function checkIp(
  scope: IpScope,
  ip: string | null,
  opts: IpLimitOpts = {},
): { allowed: boolean; retryAfterSeconds: number } {
  if (!ip) return { allowed: true, retryAfterSeconds: 0 };
  const { maxFailures, windowMs } = { ...defaultsFor(scope), ...opts };
  const now = opts.now ?? Date.now();
  const map = scopeBuckets(scope);
  prune(map, now, windowMs);
  const b = map.get(ip);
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

/** Record one failed login attempt from this IP (check-then-record). */
export function recordIpFailure(
  scope: IpScope,
  ip: string | null,
  opts: IpLimitOpts = {},
): void {
  if (!ip) return;
  const { windowMs } = { ...defaultsFor(scope), ...opts };
  const now = opts.now ?? Date.now();
  const map = scopeBuckets(scope);
  prune(map, now, windowMs);
  const b = map.get(ip);
  if (!b || now - b.windowStart >= windowMs) {
    map.set(ip, { failures: 1, windowStart: now });
    return;
  }
  b.failures += 1;
}

/**
 * Atomically reserve one attempt slot for this IP: the check AND the
 * increment happen synchronously, so N parallel requests cannot all pass
 * the check before any of them is counted. Returns `allowed: false`
 * (without consuming a slot) once the limit is hit. A failed login keeps
 * its reservation; a successful one must call `releaseIpAttempt`.
 */
export function reserveIpAttempt(
  scope: IpScope,
  ip: string | null,
  opts: IpLimitOpts = {},
): { allowed: boolean; retryAfterSeconds: number } {
  if (!ip) return { allowed: true, retryAfterSeconds: 0 };
  const { maxFailures, windowMs } = { ...defaultsFor(scope), ...opts };
  const now = opts.now ?? Date.now();
  const map = scopeBuckets(scope);
  prune(map, now, windowMs);
  const b = map.get(ip);
  if (b && now - b.windowStart < windowMs && b.failures >= maxFailures) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(
        1,
        Math.ceil((b.windowStart + windowMs - now) / 1000),
      ),
    };
  }
  if (!b || now - b.windowStart >= windowMs) {
    map.set(ip, { failures: 1, windowStart: now });
    return { allowed: true, retryAfterSeconds: 0 };
  }
  b.failures += 1;
  return { allowed: true, retryAfterSeconds: 0 };
}

/**
 * Release one reserved slot: call when the login SUCCEEDS, or when the
 * request throws before the credential check ran, so a login that did
 * not fail does not burn the IP budget. Never call it for a failed
 * login — that failure is what the limit counts.
 */
export function releaseIpAttempt(
  scope: IpScope,
  ip: string | null,
  opts: IpLimitOpts = {},
): void {
  if (!ip) return;
  const { windowMs } = { ...defaultsFor(scope), ...opts };
  const now = opts.now ?? Date.now();
  const map = scopeBuckets(scope);
  const b = map.get(ip);
  if (!b) return;
  if (now - b.windowStart >= windowMs) {
    map.delete(ip);
    return;
  }
  b.failures -= 1;
  if (b.failures <= 0) map.delete(ip);
}

/** Is this IP currently allowed another admin-login attempt? */
export function checkAdminLoginIp(
  ip: string | null,
  opts: IpLimitOpts = {},
): { allowed: boolean; retryAfterSeconds: number } {
  return checkIp("admin-login", ip, opts);
}

/** Record one failed admin-login attempt from this IP. */
export function recordAdminLoginIpFailure(
  ip: string | null,
  opts: IpLimitOpts = {},
): void {
  recordIpFailure("admin-login", ip, opts);
}

/** Atomically reserve one admin-login attempt slot for this IP. */
export function reserveAdminLoginIp(
  ip: string | null,
  opts: IpLimitOpts = {},
): { allowed: boolean; retryAfterSeconds: number } {
  return reserveIpAttempt("admin-login", ip, opts);
}

/** Release one reserved admin-login slot (success, or throw before check). */
export function releaseAdminLoginIp(
  ip: string | null,
  opts: IpLimitOpts = {},
): void {
  releaseIpAttempt("admin-login", ip, opts);
}

/** Is this IP currently allowed another school-login attempt? */
export function checkSchoolLoginIp(
  ip: string | null,
  opts: IpLimitOpts = {},
): { allowed: boolean; retryAfterSeconds: number } {
  return checkIp("school-login", ip, opts);
}

/** Atomically reserve one school-login attempt slot for this IP. */
export function reserveSchoolLoginIp(
  ip: string | null,
  opts: IpLimitOpts = {},
): { allowed: boolean; retryAfterSeconds: number } {
  return reserveIpAttempt("school-login", ip, opts);
}

/** Release one reserved school-login slot (success, or throw before check). */
export function releaseSchoolLoginIp(
  ip: string | null,
  opts: IpLimitOpts = {},
): void {
  releaseIpAttempt("school-login", ip, opts);
}

/** Test-only: clear all buckets. */
export function _resetAdminLoginIpBucketsForTests(): void {
  bucketsByScope.get("admin-login")?.clear();
}

/** Test-only: clear the school-login buckets. */
export function _resetSchoolLoginIpBucketsForTests(): void {
  bucketsByScope.get("school-login")?.clear();
}

/**
 * Client IP for rate limiting (LOW fix): the app sits behind ONE trusted
 * front proxy (Hostinger). That proxy appends the peer IP it actually
 * saw as the LAST `x-forwarded-for` value, and the client cannot
 * influence that entry — unlike the FIRST value, which the client
 * supplies itself and may forge (to dodge the limit, or to get someone
 * else's address blocked). With a single entry, first and last are the
 * same address. If the deploy ever sits behind a CDN or a chain of
 * proxies, take the CDN's own connecting-IP header instead of guessing
 * a position in this list.
 */
export function getTrustedClientIp(req: Request): string | null {
  const xff = req.headers.get("x-forwarded-for");
  if (!xff) return null;
  const parts = xff
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  return parts[parts.length - 1];
}
