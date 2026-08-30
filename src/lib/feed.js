'use strict';

const { getClient } = require('../config/redis');
const Keys = require('../config/keys');

/**
 * Requirement 3: Activity Feed
 *
 * LPUSH puts newest events at the head of the list, so LRANGE 0 N-1
 * naturally returns "most recent first" with no extra sorting. LTRIM
 * caps memory usage by discarding anything past FEED_MAX_ITEMS.
 */
async function pushFeedEvent(userId, event) {
  const redis = getClient();
  const max = parseInt(process.env.FEED_MAX_ITEMS || '100', 10);
  const entry = JSON.stringify({ ...event, ts: Date.now() });

  const multi = redis.multi();
  multi.lpush(Keys.feed(userId), entry);
  multi.ltrim(Keys.feed(userId), 0, max - 1);
  return multi.exec();
}

/**
 * Same as above but queued onto an existing MULTI() transaction instead of
 * executing immediately - used by the atomic "accept invitation" flow
 * (Requirement 17) so the feed write and the membership write commit or
 * fail together.
 */
function queueFeedEvent(multi, userId, event) {
  const max = parseInt(process.env.FEED_MAX_ITEMS || '100', 10);
  const entry = JSON.stringify({ ...event, ts: Date.now() });
  multi.lpush(Keys.feed(userId), entry);
  multi.ltrim(Keys.feed(userId), 0, max - 1);
  return multi;
}

async function getFeed(userId, limit = 100) {
  const redis = getClient();
  const raw = await redis.lrange(Keys.feed(userId), 0, limit - 1);
  return raw.map((item) => {
    try {
      return JSON.parse(item);
    } catch {
      return { raw: item };
    }
  });
}

module.exports = { pushFeedEvent, queueFeedEvent, getFeed };
