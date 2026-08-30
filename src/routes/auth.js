'use strict';

const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { getClient } = require('../config/redis');
const Keys = require('../config/keys');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

/**
 * POST /auth/login
 * Requirement 16 (API: User Login) + Requirement 1 (Sessions & Auth)
 *
 * Accepts a user identifier (email). If no profile exists yet for that
 * email, one is created (Requirement 6: User Profiles, via HSET) so the
 * whole flow is usable end-to-end without a separate "signup" step, which
 * the task spec does not require. A session token is minted and stored as
 * `session:{token} -> user_id` with a TTL via SETEX.
 */
router.post('/login', async (req, res, next) => {
  try {
    const { email, name } = req.body || {};
    if (!email || typeof email !== 'string') {
      return res.status(400).json({ error: 'email is required' });
    }

    const redis = getClient();
    const emailIndexKey = Keys.userIndexByEmail(email);

    let userId = await redis.get(emailIndexKey);
    if (!userId) {
      userId = uuidv4();
      await redis
        .multi()
        .hset(Keys.userProfile(userId), {
          id: userId,
          email,
          name: name || email.split('@')[0],
          role: 'member',
          created_at: new Date().toISOString(),
        })
        .set(emailIndexKey, userId)
        .exec();
    }

    const token = uuidv4();
    const ttl = parseInt(process.env.SESSION_TTL_SECONDS || '3600', 10);
    await redis.setex(Keys.session(token), ttl, userId);

    // Presence: treat a fresh login as "coming online" (Requirement 4).
    await redis.sadd(Keys.onlineUsers(), userId);

    return res.status(200).json({ session_token: token, user_id: userId, expires_in: ttl });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /auth/logout
 * Explicitly removes the session key (DEL) and drops presence.
 */
router.post('/logout', requireAuth, async (req, res, next) => {
  try {
    const redis = getClient();
    await redis.del(Keys.session(req.sessionToken));
    await redis.srem(Keys.onlineUsers(), req.userId);
    return res.status(200).json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /auth/session
 * Convenience endpoint: proves the token resolves to a user id and
 * reports its remaining TTL.
 */
router.get('/session', requireAuth, async (req, res, next) => {
  try {
    const redis = getClient();
    const ttl = await redis.ttl(Keys.session(req.sessionToken));
    return res.status(200).json({ user_id: req.userId, ttl_seconds: ttl });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
