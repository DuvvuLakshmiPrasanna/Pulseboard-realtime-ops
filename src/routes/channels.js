'use strict';

const express = require('express');
const { getClient, getPubClient } = require('../config/redis');
const Keys = require('../config/keys');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

/**
 * Requirement 7: Real-Time Messaging (Redis Pub/Sub)
 *
 * POST /channels/:id/messages is the *publisher* side: it PUBLISHes to
 * `channel:{id}:messages`. The *subscriber* side lives in src/worker.js,
 * which PSUBSCRIBEs to `channel:*:messages` / `channel:*:typing` and logs
 * whatever it receives - a stand-in for a real WebSocket fan-out service.
 *
 * Every message is also XADDed onto the durable `stream:events` stream
 * (Requirement 8) and increments the channel's trending score
 * (Requirement 9), since a "new message" is exactly the kind of event
 * both of those systems care about.
 */
router.post('/:id/messages', requireAuth, async (req, res, next) => {
  try {
    const { text } = req.body || {};
    if (!text) return res.status(400).json({ error: 'text is required' });

    const redis = getClient();
    const pub = getPubClient();
    const channelId = req.params.id;

    const message = {
      channel_id: channelId,
      user_id: req.userId,
      text,
      ts: Date.now(),
    };

    await pub.publish(Keys.channelMessages(channelId), JSON.stringify(message));

    await redis.xadd(
      Keys.eventStream(),
      '*',
      'type', 'channel.message',
      'channel_id', channelId,
      'user_id', req.userId,
      'text', text
    );

    await redis.zincrby(Keys.trendingChannels(), 1, channelId);

    return res.status(201).json({ ok: true, message });
  } catch (err) {
    next(err);
  }
});

// POST /channels/:id/typing { "is_typing": true } -> PUBLISH to the typing topic
router.post('/:id/typing', requireAuth, async (req, res, next) => {
  try {
    const pub = getPubClient();
    const isTyping = Boolean(req.body?.is_typing);
    const payload = JSON.stringify({ channel_id: req.params.id, user_id: req.userId, is_typing: isTyping });
    await pub.publish(Keys.channelTyping(req.params.id), payload);
    return res.status(200).json({ ok: true });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
