'use strict';

const express = require('express');
const { getClient } = require('../config/redis');
const Keys = require('../config/keys');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

/**
 * Requirement 6: User Profiles (Redis Hash)
 *
 * A Hash lets us update/read individual fields (HSET/HGET/HMGET) without
 * serializing/deserializing a whole JSON blob on every write, which is
 * the main advantage over storing profiles as a single String.
 */

// GET /users/:id -> HGETALL
router.get('/:id', requireAuth, async (req, res, next) => {
  try {
    const redis = getClient();
    const exists = await redis.exists(Keys.userProfile(req.params.id));
    if (!exists) return res.status(404).json({ error: 'User not found' });

    const profile = await redis.hgetall(Keys.userProfile(req.params.id));
    return res.status(200).json(profile);
  } catch (err) {
    next(err);
  }
});

// GET /users/:id/fields?names=name,email -> HMGET (fetch only specific fields)
router.get('/:id/fields', requireAuth, async (req, res, next) => {
  try {
    const names = (req.query.names || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (names.length === 0) return res.status(400).json({ error: 'names query param is required, e.g. ?names=name,email' });

    const redis = getClient();
    const values = await redis.hmget(Keys.userProfile(req.params.id), ...names);
    const result = {};
    names.forEach((n, i) => {
      result[n] = values[i];
    });
    return res.status(200).json(result);
  } catch (err) {
    next(err);
  }
});

// PUT /users/:id -> HSET (create or update; partial updates supported)
router.put('/:id', requireAuth, async (req, res, next) => {
  try {
    const fields = req.body || {};
    if (Object.keys(fields).length === 0) {
      return res.status(400).json({ error: 'Request body must contain at least one field to set' });
    }

    const redis = getClient();
    await redis.hset(Keys.userProfile(req.params.id), fields);
    const profile = await redis.hgetall(Keys.userProfile(req.params.id));
    return res.status(200).json(profile);
  } catch (err) {
    next(err);
  }
});

// GET /users/:id/exists -> HEXISTS-style existence check on the whole hash
router.get('/:id/exists', async (req, res, next) => {
  try {
    const redis = getClient();
    const exists = await redis.exists(Keys.userProfile(req.params.id));
    return res.status(200).json({ exists: Boolean(exists) });
  } catch (err) {
    next(err);
  }
});

/**
 * Requirement 9 (part 2): Reputation Sorted Set
 * POST /users/:id/reputation { "delta": 5 } -> ZINCRBY reputation:users
 */
router.post('/:id/reputation', requireAuth, async (req, res, next) => {
  try {
    const delta = Number(req.body?.delta);
    if (!Number.isFinite(delta)) return res.status(400).json({ error: 'delta must be a number' });

    const redis = getClient();
    const newScore = await redis.zincrby(Keys.reputationUsers(), delta, req.params.id);
    return res.status(200).json({ user_id: req.params.id, reputation: Number(newScore) });
  } catch (err) {
    next(err);
  }
});

// GET /users/:id/reputation -> ZSCORE
router.get('/:id/reputation', async (req, res, next) => {
  try {
    const redis = getClient();
    const score = await redis.zscore(Keys.reputationUsers(), req.params.id);
    return res.status(200).json({ user_id: req.params.id, reputation: score ? Number(score) : 0 });
  } catch (err) {
    next(err);
  }
});

// GET /users/leaderboard/reputation?limit=10 -> ZREVRANGE ... WITHSCORES
router.get('/leaderboard/reputation', async (req, res, next) => {
  try {
    const limit = Math.max(1, parseInt(req.query.limit || '10', 10));
    const redis = getClient();
    const raw = await redis.zrevrange(Keys.reputationUsers(), 0, limit - 1, 'WITHSCORES');
    const leaderboard = [];
    for (let i = 0; i < raw.length; i += 2) {
      leaderboard.push({ user_id: raw[i], reputation: Number(raw[i + 1]) });
    }
    return res.status(200).json(leaderboard);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
