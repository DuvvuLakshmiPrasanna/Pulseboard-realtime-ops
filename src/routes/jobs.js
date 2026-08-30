'use strict';

const express = require('express');
const { getClient } = require('../config/redis');
const Keys = require('../config/keys');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

/**
 * Requirement 18: Background Job Queue (Redis List)
 *
 * POST /jobs enqueues a job payload with LPUSH. The Worker Service
 * (src/worker.js) blocks on BRPOP against the same key, so it picks jobs
 * up in FIFO order (LPUSH at the head, BRPOP off the tail) as soon as
 * they arrive, without polling.
 */
router.post('/', requireAuth, async (req, res, next) => {
  try {
    const { type, payload } = req.body || {};
    if (!type) return res.status(400).json({ error: 'type is required, e.g. "send_welcome_email"' });

    const redis = getClient();
    const job = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      type,
      payload: payload || {},
      enqueued_by: req.userId,
      enqueued_at: new Date().toISOString(),
    };

    await redis.lpush(Keys.jobQueue(), JSON.stringify(job));
    return res.status(201).json({ ok: true, job_id: job.id });
  } catch (err) {
    next(err);
  }
});

// GET /jobs/queue-length -> quick operational check
router.get('/queue-length', async (req, res, next) => {
  try {
    const redis = getClient();
    const length = await redis.llen(Keys.jobQueue());
    return res.status(200).json({ pending_jobs: length });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
