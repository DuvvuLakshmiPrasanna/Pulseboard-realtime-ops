'use strict';

const { getClient } = require('../config/redis');
const Keys = require('../config/keys');

function todayYyyyMmDd() {
  return new Date().toISOString().slice(0, 10); // YYYY-MM-DD
}

function currentYyyyMm() {
  return new Date().toISOString().slice(0, 7); // YYYY-MM
}

/**
 * Requirements 11 & 12: Approximate Analytics (DAU) + Attendance Bitmaps
 *
 * Applied after auth on any authenticated route. Fire-and-forget (does not
 * block or fail the request) since analytics must never take down the
 * primary user-facing flow.
 *   - PFADD analytics:dau:{date}      -> HyperLogLog, ~constant memory
 *   - SETBIT attendance:{user}:{YYYY-MM} <day-of-month> 1 -> bitmap
 */
function trackActivity(req, res, next) {
  if (req.userId) {
    const redis = getClient();
    const date = new Date();
    const dayOfMonth = date.getUTCDate(); // 1-31, used as the bit offset

    redis.pfadd(Keys.analyticsDau(todayYyyyMmDd()), req.userId).catch((e) => console.error('[tracking] PFADD failed', e.message));
    redis.setbit(Keys.attendance(req.userId, currentYyyyMm()), dayOfMonth, 1).catch((e) => console.error('[tracking] SETBIT failed', e.message));
  }
  next();
}

module.exports = { trackActivity, todayYyyyMmDd, currentYyyyMm };
