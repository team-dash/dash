export type GatewayRateLimitResult = { ok: true } | { ok: false; retryAfterSeconds: number };

export interface GatewayRateLimiter {
  hit(key: string, limit: number, windowMs: number, now?: number): Promise<GatewayRateLimitResult>;
}

type Window = { count: number; resetAt: number };

/** In-memory rate limit for tests and one process. */
export class MemoryGatewayRateLimiter implements GatewayRateLimiter {
  private readonly windows = new Map<string, Window>();

  async hit(
    key: string,
    limit: number,
    windowMs: number,
    now = Date.now(),
  ): Promise<GatewayRateLimitResult> {
    const current = this.windows.get(key);
    if (!current || current.resetAt <= now) {
      this.windows.set(key, { count: 1, resetAt: now + windowMs });
      return { ok: true };
    }
    if (current.count >= limit) {
      return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((current.resetAt - now) / 1000)) };
    }
    current.count += 1;
    return { ok: true };
  }
}

export const GATEWAY_RATE_LIMIT = 60;
export const GATEWAY_RATE_WINDOW_MS = 60_000;
