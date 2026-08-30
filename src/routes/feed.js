'use strict';

const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { getFeed, pushFeedEvent } = require('../lib/feed');

const router = express.Router();

// GET /feed/:userId?limit=100 -> LRANGE (most recent first)
router.get('/:userId', async (req, res, next) => {
  try {
    const limit = Math.max(1, parseInt(req.query.limit || '100', 10));
    const feed = await getFeed(req.params.userId, limit);
    return res.status(200).json(feed);
  } catch (err) {
    next(err);
  }
});

// POST /feed/:userId -> manually append an arbitrary event (mainly for testing/demo)
router.post('/:userId', requireAuth, async (req, res, next) => {
  try {
    const { type, ...rest } = req.body || {};
    if (!type) return res.status(400).json({ error: 'type is required' });
    await pushFeedEvent(req.params.userId, { type, ...rest });
    return res.status(201).json({ ok: true });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
