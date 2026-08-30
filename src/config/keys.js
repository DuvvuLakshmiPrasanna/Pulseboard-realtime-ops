'use strict';

/**
 * Centralized Redis key-naming schema for PulseBoard.
 *
 * Convention: `object-type:id:attribute` (colon-delimited, lowercase).
 * Keeping every key builder in one place makes the schema easy to audit,
 * avoids typos/collisions, and gives us a single source of truth that
 * matches what's documented in the README.
 */
const Keys = {
  session: (token) => `session:${token}`,
  rateLimit: (userId, minuteTimestamp) => `rate_limit:${userId}:${minuteTimestamp}`,
  feed: (userId) => `feed:${userId}`,
  onlineUsers: () => 'online_users',
  workspaceMembers: (workspaceId) => `workspace:${workspaceId}:members`,
  workspaceMeta: (workspaceId) => `workspace:${workspaceId}`,
  workspaceInvitation: (workspaceId, userId) => `workspace:${workspaceId}:invitation:${userId}`,
  userProfile: (userId) => `user:${userId}`,
  userIndexByEmail: (email) => `user:by_email:${email.toLowerCase()}`,
  channelMessages: (channelId) => `channel:${channelId}:messages`,
  channelTyping: (channelId) => `channel:${channelId}:typing`,
  eventStream: () => 'stream:events',
  trendingChannels: () => 'trending:channels',
  reputationUsers: () => 'reputation:users',
  lockDailyDigest: () => 'lock:daily_digest',
  analyticsDau: (yyyyMmDd) => `analytics:dau:${yyyyMmDd}`,
  attendance: (userId, yyyyMm) => `attendance:${userId}:${yyyyMm}`,
  geoActiveUsers: () => 'geo:active_users',
  jobQueue: () => 'queue:jobs',
};

module.exports = Keys;
