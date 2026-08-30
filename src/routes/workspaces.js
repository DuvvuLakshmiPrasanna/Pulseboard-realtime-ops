'use strict';

const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { getClient } = require('../config/redis');
const Keys = require('../config/keys');
const { requireAuth } = require('../middleware/auth');
const { pushFeedEvent, queueFeedEvent } = require('../lib/feed');

const router = express.Router();

async function enqueueWelcomeEmailJob(redis, userId, workspaceId) {
  const job = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    type: 'send_welcome_email',
    payload: { user_id: userId, workspace_id: workspaceId },
    enqueued_at: new Date().toISOString(),
  };
  await redis.lpush(Keys.jobQueue(), JSON.stringify(job));
}

// Reverse index (not in the spec's key list, but needed to make SINTER
// over "workspaces two users share" possible/efficient) - documented in
// the README's key schema table.
const userWorkspacesKey = (userId) => `user:${userId}:workspaces`;

/**
 * POST /workspaces -> create a workspace
 * Stored as a Hash for the same reasons as user profiles (Requirement 6
 * pattern reused here for workspace metadata).
 */
router.post('/', requireAuth, async (req, res, next) => {
  try {
    const { name } = req.body || {};
    if (!name) return res.status(400).json({ error: 'name is required' });

    const redis = getClient();
    const id = uuidv4();
    await redis.hset(Keys.workspaceMeta(id), {
      id,
      name,
      created_by: req.userId,
      created_at: new Date().toISOString(),
    });
    // Creator automatically becomes the first member.
    await redis.sadd(Keys.workspaceMembers(id), req.userId);
    await redis.sadd(userWorkspacesKey(req.userId), id);

    return res.status(201).json({ id, name });
  } catch (err) {
    next(err);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const redis = getClient();
    const meta = await redis.hgetall(Keys.workspaceMeta(req.params.id));
    if (!meta || Object.keys(meta).length === 0) return res.status(404).json({ error: 'Workspace not found' });
    return res.status(200).json(meta);
  } catch (err) {
    next(err);
  }
});

/**
 * Requirement 5: Workspace Membership (Redis Set)
 * API: List Workspace Members (Requirement, "API: List Workspace Members")
 */

// POST /workspaces/:id/members  { "user_id": "..." } -> SADD (direct add, no invitation flow)
router.post('/:id/members', requireAuth, async (req, res, next) => {
  try {
    const userId = req.body?.user_id;
    if (!userId) return res.status(400).json({ error: 'user_id is required' });

    const redis = getClient();
    await redis.sadd(Keys.workspaceMembers(req.params.id), userId);
    await redis.sadd(userWorkspacesKey(userId), req.params.id);
    await pushFeedEvent(userId, { type: 'workspace.joined', workspace_id: req.params.id });
    // "send a welcome email notification when a user joins a workspace"
    await enqueueWelcomeEmailJob(redis, userId, req.params.id);

    return res.status(200).json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// DELETE /workspaces/:id/members/:userId -> SREM
router.delete('/:id/members/:userId', requireAuth, async (req, res, next) => {
  try {
    const redis = getClient();
    await redis.srem(Keys.workspaceMembers(req.params.id), req.params.userId);
    await redis.srem(userWorkspacesKey(req.params.userId), req.params.id);
    return res.status(200).json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// GET /workspaces/:id/members -> SMEMBERS   (API: List Workspace Members)
router.get('/:id/members', async (req, res, next) => {
  try {
    const redis = getClient();
    const members = await redis.smembers(Keys.workspaceMembers(req.params.id));
    return res.status(200).json(members);
  } catch (err) {
    next(err);
  }
});

// GET /workspaces/common/:userA/:userB -> SINTER of each user's workspace set
router.get('/common/:userA/:userB', async (req, res, next) => {
  try {
    const redis = getClient();
    const common = await redis.sinter(userWorkspacesKey(req.params.userA), userWorkspacesKey(req.params.userB));
    return res.status(200).json({ common_workspaces: common });
  } catch (err) {
    next(err);
  }
});

/**
 * Requirement 17: Transactions & Atomicity
 *
 * "Accepting a workspace invitation" touches two logically-independent
 * pieces of state - workspace membership and the invited user's activity
 * feed - and both must land together or not at all. We WATCH the
 * invitation record (optimistic locking: if someone else accepts/revokes
 * it concurrently, our transaction aborts instead of double-processing),
 * then queue both writes into one MULTI/EXEC block.
 */

// POST /workspaces/:id/invitations/:userId -> create a pending invitation
router.post('/:id/invitations/:userId', requireAuth, async (req, res, next) => {
  try {
    const redis = getClient();
    await redis.set(Keys.workspaceInvitation(req.params.id, req.params.userId), 'pending');
    return res.status(201).json({ status: 'pending' });
  } catch (err) {
    next(err);
  }
});

// POST /workspaces/:id/invitations/:userId/accept -> atomic accept
router.post('/:id/invitations/:userId/accept', requireAuth, async (req, res, next) => {
  const redis = getClient();
  const { id: workspaceId, userId } = req.params;
  const invitationKey = Keys.workspaceInvitation(workspaceId, userId);

  try {
    await redis.watch(invitationKey);
    const status = await redis.get(invitationKey);

    if (status !== 'pending') {
      await redis.unwatch();
      return res.status(409).json({ error: `Invitation is not pending (current status: ${status || 'none'})` });
    }

    const multi = redis.multi();
    multi.sadd(Keys.workspaceMembers(workspaceId), userId);
    multi.sadd(userWorkspacesKey(userId), workspaceId);
    multi.set(invitationKey, 'accepted');
    queueFeedEvent(multi, userId, { type: 'workspace.invitation_accepted', workspace_id: workspaceId });

    const execResult = await multi.exec();

    if (execResult === null) {
      // Another client modified the watched key between WATCH and EXEC.
      return res.status(409).json({ error: 'Invitation was modified concurrently, please retry' });
    }

    return res.status(200).json({ ok: true, workspace_id: workspaceId, user_id: userId, status: 'accepted' });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
