'use strict';

const express = require('express');
const { getClient } = require('../config/redis');
const Keys = require('../config/keys');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

/**
 * Requirement 13: Geospatial Awareness (Redis GEO index, built on a
 * Sorted Set under the hood).
 */

// POST /geo/location { "longitude": ..., "latitude": ... } -> GEOADD
router.post('/location', requireAuth, async (req, res, next) => {
  try {
    const { longitude, latitude } = req.body || {};
    if (typeof longitude !== 'number' || typeof latitude !== 'number') {
      return res.status(400).json({ error: 'longitude and latitude (numbers) are required' });
    }

    const redis = getClient();
    await redis.geoadd(Keys.geoActiveUsers(), longitude, latitude, req.userId);
    return res.status(200).json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// GET /geo/nearby?longitude=..&latitude=..&radius_km=5 -> GEOSEARCH
router.get('/nearby', async (req, res, next) => {
  try {
    const longitude = parseFloat(req.query.longitude);
    const latitude = parseFloat(req.query.latitude);
    const radiusKm = parseFloat(req.query.radius_km || '5');

    if (Number.isNaN(longitude) || Number.isNaN(latitude)) {
      return res.status(400).json({ error: 'longitude and latitude query params are required' });
    }

    const redis = getClient();
    // GEOSEARCH FROMLONLAT lon lat BYRADIUS r km ASC WITHCOORD WITHDIST
    const results = await redis.geosearch(
      Keys.geoActiveUsers(),
      'FROMLONLAT', longitude, latitude,
      'BYRADIUS', radiusKm, 'km',
      'ASC',
      'WITHCOORD',
      'WITHDIST'
    );

    const nearby = results.map(([userId, distanceKm, [lon, lat]]) => ({
      user_id: userId,
      distance_km: Number(distanceKm),
      longitude: Number(lon),
      latitude: Number(lat),
    }));

    return res.status(200).json(nearby);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
