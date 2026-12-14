import type { Hono } from 'hono';
import { buildDailyOverview, buildTrends, formatDateInTz } from '@miband-pulse/core';
import type { AppEnv, RouteDeps } from '../http/types.js';
import { isValidIsoCalendarDate, readJsonObject } from '../http/validation.js';

export function registerDashboardAndSettingsRoutes(app: Hono<AppEnv>, deps: RouteDeps): void {
  const { config, db, auth, scheduler, cache, bootNonce } = deps;

  app.get('/api/dashboard/today', (c) => {
    const userId = c.get('userId');
    const nowSec = Math.floor(Date.now() / 1000);
    const today = formatDateInTz(nowSec, config.timeZone);
    const hourBucket = Math.floor(nowSec / 3600);
    const ver = db.getDataVersion(userId);
    const syncing = scheduler.isSyncing(userId);
    const cacheKey = `today:${userId}:${today}:${hourBucket}:v${ver}:s${syncing ? 1 : 0}`;
    const etag = `W/"${bootNonce}:${cacheKey}"`;
    return cache.sendCachedJson(c, cacheKey, etag, userId, ver, () => {
      const overview = buildDailyOverview(db, today, config.timeZone, userId);
      return {
        ...overview,
        miConnected: db.hasMiCredentials(userId),
        syncStatus: db.getSyncStatus(userId),
        syncing,
      };
    });
  });

  app.get('/api/dashboard/day/:date', (c) => {
    const userId = c.get('userId');
    const date = c.req.param('date');
    if (!isValidIsoCalendarDate(date)) {
      return c.json({ error: 'Invalid date format. Expected valid YYYY-MM-DD.' }, 400);
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const today = formatDateInTz(nowSec, config.timeZone);
    const hourBucket = date === today ? Math.floor(nowSec / 3600) : 0;
    const ver = db.getDataVersion(userId);
    const syncing = scheduler.isSyncing(userId);
    const cacheKey = `day:${userId}:${date}:${today}:${hourBucket}:v${ver}:s${syncing ? 1 : 0}`;
    const etag = `W/"${bootNonce}:${cacheKey}"`;
    return cache.sendCachedJson(c, cacheKey, etag, userId, ver, () => {
      const overview = buildDailyOverview(db, date, config.timeZone, userId);
      return {
        ...overview,
        miConnected: db.hasMiCredentials(userId),
        syncStatus: db.getSyncStatus(userId),
        syncing,
      };
    });
  });

  app.get('/api/dashboard/trends', (c) => {
    const userId = c.get('userId');
    const rawDays = Number(c.req.query('days') ?? 30);
    const days = Math.min(
      90,
      Math.max(7, Number.isFinite(rawDays) && rawDays > 0 ? Math.round(rawDays) : 30),
    );
    const nowSec = Math.floor(Date.now() / 1000);
    const today = formatDateInTz(nowSec, config.timeZone);
    const hourBucket = Math.floor(nowSec / 3600);
    const ver = db.getDataVersion(userId);
    const cacheKey = `trends:${userId}:${days}:${today}:${hourBucket}:v${ver}`;
    const etag = `W/"${bootNonce}:${cacheKey}"`;
    return cache.sendCachedJson(c, cacheKey, etag, userId, ver, () =>
      buildTrends(db, days, today, userId, config.timeZone),
    );
  });

  // --- Optional iOS Shortcuts HRV Export Endpoint (scoped per user) ---

  app.get('/api/export/hrv', (c) => {
    const userId = c.get('userId');
    const days = Math.min(90, Math.max(1, Number(c.req.query('days') ?? 7) || 7));
    const endDate = formatDateInTz(Math.floor(Date.now() / 1000), config.timeZone);
    const startSec = Math.floor(Date.now() / 1000) - days * 86400;
    const startDate = formatDateInTz(startSec, config.timeZone);
    const sessions = db.getSleepSessionsByDateRange(startDate, endDate, userId);
    const samples = sessions
      .filter((s) => s.avgHrvMs != null)
      .map((s) => ({
        date: s.date,
        timestamp: s.hrvAnalysisTimeSec ?? s.endTime,
        isoTime: new Date((s.hrvAnalysisTimeSec ?? s.endTime) * 1000).toISOString(),
        hrvMs: s.avgHrvMs,
        minHrvMs: s.minHrvMs,
        maxHrvMs: s.maxHrvMs,
      }));
    return c.json({ unit: 'ms', count: samples.length, samples });
  });

  // --- Settings (scoped per user) ---

  app.get('/api/settings', (c) => {
    const userId = c.get('userId');
    return c.json({
      profile: db.getUserProfile(userId, config.syncIntervalMinutes),
      timeZone: config.timeZone,
      authRequired: auth.isAuthRequired(),
    });
  });

  app.put('/api/settings', async (c) => {
    const userId = c.get('userId');
    const parsedBody = await readJsonObject(c);
    if (!parsedBody.ok) {
      return c.json({ error: 'Invalid settings payload.' }, 400);
    }
    const updated = db.saveUserProfile(parsedBody.data, userId, config.syncIntervalMinutes);
    scheduler.updateInterval(updated.syncIntervalMinutes);
    return c.json({ ok: true, profile: updated });
  });
}
