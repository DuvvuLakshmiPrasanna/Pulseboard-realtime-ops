'use strict';

const express = require('express');
const cors = require('cors');
const morgan = require('morgan');

const { getClient } = require('./config/redis');
const { rateLimit } = require('./middleware/rateLimit');

const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const presenceRoutes = require('./routes/presence');
const workspaceRoutes = require('./routes/workspaces');
const channelRoutes = require('./routes/channels');
const analyticsRoutes = require('./routes/analytics');
const geoRoutes = require('./routes/geo');
const lockRoutes = require('./routes/locks');
const feedRoutes = require('./routes/feed');
const jobRoutes = require('./routes/jobs');

function createApp() {
  const app = express();

  app.use(cors());
  app.use(express.json());
  app.use(morgan(process.env.NODE_ENV === 'test' ? 'tiny' : 'dev'));

  // Rate limiting applies globally (per authenticated user, falling back to
  // IP for anonymous requests) - Requirement 2.
  app.use(rateLimit);

  // GET /health -> pings Redis so container orchestrators / load balancers
  // can tell whether the service is actually usable, not just "the process
  // is running".
  app.get('/health', async (req, res) => {
    try {
      const redis = getClient();
      const pong = await redis.ping();
      return res.status(200).json({ status: 'ok', redis: pong });
    } catch (err) {
      return res.status(503).json({ status: 'unhealthy', error: err.message });
    }
  });

  app.get('/', (req, res) => {
    res.json({
      name: 'PulseBoard API',
      status: 'running',
      docs: 'See README.md for the full endpoint list.',
    });
  });

  app.use('/auth', authRoutes);
  app.use('/users', userRoutes);
  app.use('/presence', presenceRoutes);
  app.use('/workspaces', workspaceRoutes);
  app.use('/channels', channelRoutes);
  app.use('/analytics', analyticsRoutes);
  app.use('/geo', geoRoutes);
  app.use('/locks', lockRoutes);
  app.use('/feed', feedRoutes);
  app.use('/jobs', jobRoutes);

  // 404 handler
  app.use((req, res) => {
    res.status(404).json({ error: `No route for ${req.method} ${req.path}` });
  });

  // Central error handler
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error('[error]', err);
    res.status(err.status || 500).json({ error: err.message || 'Internal Server Error' });
  });

  return app;
}

module.exports = { createApp };
