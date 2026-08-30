'use strict';

const express = require('express');
const { getClient } = require('../config/redis');
const Keys = require('../config/keys');
const { todayYyyyMmDd } = require('../middleware/tracking');

const router = express.Router();

/**
 * Requirement 9 (part 1) + "API: Trending Channels"
 * GET /analytics/trending -> ZREVRANGE trending:channels 0 N-1 WITHSCORES
 */
router.get('/trending', async (req, res, next) => {
  try {
    const limit = Math.max(1, parseInt(req.query.limit || '10', 10));
    const redis = getClient();
    const raw = await redis.zrevrange(Keys.trendingChannels(), 0, limit - 1, 'WITHSCORES');

    const channels = [];
    for (let i = 0; i < raw.length; i += 2) {
      channels.push({ channel_id: raw[i], score: Number(raw[i + 1]) });
    }
    return res.status(200).json(channels);
  } catch (err) {
    next(err);
  }
});

/**
 * Requirement 11: Approximate Analytics (DAU) via HyperLogLog
 * GET /analytics/dau/:date  (defaults to today, format YYYY-MM-DD)
 */
router.get('/dau/:date?', async (req, res, next) => {
  try {
    const date = req.params.date || todayYyyyMmDd();
    const redis = getClient();
    const count = await redis.pfcount(Keys.analyticsDau(date));
    return res.status(200).json({ date, approximate_unique_users: count });
  } catch (err) {
    next(err);
  }
});

/**
 * Requirement 12: Attendance & Binary Tracking via Bitmaps
 * GET /analytics/attendance/:userId/:yyyyMm/:day -> GETBIT
 * GET /analytics/attendance/:userId/:yyyyMm -> BITCOUNT (total active days in month)
 */
router.get('/attendance/:userId/:yyyyMm/:day', async (req, res, next) => {
  try {
    const { userId, yyyyMm, day } = req.params;
    const redis = getClient();
    const bit = await redis.getbit(Keys.attendance(userId, yyyyMm), parseInt(day, 10));
    return res.status(200).json({ user_id: userId, month: yyyyMm, day: parseInt(day, 10), active: Boolean(bit) });
  } catch (err) {
    next(err);
  }
});

router.get('/attendance/:userId/:yyyyMm', async (req, res, next) => {
  try {
    const { userId, yyyyMm } = req.params;
    const redis = getClient();
    const activeDays = await redis.bitcount(Keys.attendance(userId, yyyyMm));
    return res.status(200).json({ user_id: userId, month: yyyyMm, active_days: activeDays });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
