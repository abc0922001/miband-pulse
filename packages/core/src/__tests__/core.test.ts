import nodeCrypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  AsyncPulseDataReader,
  base64ToBytes,
  buildDailyOverview,
  buildDailyOverviewAsync,
  buildEncryptedRequest,
  buildTrends,
  buildTrendsAsync,
  bytesToBase64,
  bytesToHex,
  bytesToUtf8,
  calculateCardioFitness,
  calculateSleepAnalysis,
  computeClientSign,
  computeSignedNonce,
  dedupeStoredSleepRows,
  DEFAULT_USER_PROFILE,
  discoverRegion,
  loginWithPassword,
  md5,
  md5HexUpper,
  MiAuthExpiredError,
  MiDataClient,
  MiHttpRequest,
  MiHttpResponse,
  MiHttpTransport,
  normalizeMiRegion,
  parseHeartRateSamples,
  parsePrimaryWearableModel,
  parseRestingHeartRateSamples,
  parseSleepSessions,
  parseSpO2Samples,
  parseSportRecords,
  parseStepsRecords,
  pullMiFitnessBatch,
  PulseDataReader,
  rc4Transform,
  refreshSession,
  resolveWearableModelName,
  sanitizeDeviceModel,
  sha1,
  sha256,
  SimpleCookieJar,
  splitSetCookieHeaders,
  StoredSleepRow,
  utf8ToBytes,
} from '../index.js';

describe('@miband-pulse/core pure-JS crypto parity with node:crypto', () => {
  const vectors = [
    '',
    'a',
    'abc',
    'hello',
    'message digest',
    'abcdefghijklmnopqrstuvwxyz',
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',
    'POST&/app/v1/data/get_fitness_data_by_time&data={"key":"sleep","start_time":1700000000}&signedNonce123',
    'a'.repeat(55),
    'a'.repeat(56),
    'a'.repeat(64),
    'a'.repeat(128),
    '繁體中文小米手環測試數據 🚀 1234567890',
  ];

  it('matches node:crypto SHA-1 byte-for-byte on all vectors', () => {
    for (const v of vectors) {
      const expected = nodeCrypto.createHash('sha1').update(v, 'utf8').digest('hex');
      expect(bytesToHex(sha1(v))).toBe(expected);
    }
  });

  it('matches node:crypto SHA-256 byte-for-byte on all vectors', () => {
    for (const v of vectors) {
      const expected = nodeCrypto.createHash('sha256').update(v, 'utf8').digest('hex');
      expect(bytesToHex(sha256(v))).toBe(expected);
    }
  });

  it('matches node:crypto MD5 byte-for-byte on all vectors', () => {
    for (const v of vectors) {
      const expected = nodeCrypto.createHash('md5').update(v, 'utf8').digest('hex');
      expect(bytesToHex(md5(v))).toBe(expected);
      expect(md5HexUpper(v)).toBe(expected.toUpperCase());
    }
  });

  it('round-trips Base64 identically to Node Buffer for lengths 0..64', () => {
    for (let len = 0; len <= 64; len++) {
      const raw = new Uint8Array(len);
      for (let i = 0; i < len; i++) raw[i] = (i * 37 + 11) & 0xff;
      const b64 = bytesToBase64(raw);
      expect(b64).toBe(Buffer.from(raw).toString('base64'));
      expect(Array.from(base64ToBytes(b64))).toEqual(Array.from(raw));
    }
    expect(() => base64ToBytes('==')).toThrow();
    expect(() => base64ToBytes('A=')).toThrow();
    expect(() => base64ToBytes('AAAAA')).toThrow();
  });

  it('matches legacy signedNonce, clientSign, and buildEncryptedRequest outputs', () => {
    const ssec = Buffer.from('0123456789abcdef', 'utf8').toString('base64');
    const nonce = Buffer.from('abcdef012345', 'utf8').toString('base64');

    const expectedSignedNonce = nodeCrypto
      .createHash('sha256')
      .update(Buffer.concat([Buffer.from(ssec, 'base64'), Buffer.from(nonce, 'base64')]))
      .digest('base64');
    expect(computeSignedNonce(ssec, nonce)).toBe(expectedSignedNonce);

    const expectedClientSign = nodeCrypto
      .createHash('sha1')
      .update(`nonce=987654321&${ssec}`, 'utf8')
      .digest('base64');
    expect(computeClientSign('987654321', ssec)).toBe(expectedClientSign);

    const req = buildEncryptedRequest('/app/v1/data/test', ssec, '{"ok":true}', nonce);
    expect(req.signedNonce).toBe(expectedSignedNonce);
  });
});

describe('@miband-pulse/core HTTP cookie splitting & pluggable transport', () => {
  it('splits combined Set-Cookie headers while preserving commas inside Expires dates', () => {
    const combined =
      'passToken=tok_123; Domain=.xiaomi.com; Expires=Fri, 10 Dec 2027 03:00:00 GMT; Path=/, ' +
      'userId=998877; Domain=.xiaomi.com; Expires=Sat, 11 Dec 2027 03:00:00 GMT; Path=/, ' +
      'miothealth_serviceToken="svc_xyz"; Path=/; Secure';

    const parts = splitSetCookieHeaders(combined);
    expect(parts).toHaveLength(3);

    const jar = new SimpleCookieJar();
    jar.ingestSetCookies([combined], 'sts-hlth.io.mi.com');
    expect(jar.find('passToken')).toBe('tok_123');
    expect(jar.find('userId')).toBe('998877');
    expect(jar.findServiceToken()).toBe('svc_xyz');
  });

  it('executes full Xiaomi Passport login + STS redirect over a custom MiHttpTransport', async () => {
    const seenUrls: string[] = [];
    const ssec = bytesToBase64(utf8ToBytes('mock-ssecurity-16'));

    const mockTransport: MiHttpTransport = {
      async request(req: MiHttpRequest): Promise<MiHttpResponse> {
        seenUrls.push(req.url);
        if (req.url.includes('/pass/serviceLogin?')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: ['sdkRev=1; Domain=.xiaomi.com; Path=/'],
            text: '&&&START&&&{"_sign":"sig1","qs":"?sid=miothealth","callback":"https://sts-hlth.io.mi.com/healthapp/sts"}',
          };
        }
        if (req.url.includes('/pass/serviceLoginAuth2')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            setCookies: [
              'passToken=pt_long_lived; Domain=.xiaomi.com; Expires=Thu, 10 Dec 2027 00:00:00 GMT; Path=/, userId=123456; Domain=.xiaomi.com; Path=/',
            ],
            text:
              '&&&START&&&' +
              JSON.stringify({
                code: 0,
                userId: '123456',
                ssecurity: ssec,
                nonce: 1077953830783154176,
                location: 'https://sts-hlth.io.mi.com/healthapp/sts?p_idc=Singapore',
                cUserId: 'enc_user_1',
              }),
          };
        }
        if (req.url.startsWith('https://sts-hlth.io.mi.com/healthapp/sts')) {
          expect(req.redirect).toBe('manual');
          expect(req.url).toContain('clientSign=');
          return {
            status: 302,
            ok: false,
            headers: { location: 'https://sg.hlth.io.mi.com/healthapp/done' },
            setCookies: ['miothealth_serviceToken=svc_token_final; Domain=.io.mi.com; Path=/'],
            text: '',
          };
        }
        throw new Error(`Unexpected URL: ${req.url}`);
      },
    };

    const outcome = await loginWithPassword(
      'runner@example.com',
      'secret123',
      'wb_fixed_device',
      undefined,
      mockTransport,
    );
    expect(outcome.status).toBe('success');
    if (outcome.status === 'success') {
      expect(outcome.credentials.userId).toBe('123456');
      expect(outcome.credentials.serviceToken).toBe('svc_token_final');
      expect(outcome.credentials.passToken).toBe('pt_long_lived');
      expect(outcome.credentials.region).toBe('sg');
      expect(outcome.credentials.cUserId).toBe('enc_user_1');
    }
    expect(seenUrls).toHaveLength(3);
  });

  it('encrypts requests and decrypts responses in MiDataClient via custom MiHttpTransport', async () => {
    const ssecurity = bytesToBase64(utf8ToBytes('ssec-key-32-bytes-0123456789abcd'));
    const mockTransport: MiHttpTransport = {
      async request(req: MiHttpRequest): Promise<MiHttpResponse> {
        const params = new URLSearchParams(req.body ?? '');
        const nonce = params.get('_nonce')!;
        const data = params.get('data')!;
        const signedNonce = computeSignedNonce(ssecurity, nonce);
        const decodedReq = JSON.parse(bytesToUtf8(rc4Transform(signedNonce, base64ToBytes(data))));
        expect(decodedReq.key).toBe('heart_rate');

        const respPlain = JSON.stringify({
          code: 0,
          result: {
            data_list: [{ key: 'heart_rate', time: 1765200000, value: '{"bpm":68,"time":1765200000}' }],
            has_more: false,
          },
        });
        const encryptedResp = bytesToBase64(rc4Transform(signedNonce, utf8ToBytes(respPlain)));
        return {
          status: 200,
          ok: true,
          headers: {},
          setCookies: [],
          text: encryptedResp,
        };
      },
    };

    const client = new MiDataClient(
      {
        userId: '123',
        ssecurity,
        serviceToken: 'svc',
        passToken: 'pt',
        deviceId: 'wb_1',
        region: 'sg',
      },
      mockTransport,
    );

    const rows = await client.fetchAllByTime('heart_rate', 1765100000, 1765210000);
    expect(rows).toHaveLength(1);
    expect(rows[0].time).toBe(1765200000);
  });

  it('picks the shard with the newest data even when the CN login hint has stale legacy records', async () => {
    const ssecurity = bytesToBase64(utf8ToBytes('ssec-region-newest-01234567890'));
    const probedHosts: string[] = [];
    const seenTimeouts: Array<number | undefined> = [];

    const mockTransport: MiHttpTransport = {
      async request(req: MiHttpRequest): Promise<MiHttpResponse> {
        const host = new URL(req.url).host;
        probedHosts.push(host);
        seenTimeouts.push(req.timeoutMs);
        const params = new URLSearchParams(req.body ?? '');
        const signedNonce = computeSignedNonce(ssecurity, params.get('_nonce')!);
        const dataList =
          host === 'hlth.io.mi.com'
            ? [{ key: 'sleep', time: 1763441220, value: '{"duration":22}' }]
            : host === 'sg.hlth.io.mi.com'
              ? [{ key: 'sleep', time: 1796795160, value: '{"duration":420}' }]
              : [];
        const respPlain = JSON.stringify({ code: 0, result: { data_list: dataList } });
        return {
          status: 200,
          ok: true,
          headers: {},
          setCookies: [],
          text: bytesToBase64(rc4Transform(signedNonce, utf8ToBytes(respPlain))),
        };
      },
    };

    const region = await discoverRegion(
      {
        userId: '123',
        ssecurity,
        serviceToken: 'svc',
        passToken: 'pt',
        deviceId: 'wb_1',
        region: 'cn',
      },
      mockTransport,
      { nowSec: 1796800000 },
    );

    expect(region).toBe('sg');
    expect(probedHosts).toContain('hlth.io.mi.com');
    expect(probedHosts).toContain('sg.hlth.io.mi.com');
    expect(seenTimeouts.every((t) => t === 5000)).toBe(true);
  });

  it('resolves promptly after a fresh shard responds without stalling on an unreachable shard', async () => {
    const ssecurity = bytesToBase64(utf8ToBytes('ssec-region-grace-01234567890a'));
    const pendingTimers: Array<ReturnType<typeof setTimeout>> = [];

    const mockTransport: MiHttpTransport = {
      async request(req: MiHttpRequest): Promise<MiHttpResponse> {
        const host = new URL(req.url).host;
        if (host === 'ru.hlth.io.mi.com') {
          await new Promise<void>((resolve) => {
            pendingTimers.push(setTimeout(resolve, 4000));
          });
          throw new Error('Timed out');
        }
        const params = new URLSearchParams(req.body ?? '');
        const signedNonce = computeSignedNonce(ssecurity, params.get('_nonce')!);
        const dataList =
          host === 'hlth.io.mi.com'
            ? [{ key: 'sleep', time: 1763441220, value: '{}' }]
            : host === 'sg.hlth.io.mi.com'
              ? [{ key: 'sleep', time: 1796799000, value: '{}' }]
              : [];
        const respPlain = JSON.stringify({ code: 0, result: { data_list: dataList } });
        return {
          status: 200,
          ok: true,
          headers: {},
          setCookies: [],
          text: bytesToBase64(rc4Transform(signedNonce, utf8ToBytes(respPlain))),
        };
      },
    };

    const start = Date.now();
    const region = await discoverRegion(
      {
        userId: '123',
        ssecurity,
        serviceToken: 'svc',
        passToken: 'pt',
        deviceId: 'wb_1',
        region: 'cn',
      },
      mockTransport,
      { nowSec: 1796800000, freshGraceMs: 40 },
    );
    const elapsedMs = Date.now() - start;
    for (const t of pendingTimers) clearTimeout(t);

    expect(region).toBe('sg');
    expect(elapsedMs).toBeLessThan(1000);
  });

  it('probes remaining shards when the hint region has no data', async () => {
    const ssecurity = bytesToBase64(utf8ToBytes('ssec-region-fallback-0123456789a'));
    const probedHosts: string[] = [];

    const mockTransport: MiHttpTransport = {
      async request(req: MiHttpRequest): Promise<MiHttpResponse> {
        const host = new URL(req.url).host;
        probedHosts.push(host);
        if (host === 'ru.hlth.io.mi.com') {
          throw new Error('Network unreachable');
        }
        const params = new URLSearchParams(req.body ?? '');
        const signedNonce = computeSignedNonce(ssecurity, params.get('_nonce')!);
        const dataList =
          host === 'de.hlth.io.mi.com'
            ? [{ key: 'resting_heart_rate', time: 1765205000, value: '{"bpm":54}' }]
            : [];
        const respPlain = JSON.stringify({ code: 0, result: { data_list: dataList } });
        return {
          status: 200,
          ok: true,
          headers: {},
          setCookies: [],
          text: bytesToBase64(rc4Transform(signedNonce, utf8ToBytes(respPlain))),
        };
      },
    };

    const region = await discoverRegion(
      {
        userId: '123',
        ssecurity,
        serviceToken: 'svc',
        passToken: 'pt',
        deviceId: 'wb_1',
        region: 'sg',
      },
      mockTransport,
    );

    expect(region).toBe('de');
    expect(probedHosts).toContain('sg.hlth.io.mi.com');
    expect(probedHosts).toContain('de.hlth.io.mi.com');
  });
});

describe('@miband-pulse/core sync & async dashboard parity', () => {
  it('produces identical DailyOverview and TrendsResponse across sync and async readers', async () => {
    const date = '2026-12-09';
    const sleepRow = {
      startTime: 1765209600,
      endTime: 1765236600,
      date,
      durationMin: 440,
      deepMin: 95,
      lightMin: 240,
      remMin: 105,
      awakeMin: 10,
      efficiency: 96,
      stages: [],
      avgHrvMs: 64,
      minHrvMs: 48,
      maxHrvMs: 82,
      hrvAnalysisTimeSec: 1765236000,
      avgHr: 52,
    };
    const hrSamples = Array.from({ length: 30 }, (_, i) => ({
      timestamp: 1765240000 + i * 60,
      bpm: 142,
      source: 'heart_rate',
    }));

    const syncReader: PulseDataReader = {
      getUserProfile: () => ({ ...DEFAULT_USER_PROFILE, heightCm: 175, weightKg: 70 }),
      getSleepSessionsByDateRange: () => [sleepRow],
      getRestingHrRange: () => new Map([[date, 52]]),
      getHeartRateByDateRange: () => new Map([[date, hrSamples]]),
      getSpO2ByDateRange: () => new Map([[date, [97, 98]]]),
      getSpO2SamplesByTimestampRange: () => [97, 98],
      getStepsByDateRange: () => new Map([[date, 8420]]),
      getCaloriesByDateRange: () => new Map([[date, 410]]),
      getWorkoutsByDateRange: () => [],
    };

    const asyncReader: AsyncPulseDataReader = {
      getUserProfile: async () => syncReader.getUserProfile(),
      getSleepSessionsByDateRange: async (s, e, u) => syncReader.getSleepSessionsByDateRange(s, e, u),
      getRestingHrRange: async (s, e, u) => syncReader.getRestingHrRange(s, e, u),
      getHeartRateByDateRange: async (s, e, u) => syncReader.getHeartRateByDateRange(s, e, u),
      getSpO2ByDateRange: async (s, e, u) => syncReader.getSpO2ByDateRange(s, e, u),
      getSpO2SamplesByTimestampRange: async (s, e, u) =>
        syncReader.getSpO2SamplesByTimestampRange(s, e, u),
      getStepsByDateRange: async (s, e, u) => syncReader.getStepsByDateRange(s, e, u),
      getCaloriesByDateRange: async (s, e, u) => syncReader.getCaloriesByDateRange(s, e, u),
      getWorkoutsByDateRange: async (s, e, u) => syncReader.getWorkoutsByDateRange(s, e, u),
    };

    const syncOverview = buildDailyOverview(syncReader, date, 'Asia/Taipei');
    const asyncOverview = await buildDailyOverviewAsync(asyncReader, date, 'Asia/Taipei');
    expect(asyncOverview).toEqual(syncOverview);

    const syncTrends = buildTrends(syncReader, 14, date, 'default', 'Asia/Taipei');
    const asyncTrends = await buildTrendsAsync(asyncReader, 14, date, 'default', 'Asia/Taipei');
    expect(asyncTrends).toEqual(syncTrends);
    const lastTrend = syncTrends.points[syncTrends.points.length - 1];
    expect(lastTrend.date).toBe(date);
    expect(lastTrend.recoveryScore).toBe(syncOverview.recovery.score);
    expect(lastTrend.sleepScore).toBe(syncOverview.sleep.score);
    expect(lastTrend.strainPct).toBe(syncOverview.strain.strainPct);
    expect(syncTrends.cardioFitness.vo2Max).toBe(syncOverview.cardioFitness.vo2Max);
    expect(syncOverview.hasRecentWorkouts).toBe(false);
    expect(asyncOverview.hasRecentWorkouts).toBe(false);
    expect(syncOverview.recentWorkouts7d).toBe(0);
    expect(syncOverview.hasRecentHrv).toBe(true);
  });

  it('computes recentWorkouts7d and hasRecentHrv across sync and async readers', async () => {
    const today = '2026-12-10';
    const fourDaysAgo = '2026-12-06';
    const twentyDaysAgo = '2026-11-20';
    const makeWorkout = (date: string, startTime: number) => ({
      startTime,
      endTime: startTime + 2400,
      date,
      sportKey: 'running',
      category: 'outdoor_running',
      sportType: 1,
      durationSec: 2400,
      distanceM: 5200,
      calories: 380,
      avgHr: 152,
      maxHr: 174,
      minHr: 112,
      avgPaceSecPerKm: 461,
      maxSpeedKmh: 12.1,
      steps: 5600,
      avgCadence: 172,
      zonesSec: { warmup: 180, fatBurn: 420, aerobic: 1320, anaerobic: 480, extreme: 0 },
    });
    const workouts = [
      makeWorkout(fourDaysAgo, 1764980000),
      makeWorkout('2026-12-08', 1765152800),
      makeWorkout(twentyDaysAgo, 1763597600), // outside 7d window
    ];

    const syncReader: PulseDataReader = {
      getUserProfile: () => ({ ...DEFAULT_USER_PROFILE, heightCm: 175, weightKg: 70 }),
      getSleepSessionsByDateRange: () => [],
      getRestingHrRange: () => new Map(),
      getHeartRateByDateRange: () => new Map(),
      getSpO2ByDateRange: () => new Map(),
      getSpO2SamplesByTimestampRange: () => [],
      getStepsByDateRange: () => new Map(),
      getCaloriesByDateRange: () => new Map(),
      getWorkoutsByDateRange: () => workouts,
    };

    const asyncReader: AsyncPulseDataReader = {
      getUserProfile: async () => syncReader.getUserProfile(),
      getSleepSessionsByDateRange: async () => [],
      getRestingHrRange: async () => new Map(),
      getHeartRateByDateRange: async () => new Map(),
      getSpO2ByDateRange: async () => new Map(),
      getSpO2SamplesByTimestampRange: async () => [],
      getStepsByDateRange: async () => new Map(),
      getCaloriesByDateRange: async () => new Map(),
      getWorkoutsByDateRange: async () => workouts,
    };

    const syncOverview = buildDailyOverview(syncReader, today, 'Asia/Taipei');
    const asyncOverview = await buildDailyOverviewAsync(asyncReader, today, 'Asia/Taipei');

    expect(syncOverview.workouts).toEqual([]);
    expect(syncOverview.hasRecentWorkouts).toBe(true);
    expect(syncOverview.recentWorkouts7d).toBe(2);
    expect(syncOverview.hasRecentHrv).toBe(false);
    expect(asyncOverview).toEqual(syncOverview);
  });

  it('extracts and sanitizes public Xiaomi wearable models while rejecting virtual sources and PII', () => {
    expect(sanitizeDeviceModel('miwear.watch.q66gln')).toBe('miwear.watch.q66gln');
    expect(sanitizeDeviceModel('  MIWEAR.WATCH.M66NFC  ')).toBe('miwear.watch.m66nfc');
    expect(sanitizeDeviceModel('mihlth.xiaomi.fitness.phone')).toBeNull();
    expect(sanitizeDeviceModel('mihlth.xiaomi.fitness.app')).toBeNull();
    expect(sanitizeDeviceModel('mihlth.xiaomi.fitness.manually')).toBeNull();
    expect(sanitizeDeviceModel('hlth.gen_123456')).toBeNull();
    expect(sanitizeDeviceModel('9876543210')).toBeNull();
    expect(sanitizeDeviceModel('AA:BB:CC:DD:EE:FF')).toBeNull();
    expect(sanitizeDeviceModel("Chieh-Min's Band")).toBeNull();

    const model = parsePrimaryWearableModel([
      { model: 'mihlth.xiaomi.fitness.phone', status: 2, update_time: 9999 },
      { model: 'miwear.watch.m66nfc', status: 2, update_time: 5000 },
      { model: 'miwear.watch.q66gln', status: 1, update_time: 3000 },
      { model: 'mihlth.xiaomi.fitness.app', status: 1, update_time: 9999 },
    ]);
    expect(model).toBe('miwear.watch.q66gln');
    expect(resolveWearableModelName(model)).toBe('Xiaomi Smart Band 11 NFC');
    expect(resolveWearableModelName('miwear.watch.n66gl')).toBe('Xiaomi Smart Band 9');
    expect(resolveWearableModelName('miwear.watch.o66tc')).toBe('Xiaomi Smart Band 10 Ceramic');
    expect(resolveWearableModelName('lchz.watch.n65bgl')).toBe('Redmi Watch 5 Lite');
    expect(resolveWearableModelName('mijia.watch.o62')).toBe('Xiaomi Watch S4');
    expect(resolveWearableModelName('hmpace.watch.v7')).toBe('Xiaomi Smart Band 7');
    expect(resolveWearableModelName('hmpace.watch.v6nfc')).toBe('Mi Smart Band 6 NFC');
    // Generalized series prefix + variant suffix rules across miwear / mijia / lchz
    expect(resolveWearableModelName('miwear.watch.p65gln')).toBe('Redmi Watch 6 NFC');
    expect(resolveWearableModelName('miwear.watch.p65in')).toBe('Redmi Watch 6');
    expect(resolveWearableModelName('mijia.watch.p65gln')).toBe('Redmi Watch 6 NFC');
    expect(resolveWearableModelName('miwear.watch.o61gl')).toBe('Xiaomi Watch 5');
    expect(resolveWearableModelName('miwear.watch.o61gllte')).toBe('Xiaomi Watch 5 eSIM');
    expect(resolveWearableModelName('miwear.watch.p62gl')).toBe('Xiaomi Watch S5');
    expect(resolveWearableModelName('mijia.watch.ltep62')).toBe('Xiaomi Watch S5 eSIM');
    expect(resolveWearableModelName('miwear.watch.o63gl')).toBe('Xiaomi Watch S4 41mm');
    expect(resolveWearableModelName('miwear.watch.n67gln')).toBe('Xiaomi Smart Band 9 Pro NFC');
    expect(resolveWearableModelName('miwear.watch.q66glt')).toBe('Xiaomi Smart Band 11 Ceramic');
    expect(resolveWearableModelName('lchz.watch.n65cn')).toBe('Redmi Watch 4');
    expect(resolveWearableModelName('lchz.watch.n65ain')).toBe('Redmi Watch 5 Active');
    expect(resolveWearableModelName('mijia.watch.n62sgl')).toBe('Xiaomi Watch S4 Sport');
    expect(resolveWearableModelName('lchz.watch.m65sm')).toBe('Redmi Watch 3');
    // Uncatalogued future wearable falls back cleanly to its sanitized code
    expect(resolveWearableModelName('miwear.watch.r66gl')).toBe('miwear.watch.r66gl');
    // Virtual / PII inputs return null
    expect(resolveWearableModelName('mihlth.xiaomi.fitness.phone')).toBeNull();
    expect(resolveWearableModelName('9876543210')).toBeNull();
  });

  it('chunks multi-day fetchAllByTimeChunked requests and narrows incremental sync windows cleanly', async () => {
    const ssecurity = bytesToBase64(utf8ToBytes('core-chunk-test-key-0123456789'));
    const recordedRanges: Array<{ key: string; start: number; end: number }> = [];

    const transport: MiHttpTransport = {
      async request(req: MiHttpRequest): Promise<MiHttpResponse> {
        const params = new URLSearchParams(req.body ?? '');
        const signedNonce = computeSignedNonce(ssecurity, params.get('_nonce')!);
        const payload = JSON.parse(
          bytesToUtf8(rc4Transform(signedNonce, base64ToBytes(params.get('data')!))),
        ) as { key?: string; start_time?: number; end_time?: number };
        const key = req.url.includes('get_sport_records_by_time')
          ? 'sport_records'
          : req.url.includes('get_source_list')
            ? 'source_list'
            : (payload.key ?? 'unknown');
        if (payload.start_time != null && payload.end_time != null) {
          recordedRanges.push({ key, start: payload.start_time, end: payload.end_time });
        }

        const respPlain = JSON.stringify({
          code: 0,
          result: req.url.includes('get_sport_records_by_time')
            ? { sport_records: [], has_more: false }
            : req.url.includes('get_source_list')
              ? { list: [] }
              : {
                  data_list:
                    key === 'heart_rate' && payload.start_time != null
                      ? [{ key: 'heart_rate', time: payload.start_time + 60, value: JSON.stringify({ time: payload.start_time + 60, bpm: 72 }) }]
                      : [],
                  has_more: false,
                },
        });
        return {
          status: 200,
          ok: true,
          headers: {},
          setCookies: [],
          text: bytesToBase64(rc4Transform(signedNonce, utf8ToBytes(respPlain))),
        };
      },
    };

    const creds = {
      userId: '123',
      ssecurity,
      serviceToken: 'svc',
      passToken: 'pt',
      deviceId: 'wb_1',
      region: 'sg',
    };

    // 1. Multi-day chunked query (3 days, 1d chunks) issues 3 chunk calls and merges all rows
    const client = new MiDataClient(creds, transport);
    const end = 1765240000;
    const rows = await client.fetchAllByTimeChunked('heart_rate', end - 3 * 86_400, end, {
      chunkSec: 86_400,
      concurrency: 2,
    });
    expect(rows).toHaveLength(3);
    expect(recordedRanges.filter((r) => r.key === 'heart_rate')).toHaveLength(3);

    // 2. Incremental pullMiFitnessBatch narrows heart_rate to ~6h while keeping sleep/workouts >= 48h
    recordedRanges.length = 0;
    const nowSec = Math.floor(Date.now() / 1000);
    await pullMiFitnessBatch(creds, 7, 'Asia/Taipei', transport, { sinceSec: nowSec - 1800 });

    const hrCalls = recordedRanges.filter((r) => r.key === 'heart_rate');
    const sleepCalls = recordedRanges.filter((r) => r.key === 'sleep');
    const sportCalls = recordedRanges.filter((r) => r.key === 'sport_records');
    expect(hrCalls).toHaveLength(1);
    expect(hrCalls[0].end - hrCalls[0].start).toBeLessThan(8 * 3600);
    expect(sleepCalls[0].end - sleepCalls[0].start).toBeGreaterThanOrEqual(47 * 3600);
    expect(sportCalls[0].end - sportCalls[0].start).toBeGreaterThanOrEqual(47 * 3600);
  });

  it('throws on network outage instead of returning an empty batch, and detects plain-JSON HTTP 200 auth errors', async () => {
    const ssecurity = bytesToBase64(utf8ToBytes('core-err-test-key-012345678901'));
    const creds = {
      userId: '123',
      ssecurity,
      serviceToken: 'svc',
      passToken: 'pt',
      deviceId: 'wb_1',
      region: 'sg',
    };

    const offlineTransport: MiHttpTransport = {
      async request(): Promise<MiHttpResponse> {
        throw new Error('ECONNREFUSED');
      },
    };
    await expect(pullMiFitnessBatch(creds, 1, 'Asia/Taipei', offlineTransport)).rejects.toThrow(
      /Mi Fitness sync failed/i,
    );

    const plainAuthErrTransport: MiHttpTransport = {
      async request(): Promise<MiHttpResponse> {
        return {
          status: 200,
          ok: true,
          headers: {},
          setCookies: [],
          text: JSON.stringify({ code: 401, message: 'invalid serviceToken' }),
        };
      },
    };
    const client = new MiDataClient(creds, plainAuthErrTransport, 4_000);
    await expect(client.fetchAllByTime('heart_rate', 1000, 2000)).rejects.toThrow(
      /invalid serviceToken/i,
    );
  });

  it('normalizes cookie jar domains across leading dots so rotated passToken wins', () => {
    const jar = new SimpleCookieJar();
    jar.set('passToken', 'old_token', '.xiaomi.com');
    jar.ingestSetCookies(['passToken=new_token; Domain=xiaomi.com; Path=/'], 'account.xiaomi.com');
    expect(jar.find('passToken')).toBe('new_token');
    expect(jar.headerForHost('account.xiaomi.com')).toContain('passToken=new_token');

    // Host-only cookie must not leak to subdomains
    jar.ingestSetCookies(['hostOnly=secret; Path=/'], 'xiaomi.com');
    expect(jar.headerForHost('xiaomi.com')).toContain('hostOnly=secret');
    expect(jar.headerForHost('account.xiaomi.com')).not.toContain('hostOnly=secret');

    // RFC 6265: host-only EXPIRED cleanup on subdomain must NOT wipe parent domain cookie
    jar.ingestSetCookies(['passToken=EXPIRED; Path=/'], 'account.xiaomi.com');
    expect(jar.find('passToken')).toBe('new_token');
    expect(jar.headerForHost('account.xiaomi.com')).toContain('passToken=new_token');
  });

  it('throws MiAuthExpiredError when refreshSession lacks passToken or Passport rejects refresh', async () => {
    await expect(
      refreshSession({
        userId: '123',
        ssecurity: 's',
        serviceToken: 't',
        passToken: '',
        deviceId: 'wb_1',
        region: 'sg',
      }),
    ).rejects.toBeInstanceOf(MiAuthExpiredError);

    const rejectTransport: MiHttpTransport = {
      async request(): Promise<MiHttpResponse> {
        return {
          status: 200,
          ok: true,
          headers: {},
          setCookies: [],
          text: '&&&START&&&{"code":70016,"desc":"invalid passToken"}',
        };
      },
    };
    await expect(
      refreshSession(
        {
          userId: '123',
          ssecurity: 's',
          serviceToken: 't',
          passToken: 'expired_pt',
          deviceId: 'wb_1',
          region: 'sg',
        },
        rejectTransport,
      ),
    ).rejects.toBeInstanceOf(MiAuthExpiredError);
  });

  it('keeps loginRegion in discoverRegion when active shard times out and other shards are empty', async () => {
    const transport: MiHttpTransport = {
      async request(req: MiHttpRequest): Promise<MiHttpResponse> {
        if (req.url.includes('sg.hlth.io.mi.com')) {
          throw new Error('Request timeout');
        }
        return {
          status: 200,
          ok: true,
          headers: {},
          setCookies: [],
          text: JSON.stringify({ code: 0, result: { data_list: [] } }),
        };
      },
    };
    const ssecurity = bytesToBase64(utf8ToBytes('discover-keep-region-key-01234'));
    const region = await discoverRegion(
      {
        userId: '123',
        ssecurity,
        serviceToken: 'svc',
        passToken: 'pt',
        deviceId: 'wb_1',
        region: 'sg',
      },
      transport,
      { timeoutMs: 2_000, freshGraceMs: 10 },
    );
    expect(region).toBe('sg');
  });

  it('treats empty HTTP 200 body as retryable transient error rather than MiAuthExpiredError', async () => {
    const ssecurity = bytesToBase64(utf8ToBytes('empty-body-retry-key-012345678'));
    const creds = {
      userId: '123',
      ssecurity,
      serviceToken: 'svc',
      passToken: 'pt',
      deviceId: 'wb_1',
      region: 'sg',
    };
    let attempts = 0;
    const emptyTransport: MiHttpTransport = {
      async request(): Promise<MiHttpResponse> {
        attempts += 1;
        return { status: 200, ok: true, headers: {}, setCookies: [], text: '' };
      },
    };
    const client = new MiDataClient(creds, emptyTransport, 4_000);
    try {
      await client.fetchAllByTime('heart_rate', 1000, 2000);
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).not.toBeInstanceOf(MiAuthExpiredError);
      expect((err as Error).message).toMatch(/empty response/i);
    }
    expect(attempts).toBe(1);
  });

  it('guards normalizeMiRegion against prototype keys and parsers against NaN/negative sentinels', () => {
    expect(normalizeMiRegion('toString')).toBe('sg');
    expect(normalizeMiRegion('constructor')).toBe('sg');
    expect(normalizeMiRegion('__proto__')).toBe('sg');

    expect(parseHeartRateSamples([{ time: Number.NaN, value: JSON.stringify({ bpm: 70 }) }])).toHaveLength(0);
    expect(parseRestingHeartRateSamples([{ time: 0, value: JSON.stringify({ bpm: 55 }) }])).toHaveLength(0);
    expect(parseSpO2Samples([{ time: Number.POSITIVE_INFINITY, value: JSON.stringify({ spo2: 98 }) }])).toHaveLength(0);
    expect(parseStepsRecords([{ time: Number.NaN, value: JSON.stringify({ steps: 500 }) }])).toHaveLength(0);
    expect(
      parseSportRecords([{ key: 'run', time: Number.NaN, value: JSON.stringify({ duration: 1200 }) }]),
    ).toHaveLength(0);

    // Sleep donor stage merge + negative sentinel clamping
    const baseStart = 1765200000;
    const sessions = parseSleepSessions([
      {
        key: 'watch_night_sleep',
        time: baseStart,
        value: JSON.stringify({
          bedtime: baseStart,
          wake_up_time: baseStart + 7 * 3600,
          duration: 400,
          avg_hrv: 62,
          sleep_deep_duration: -1,
          sleep_light_duration: -1,
          sleep_rem_duration: -1,
          sleep_awake_duration: -1,
        }),
      },
      {
        key: 'sleep',
        time: baseStart + 30,
        value: JSON.stringify({
          bedtime: baseStart + 30,
          wake_up_time: baseStart + 7 * 3600,
          duration: 400,
          sleep_deep_duration: 90,
          sleep_light_duration: 210,
          sleep_rem_duration: 100,
          sleep_awake_duration: 20,
          sleep_efficiency: 95,
          items: [
            { start_time: baseStart + 30, end_time: baseStart + 3630, state: 3 },
            { start_time: baseStart + 3630, end_time: baseStart + 7 * 3600, state: 2 },
          ],
        }),
      },
    ]);
    expect(sessions).toHaveLength(1);
    expect(sessions[0].avgHrvMs).toBe(62);
    expect(sessions[0].deepMin).toBe(90);
    expect(sessions[0].lightMin).toBe(210);
    expect(sessions[0].remMin).toBe(100);
    expect(sessions[0].awakeMin).toBe(20);
    expect(sessions[0].stages.length).toBeGreaterThan(0);
  });

  it('anchors incremental steps/calories lookback to lastHrDataSec when delayed uploads lag behind sinceSec', async () => {
    const ssecurity = bytesToBase64(utf8ToBytes('inc-hourly-anchor-key-01234567'));
    const creds = {
      userId: '123',
      ssecurity,
      serviceToken: 'svc',
      passToken: 'pt',
      deviceId: 'wb_1',
      region: 'sg',
    };
    const recordedRanges: Array<{ key: string; start: number; end: number }> = [];
    const transport: MiHttpTransport = {
      async request(req: MiHttpRequest): Promise<MiHttpResponse> {
        const params = new URLSearchParams(req.body ?? '');
        const signedNonce = computeSignedNonce(ssecurity, params.get('_nonce') ?? '');
        const raw = bytesToUtf8(rc4Transform(signedNonce, base64ToBytes(params.get('data') ?? '')));
        const payload = JSON.parse(raw) as { key?: string; start_time?: number; end_time?: number };
        if (payload.key && payload.start_time != null && payload.end_time != null) {
          recordedRanges.push({ key: payload.key, start: payload.start_time, end: payload.end_time });
        }
        return {
          status: 200,
          ok: true,
          headers: {},
          setCookies: [],
          text: JSON.stringify({ code: 0, result: { data_list: [], has_more: false } }),
        };
      },
    };
    const nowSec = Math.floor(Date.now() / 1000);
    await pullMiFitnessBatch(creds, 7, 'Asia/Taipei', transport, {
      sinceSec: nowSec - 1800,
      lastHrDataSec: nowSec - 3 * 86_400,
    });
    const minStepsStart = Math.min(
      ...recordedRanges.filter((r) => r.key === 'steps').map((r) => r.start),
    );
    expect(nowSec - minStepsStart).toBeGreaterThanOrEqual(3 * 86_400);
  });

  it('dedupes overlapping stored sleep rows, handles split nights consistently, and keeps Today/Trends RHR parity', () => {
    const baseStart = 1765200000;
    const overlapRows: StoredSleepRow[] = [
      {
        date: '2026-12-10',
        startTime: baseStart,
        endTime: baseStart + 7 * 3600,
        durationMin: 400,
        deepMin: 0,
        lightMin: 0,
        remMin: 0,
        awakeMin: 0,
        efficiency: 92,
        stages: [],
        avgHrvMs: 65,
        minHrvMs: 48,
        maxHrvMs: 85,
        hrvAnalysisTimeSec: null,
        avgHr: 52,
      },
      {
        date: '2026-12-10',
        startTime: baseStart + 120,
        endTime: baseStart + 7 * 3600,
        durationMin: 400,
        deepMin: 95,
        lightMin: 205,
        remMin: 100,
        awakeMin: 18,
        efficiency: 95,
        stages: [{ startTime: baseStart + 120, endTime: baseStart + 3720, stage: 3 }],
        avgHrvMs: null,
        minHrvMs: null,
        maxHrvMs: null,
        hrvAnalysisTimeSec: null,
        avgHr: 52,
      },
    ];
    expect(dedupeStoredSleepRows(overlapRows)).toHaveLength(1);
    const analysis = calculateSleepAnalysis(overlapRows, 450);
    expect(analysis.durationMin).toBe(400);
    expect(analysis.deepMin).toBe(95);

    // NaN guards in calculateCardioFitness
    const fit = calculateCardioFitness({
      age: Number.NaN,
      sex: 'male',
      restingHrBaseline: 54,
      workouts: [
        {
          startTime: 1765200000,
          endTime: 1765201800,
          sportKey: 'outdoor_running',
          category: 'running',
          sportType: 1,
          durationSec: 1800,
          distanceM: Number.NaN,
          calories: 300,
          avgHr: Number.NaN,
          maxHr: null,
          minHr: null,
          avgPaceSecPerKm: null,
          maxSpeedKmh: null,
          steps: null,
          avgCadence: null,
          zonesSec: { warmup: 0, fatBurn: 0, aerobic: 0, anaerobic: 0, extreme: 0 },
        },
      ],
    });
    expect(fit.actualAge).toBe(30);
    expect(fit.method).toBe('insufficient');
    expect(fit.vo2Max).toBeNull();
    expect(fit.calibratedRunsCount).toBe(0);

    // Today vs 60D Trends parity when a baseline day 40 days back only has HR-p10 RHR
    const endDate = '2026-12-10';
    const d40 = '2026-10-31';
    const baseTs = Math.floor(Date.parse('2026-10-31T00:00:00Z') / 1000);
    const hrSamplesD40 = Array.from({ length: 20 }, (_, i) => ({
      timestamp: baseTs + i * 1800, // spans 9.5 hours (>= 6h)
      bpm: 48 + (i % 5),
    }));
    const reader: PulseDataReader = {
      getUserProfile: () => ({ ...DEFAULT_USER_PROFILE }),
      getSleepSessionsByDateRange: (start, end) =>
        end >= endDate && start <= endDate
          ? [
              // Split overnight sleep (160m + 30m awake + 160m = 320m)
              {
                date: endDate,
                startTime: 1765320000,
                endTime: 1765329600,
                durationMin: 160,
                deepMin: 40,
                lightMin: 80,
                remMin: 40,
                awakeMin: 5,
                efficiency: 94,
                stages: [{ startTime: 1765320000, endTime: 1765329600, stage: 2 }],
                avgHrvMs: 60,
                minHrvMs: 50,
                maxHrvMs: 70,
                hrvAnalysisTimeSec: null,
                avgHr: 54,
              },
              {
                date: endDate,
                startTime: 1765331400,
                endTime: 1765341000,
                durationMin: 160,
                deepMin: 35,
                lightMin: 85,
                remMin: 40,
                awakeMin: 5,
                efficiency: 94,
                stages: [{ startTime: 1765331400, endTime: 1765341000, stage: 4 }],
                avgHrvMs: null,
                minHrvMs: null,
                maxHrvMs: null,
                hrvAnalysisTimeSec: null,
                avgHr: 56,
              },
            ]
          : [],
      getRestingHrRange: () => new Map(),
      getHeartRateByDateRange: (start, end) => {
        const m = new Map<string, Array<{ timestamp: number; bpm: number }>>();
        if (start <= d40 && end >= d40) m.set(d40, hrSamplesD40);
        return m;
      },
      getSpO2ByDateRange: () => new Map(),
      getSpO2SamplesByTimestampRange: () => [97, 98],
      getStepsByDateRange: () => new Map(),
      getCaloriesByDateRange: () => new Map(),
      getWorkoutsByDateRange: (start, end) =>
        end >= endDate && start <= endDate
          ? [
              {
                date: endDate,
                startTime: 1765350000,
                endTime: 1765351800,
                sportKey: 'outdoor_running',
                category: 'running',
                sportType: 1,
                durationSec: 1800,
                distanceM: 3600,
                calories: 320,
                avgHr: 150,
                maxHr: 165,
                minHr: 115,
                avgPaceSecPerKm: 500,
                maxSpeedKmh: 9.0,
                steps: 4100,
                avgCadence: 142,
                zonesSec: { warmup: 60, fatBurn: 400, aerobic: 900, anaerobic: 400, extreme: 0 },
              },
            ]
          : [],
    };
    const today = buildDailyOverview(reader, endDate, 'UTC');
    const trends60 = buildTrends(reader, 60, endDate, undefined, 'UTC');
    const trends7 = buildTrends(reader, 7, endDate, undefined, 'UTC');
    const endPoint60 = trends60.points[trends60.points.length - 1];
    const endPoint7 = trends7.points[trends7.points.length - 1];

    expect(today.restingHrBpm).toBe(55); // weighted avg of split night 54 & 56
    expect(today.sleepWindow).toEqual({ startTime: 1765320000, endTime: 1765341000 });
    expect(today.sleepStages).toHaveLength(3); // segment1 + awake gap + segment2
    expect(today.recovery.score).toBe(endPoint60.recoveryScore);
    expect(today.recovery.score).toBe(endPoint7.recoveryScore);
    expect(today.cardioFitness.vo2Max).not.toBeNull();
    expect(today.cardioFitness.vo2Max).toBe(trends60.cardioFitness.vo2Max);
    expect(today.cardioFitness.vo2Max).toBe(trends7.cardioFitness.vo2Max);
    expect(today.workouts[0]?.vo2MaxEstimate).toBe(today.cardioFitness.vo2Max);
    expect(trends60.workouts[0]?.vo2MaxEstimate).toBe(today.cardioFitness.vo2Max);
  });
});
