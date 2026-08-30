'use strict';

const { getClient } = require('../config/redis');
const Keys = require('../config/keys');

/**
 * Requirement 2: API Rate Limiting
 *
 * Fixed-window counter keyed by user + current minute. INCR is atomic in
 * Redis, so concurrent requests from the same user in the same window
 * can never race each other. EXPIRE is only set on the *first* increment
 * of a window (when the counter's value is 1) so the window always resets
 * cleanly every 60s rather than having its expiry pushed back forever.
 */
function rateLimit(req, res, next) {
  const identity = req.userId || req.ip || 'anonymous';
  const minuteTimestamp = Math.floor(Date.now() / 60000);
  const key = Keys.rateLimit(identity, minuteTimestamp);
  const limit = parseInt(process.env.RATE_LIMIT_MAX_REQUESTS || '60', 10);

  const redis = getClient();

  redis
    .multi()
    .incr(key)
    .ttl(key)
    .exec()
    .then(([[incrErr, count], [ttlErr, ttl]]) => {
      if (incrErr) return next(incrErr);

      if (count === 1 || ttl === -1) {
        // First hit in this window (or somehow missing a TTL) - arm expiry.
        redis.expire(key, 60).catch(() => {});
      }

      res.setHeader('X-RateLimit-Limit', String(limit));
      res.setHeader('X-RateLimit-Remaining', String(Math.max(0, limit - count)));

      if (count > limit) {
        return res.status(429).json({ error: 'Too Many Requests', retry_after_seconds: ttl > 0 ? ttl : 60 });
      }

      next();
    })
    .catch(next);
}

module.exports = { rateLimit };
