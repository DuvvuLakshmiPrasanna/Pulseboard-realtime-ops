'use strict';

require('dotenv').config();

const { createApp } = require('./app');
const { getClient, closeAll } = require('./config/redis');

const PORT = parseInt(process.env.PORT || '3000', 10);

async function main() {
  const redis = getClient();

  // Fail fast with a clear message if Redis is unreachable, rather than
  // silently accepting traffic that will error on every request.
  try {
    await redis.ping();
    console.log('[server] Connected to Redis');
  } catch (err) {
    console.error('[server] Could not reach Redis on startup:', err.message);
  }

  const app = createApp();
  const server = app.listen(PORT, () => {
    console.log(`[server] PulseBoard API listening on port ${PORT}`);
  });

  const shutdown = async (signal) => {
    console.log(`[server] Received ${signal}, shutting down gracefully...`);
    server.close(async () => {
      await closeAll();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main();
