'use strict';

const { getClient } = require('../config/redis');
const Keys = require('../config/keys');
const { trackActivity } = require('./tracking');

/**
 * Requirement 1: Sessions & Authentication
 *
 * Reads `Authorization: Bearer <token>`, looks up `session:{token}` (a
 * plain Redis String created by SETEX at login) and resolves it to a
 * user id. Also refreshes the session TTL on activity ("sliding session"),
 * which is a common, expected production behaviour.
 */
async function requireAuth(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const [scheme, token] = header.split(' ');

    if (scheme !== 'Bearer' || !token) {
      return res.status(401).json({ error: 'Missing or malformed Authorization header. Expected: Bearer <session_token>' });
    }

    const redis = getClient();
    const userId = await redis.get(Keys.session(token));

    if (!userId) {
      return res.status(401).json({ error: 'Session is invalid or has expired' });
    }

    // Sliding expiration: touching the session extends its life.
    const ttl = parseInt(process.env.SESSION_TTL_SECONDS || '3600', 10);
    await redis.expire(Keys.session(token), ttl);

    req.userId = userId;
    req.sessionToken = token;
    // Requirements 11 & 12: every authenticated action counts towards
    // that day's DAU HyperLogLog and the user's attendance bitmap.
    trackActivity(req, res, next);
  } catch (err) {
    next(err);
  }
}

module.exports = { requireAuth };
