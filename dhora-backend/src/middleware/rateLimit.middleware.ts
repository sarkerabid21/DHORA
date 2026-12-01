import { Response, NextFunction } from 'express';
import { AuthRequest } from './auth.middleware';

interface RateLimitEntry {
  timestamps: number[];
}

export interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  keyPrefix?: string;
}

export function createRateLimiter(options: RateLimiterOptions) {
  const { windowMs, maxRequests, keyPrefix = 'rl' } = options;
  const store = new Map<string, RateLimitEntry>();

  const middleware = (req: AuthRequest, res: Response, next: NextFunction): void => {
    const identity = req.user?.userId || req.ip || 'anonymous';
    const key = `${keyPrefix}:${identity}`;
    const now = Date.now();
    const windowStart = now - windowMs;

    const entry = store.get(key) || { timestamps: [] };
    entry.timestamps = entry.timestamps.filter((ts) => ts > windowStart);

    const remainingBefore = Math.max(0, maxRequests - entry.timestamps.length);

    if (entry.timestamps.length >= maxRequests) {
      const oldestInWindow = entry.timestamps[0] || now;
      const retryAfterSec = Math.max(1, Math.ceil((oldestInWindow + windowMs - now) / 1000));

      res.setHeader('X-RateLimit-Limit', String(maxRequests));
      res.setHeader('X-RateLimit-Remaining', '0');
      res.setHeader('Retry-After', String(retryAfterSec));

      res.status(429).json({
        success: false,
        code: 'RATE_LIMIT_EXCEEDED',
        message: `Rate limit exceeded. Maximum ${maxRequests} requests allowed per ${Math.round(
          windowMs / 1000
        )}s. Please retry in ${retryAfterSec}s.`,
        retryAfterSeconds: retryAfterSec,
      });
      return;
    }

    entry.timestamps.push(now);
    store.set(key, entry);

    res.setHeader('X-RateLimit-Limit', String(maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, remainingBefore - 1)));
    next();
  };

  const reset = () => {
    store.clear();
  };

  return { middleware, reset };
}

// 25 evaluations per 60 seconds per authenticated user / IP
export const beforeYouBuyRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 25,
  keyPrefix: 'before_you_buy_eval',
});
