'use strict';

const Redis = require('ioredis');

require('dotenv').config();

const baseOptions = {
  host: process.env.REDIS_HOST || '127.0.0.1',
  port: parseInt(process.env.REDIS_PORT || '6379', 10),
  password: process.env.REDIS_PASSWORD || undefined,
  db: parseInt(process.env.REDIS_DB || '0', 10),
  maxRetriesPerRequest: 3,
  retryStrategy(times) {
    // Exponential backoff, capped at 5s - keeps containers resilient
    // while Redis is still starting up under docker-compose.
    return Math.min(times * 200, 5000);
  },
};

// A dedicated client is created for every distinct Redis "role".
// Redis connections used for SUBSCRIBE/PSUBSCRIBE cannot issue any other
// commands, so pub/sub always needs its own connection separate from the
// general-purpose command client.
let mainClient = null;
let pubClient = null;
let subClient = null;

function getClient() {
  if (!mainClient) {
    mainClient = new Redis(baseOptions);
    mainClient.on('error', (err) => console.error('[redis:main] error', err.message));
  }
  return mainClient;
}

function getPubClient() {
  if (!pubClient) {
    pubClient = new Redis(baseOptions);
    pubClient.on('error', (err) => console.error('[redis:pub] error', err.message));
  }
  return pubClient;
}

function getSubClient() {
  if (!subClient) {
    subClient = new Redis(baseOptions);
    subClient.on('error', (err) => console.error('[redis:sub] error', err.message));
  }
  return subClient;
}

async function closeAll() {
  await Promise.all([mainClient, pubClient, subClient].filter(Boolean).map((c) => c.quit()));
}

/**
 * Creates a brand-new, independent Redis connection using the same base
 * options. Needed for workers/schedulers that issue *blocking* commands
 * (BRPOP, XREADGROUP ... BLOCK) - a blocking connection can't be shared
 * with anything else that needs to run concurrently on it.
 */
function createConnection() {
  const client = new Redis(baseOptions);
  client.on('error', (err) => console.error('[redis:conn] error', err.message));
  return client;
}

module.exports = { getClient, getPubClient, getSubClient, createConnection, closeAll };
