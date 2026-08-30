'use strict';

const express = require('express');
const { getClient } = require('../config/redis');
const Keys = require('../config/keys');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

/**
 * Requirement 4: Presence Tracking (Redis Set)
 *
 * A Set is the natural fit: SADD/SREM are O(1), SISMEMBER gives an O(1)
 * "is this one user online" check, and SMEMBERS gives the full online
 * roster without needing to scan anything.
 */

// POST /presence/online -> SADD online_users {userId}
router.post('/online', requireAuth, async (req, res, next) => {
  try {
    const redis = getClient();
    await redis.sadd(Keys.onlineUsers(), req.userId);
    return res.status(200).json({ ok: true, online: true });
  } catch (err) {
    next(err);
  }
});

// POST /presence/offline -> SREM online_users {userId}
router.post('/offline', requireAuth, async (req, res, next) => {
  try {
    const redis = getClient();
    await redis.srem(Keys.onlineUsers(), req.userId);
    return res.status(200).json({ ok: true, online: false });
  } catch (err) {
    next(err);
  }
});

// GET /presence/online -> SMEMBERS online_users
router.get('/online', async (req, res, next) => {
  try {
    const redis = getClient();
    const members = await redis.smembers(Keys.onlineUsers());
    return res.status(200).json({ online_users: members, count: members.length });
  } catch (err) {
    next(err);
  }
});

// GET /presence/:userId -> SISMEMBER online_users {userId}
router.get('/:userId', async (req, res, next) => {
  try {
    const redis = getClient();
    const isMember = await redis.sismember(Keys.onlineUsers(), req.params.userId);
    return res.status(200).json({ user_id: req.params.userId, online: Boolean(isMember) });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
