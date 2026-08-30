'use strict';

const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { getClient } = require('../config/redis');
const Keys = require('../config/keys');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

// Lua script for a safe "compare-and-delete" release: only the process
// that holds the lock (i.e. whose token matches the stored value) is
// allowed to release it. This prevents Process A from acquiring the lock,
// having it expire, then Process B acquiring it, and Process A's *delayed*
// release call wiping out Process B's still-valid lock.
const RELEASE_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
else
  return 0
end
`;

/**
 * Requirement 10: Distributed Locking
 *
 * POST /locks/daily_digest/acquire -> SET lock:daily_digest <owner_token> NX EX <ttl>
 * The scheduler service (src/scheduler.js) is the primary caller of this
 * pattern directly against Redis; these HTTP endpoints exist so the same
 * behaviour can be exercised and verified over the API.
 */
router.post('/daily_digest/acquire', requireAuth, async (req, res, next) => {
  try {
    const redis = getClient();
    const ttl = parseInt(process.env.DAILY_DIGEST_LOCK_TTL_SECONDS || '30', 10);
    const ownerToken = uuidv4();

    // NX = only set if not already present, EX = expire after ttl seconds.
    const result = await redis.set(Keys.lockDailyDigest(), ownerToken, 'NX', 'EX', ttl);

    if (result === null) {
      const remaining = await redis.ttl(Keys.lockDailyDigest());
      return res.status(409).json({ acquired: false, error: 'Lock is already held', ttl_remaining: remaining });
    }

    return res.status(200).json({ acquired: true, owner_token: ownerToken, ttl_seconds: ttl });
  } catch (err) {
    next(err);
  }
});

// POST /locks/daily_digest/release { "owner_token": "..." }
router.post('/daily_digest/release', requireAuth, async (req, res, next) => {
  try {
    const { owner_token: ownerToken } = req.body || {};
    if (!ownerToken) return res.status(400).json({ error: 'owner_token is required' });

    const redis = getClient();
    const released = await redis.eval(RELEASE_SCRIPT, 1, Keys.lockDailyDigest(), ownerToken);

    if (released === 0) {
      return res.status(409).json({ released: false, error: 'Lock is not held by this owner_token (already expired or released)' });
    }

    return res.status(200).json({ released: true });
  } catch (err) {
    next(err);
  }
});

// GET /locks/daily_digest -> current status + TTL
router.get('/daily_digest', async (req, res, next) => {
  try {
    const redis = getClient();
    const [value, ttl] = await Promise.all([
      redis.get(Keys.lockDailyDigest()),
      redis.ttl(Keys.lockDailyDigest()),
    ]);
    return res.status(200).json({ held: value !== null, ttl_remaining: ttl > 0 ? ttl : null });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
