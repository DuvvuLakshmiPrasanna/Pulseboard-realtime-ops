'use strict';

require('dotenv').config();

const { v4: uuidv4 } = require('uuid');
const Keys = require('./config/keys');
const { getClient, closeAll } = require('./config/redis');

const RELEASE_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
else
  return 0
end
`;

/**
 * Requirement 10: Distributed Locking, demonstrated end-to-end.
 *
 * The Scheduler Service is exactly the kind of component that needs this:
 * if it's ever scaled to multiple replicas, only one replica should
 * actually run the "daily digest" job at a time. Every tick, each replica
 * races to SET lock:daily_digest <owner_token> NX EX <ttl>; only the
 * winner proceeds, does the work, then releases the lock (via a Lua
 * compare-and-delete so it can never release a lock it doesn't own).
 */
async function tryRunDailyDigest(redis) {
  const ttl = parseInt(process.env.DAILY_DIGEST_LOCK_TTL_SECONDS || '30', 10);
  const ownerToken = uuidv4();

  const acquired = await redis.set(Keys.lockDailyDigest(), ownerToken, 'NX', 'EX', ttl);

  if (!acquired) {
    console.log('[scheduler] Skipping tick - another instance holds lock:daily_digest');
    return;
  }

  console.log('[scheduler] Acquired lock:daily_digest - running daily digest job...');
  try {
    // Simulated work: aggregating stats, sending a nightly summary email,
    // cleaning up old data, etc.
    await new Promise((r) => setTimeout(r, 500));
    console.log('[scheduler] Daily digest job completed.');
  } finally {
    const released = await redis.eval(RELEASE_SCRIPT, 1, Keys.lockDailyDigest(), ownerToken);
    console.log(released ? '[scheduler] Released lock:daily_digest' : '[scheduler] Lock had already expired before release');
  }
}

async function main() {
  const redis = getClient();
  try {
    await redis.ping();
    console.log('[scheduler] Connected to Redis');
  } catch (err) {
    console.error('[scheduler] Could not reach Redis on startup:', err.message);
  }

  const intervalMs = parseInt(process.env.SCHEDULER_INTERVAL_MS || '15000', 10);
  console.log(`[scheduler] Attempting the daily digest job every ${intervalMs}ms`);

  const interval = setInterval(() => {
    tryRunDailyDigest(redis).catch((err) => console.error('[scheduler] Tick failed:', err.message));
  }, intervalMs);

  // Run once immediately on boot too.
  tryRunDailyDigest(redis).catch((err) => console.error('[scheduler] Initial tick failed:', err.message));

  const shutdown = async (signal) => {
    console.log(`[scheduler] Received ${signal}, shutting down...`);
    clearInterval(interval);
    await closeAll();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main();
