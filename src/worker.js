'use strict';

require('dotenv').config();

const Keys = require('./config/keys');
const { getClient, createConnection, closeAll } = require('./config/redis');

const GROUP = process.env.STREAM_CONSUMER_GROUP || 'workers';
const CONSUMER = process.env.STREAM_CONSUMER_NAME || 'worker-1';

/**
 * Requirement 7 (subscriber half): a conceptual subscriber service that
 * PSUBSCRIBEs to every channel's message/typing topics and logs what it
 * receives. In a real deployment this would fan messages out over
 * WebSockets; here it demonstrates that Pub/Sub delivery works end-to-end.
 */
async function startPubSubSubscriber() {
  const sub = createConnection();
  await sub.psubscribe('channel:*:messages', 'channel:*:typing');
  console.log('[worker:pubsub] Subscribed to channel:*:messages and channel:*:typing');

  sub.on('pmessage', (pattern, channel, message) => {
    console.log(`[worker:pubsub] <- ${channel}:`, message);
  });

  return sub;
}

/**
 * Requirement 8: Event Streaming via Redis Streams + consumer group.
 *
 * XREADGROUP lets multiple worker processes share the stream:events
 * backlog without double-processing entries (each entry goes to exactly
 * one consumer in the group). Every entry is XACKed after it's handled so
 * it's removed from the group's Pending Entries List.
 */
async function startStreamConsumer() {
  const client = createConnection();
  const streamKey = Keys.eventStream();

  try {
    // MKSTREAM creates the stream if it doesn't exist yet; '$' means
    // "only new entries from now on" for a fresh group.
    await client.xgroup('CREATE', streamKey, GROUP, '$', 'MKSTREAM');
    console.log(`[worker:stream] Created consumer group "${GROUP}" on ${streamKey}`);
  } catch (err) {
    if (!String(err.message).includes('BUSYGROUP')) {
      console.error('[worker:stream] Failed to create group:', err.message);
    } // BUSYGROUP just means the group already exists - safe to ignore.
  }

  console.log(`[worker:stream] Consumer "${CONSUMER}" listening on ${streamKey} (group "${GROUP}")`);

  let running = true;
  (async () => {
    while (running) {
      try {
        const response = await client.xreadgroup(
          'GROUP', GROUP, CONSUMER,
          'COUNT', 10,
          'BLOCK', 5000,
          'STREAMS', streamKey, '>'
        );

        if (!response) continue; // timed out, no new entries - loop again

        for (const [, entries] of response) {
          for (const [id, fields] of entries) {
            const record = {};
            for (let i = 0; i < fields.length; i += 2) record[fields[i]] = fields[i + 1];

            console.log(`[worker:stream] Processing event ${id}:`, record);

            // ... real event handling would happen here ...

            await client.xack(streamKey, GROUP, id);
          }
        }
      } catch (err) {
        console.error('[worker:stream] Read loop error:', err.message);
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  })();

  return { client, stop: () => { running = false; } };
}

/**
 * Requirement 18: Background Job Queue via a Redis List.
 *
 * BRPOP blocks until a job is available (pushed with LPUSH by the API
 * server), so the worker reacts immediately instead of polling.
 */
async function startJobQueueConsumer() {
  const client = createConnection();
  console.log(`[worker:jobs] Listening on queue "${Keys.jobQueue()}"`);

  let running = true;
  (async () => {
    while (running) {
      try {
        const result = await client.brpop(Keys.jobQueue(), 5);
        if (!result) continue; // timed out, loop again

        const [, raw] = result;
        let job;
        try {
          job = JSON.parse(raw);
        } catch {
          job = { type: 'unknown', payload: raw };
        }

        console.log(`[worker:jobs] Processing job ${job.id || '(no id)'} of type "${job.type}":`, job.payload);

        if (job.type === 'send_welcome_email') {
          console.log(`[worker:jobs] >> Simulated email: Welcome user ${job.payload?.user_id} to workspace ${job.payload?.workspace_id}!`);
        }
      } catch (err) {
        console.error('[worker:jobs] Read loop error:', err.message);
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  })();

  return { client, stop: () => { running = false; } };
}

async function main() {
  const redis = getClient();
  try {
    await redis.ping();
    console.log('[worker] Connected to Redis');
  } catch (err) {
    console.error('[worker] Could not reach Redis on startup:', err.message);
  }

  const pubsub = await startPubSubSubscriber();
  const streamConsumer = await startStreamConsumer();
  const jobConsumer = await startJobQueueConsumer();

  const shutdown = async (signal) => {
    console.log(`[worker] Received ${signal}, shutting down...`);
    streamConsumer.stop();
    jobConsumer.stop();
    await Promise.all([pubsub.quit(), streamConsumer.client.quit(), jobConsumer.client.quit()]);
    await closeAll();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main();
