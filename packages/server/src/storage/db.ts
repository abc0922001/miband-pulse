import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  type CaloriesRecord,
  DEFAULT_USER_ID,
  DEFAULT_USER_PROFILE,
  type HeartRateSample,
  type MiCredentials,
  type PulseDataReader,
  type RestingHrSample,
  type SleepSession,
  type SpO2Sample,
  type StepsRecord,
  type StoredSleepRow,
  type StoredWorkoutRow,
  type StressSample,
  type SyncStatusInfo,
  type UserProfileSettings,
  type UserRole,
  type WorkoutRecord,
} from '@miband-pulse/core';
import { CredentialsRepository } from './credentialsRepo.js';
import { KvRepository } from './kvRepo.js';
import { MetricsRepository } from './metricsRepo.js';
import { runServerMigrations } from './migrations.js';
import {
  type StoredUserRow,
  type UserRecord,
  UserRepository,
  type UserSyncMetaRow,
} from './userRepo.js';

export {
  DEFAULT_USER_ID,
  DEFAULT_USER_PROFILE,
  type StoredSleepRow,
  type StoredUserRow,
  type StoredWorkoutRow,
  type SyncStatusInfo,
  type UserProfileSettings,
  type UserRecord,
  type UserRole,
  type UserSyncMetaRow,
};

/**
 * Thin SQLite storage facade composing `KvRepository`, `UserRepository`,
 * `CredentialsRepository`, and `MetricsRepository` while tracking per-user
 * `dataVersion` counters for ETag / response-cache invalidation.
 */
export class PulseDatabase implements PulseDataReader {
  readonly db: DatabaseSync;
  readonly kv: KvRepository;
  readonly users: UserRepository;
  readonly credentials: CredentialsRepository;
  readonly metrics: MetricsRepository;
  private readonly userDataVersion = new Map<string, number>();

  constructor(dbPath: string, masterKey: Buffer) {
    if (dbPath !== ':memory:') {
      const dir = path.dirname(dbPath);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      try {
        fs.chmodSync(dir, 0o700);
      } catch {
        // Best-effort directory permission hardening
      }
    }
    this.db = new DatabaseSync(dbPath);
    // Set busy_timeout BEFORE journal_mode = WAL so brief startup contention does not fail immediately.
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');

    const bump = (userId: string) => this.bumpDataVersion(userId);
    const onDeleteUser = (userId: string) => {
      this.userDataVersion.delete(userId);
    };

    this.kv = new KvRepository(this.db);
    this.users = new UserRepository(this.db, this.kv, masterKey, bump, onDeleteUser);
    this.credentials = new CredentialsRepository(this.db, this.kv, masterKey, bump);
    this.metrics = new MetricsRepository(this.db, this.kv, this.credentials, bump);

    runServerMigrations(
      this.db,
      (k) => this.kv.getKv(k),
      (k, v) => this.kv.setKv(k, v),
    );

    if (dbPath !== ':memory:') {
      for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
        try {
          if (fs.existsSync(file)) fs.chmodSync(file, 0o600);
        } catch {
          // Best-effort file permission hardening after WAL/SHM creation
        }
      }
    }
  }

  close(): void {
    this.db.close();
  }

  getDataVersion(userId = DEFAULT_USER_ID): number {
    return this.userDataVersion.get(userId) ?? 0;
  }

  private bumpDataVersion(userId = DEFAULT_USER_ID): void {
    this.userDataVersion.set(userId, (this.userDataVersion.get(userId) ?? 0) + 1);
  }

  // --- Anonymous instance identity & telemetry ---

  getInstanceInfo(): { id: string; createdAt: number } {
    return this.kv.getInstanceInfo();
  }

  getPendingTelemetryPeriods(periods: { day: string; month: string }): {
    install: boolean;
    daily: boolean;
    monthly: boolean;
  } {
    return this.kv.getPendingTelemetryPeriods(periods);
  }

  getLastTelemetryVersion(): string | null {
    return this.kv.getLastTelemetryVersion();
  }

  ackTelemetryPeriods(
    periods: { day: string; month: string },
    acked: { install?: boolean; daily?: boolean; monthly?: boolean; appVersion?: string },
  ): void {
    this.kv.ackTelemetryPeriods(periods, acked);
  }

  // --- Users, Profiles & Sync Status ---

  resetStaleSyncingStatuses(): void {
    this.users.resetStaleSyncingStatuses();
  }

  listUsers(): UserRecord[] {
    return this.users.listUsers();
  }

  listUsersWithSyncMeta(defaultSyncIntervalMinutes?: number): UserSyncMetaRow[] {
    return this.users.listUsersWithSyncMeta(defaultSyncIntervalMinutes);
  }

  getUserById(id: string): StoredUserRow | null {
    return this.users.getUserById(id);
  }

  getUserByUsername(username: string): StoredUserRow | null {
    return this.users.getUserByUsername(username);
  }

  countUsers(): number {
    return this.users.countUsers();
  }

  hasAnyUserPassword(): boolean {
    return this.users.hasAnyUserPassword();
  }

  createUser(input: {
    username: string;
    displayName: string;
    passwordHash?: string | null;
    role?: UserRole;
  }): UserRecord {
    return this.users.createUser(input);
  }

  updateUser(
    id: string,
    patch: {
      username?: string;
      displayName?: string;
      passwordHash?: string | null;
      role?: UserRole;
      expectedPasswordHash?: string | null;
    },
  ): UserRecord {
    return this.users.updateUser(id, patch);
  }

  deleteUser(id: string): boolean {
    return this.users.deleteUser(id);
  }

  getOrCreatePersonalApiToken(userId = DEFAULT_USER_ID): string {
    return this.users.getOrCreatePersonalApiToken(userId);
  }

  rotatePersonalApiToken(userId = DEFAULT_USER_ID): string {
    return this.users.rotatePersonalApiToken(userId);
  }

  findUserIdByPersonalApiToken(token: string): string | null {
    return this.users.findUserIdByPersonalApiToken(token);
  }

  getUserProfile(
    userId = DEFAULT_USER_ID,
    defaultSyncIntervalMinutes?: number,
  ): UserProfileSettings {
    return this.users.getUserProfile(userId, defaultSyncIntervalMinutes);
  }

  saveUserProfile(
    partial: Partial<UserProfileSettings>,
    userId = DEFAULT_USER_ID,
    defaultSyncIntervalMinutes?: number,
  ): UserProfileSettings {
    return this.users.saveUserProfile(partial, userId, defaultSyncIntervalMinutes);
  }

  getSyncStatus(userId = DEFAULT_USER_ID): SyncStatusInfo {
    return this.users.getSyncStatus(userId);
  }

  saveSyncStatus(status: SyncStatusInfo, userId = DEFAULT_USER_ID): void {
    this.users.saveSyncStatus(status, userId);
  }

  hasCustomSyncInterval(userId = DEFAULT_USER_ID): boolean {
    return this.users.hasCustomSyncInterval(userId);
  }

  // --- Mi Credentials ---

  saveMiCredentials(creds: MiCredentials, userId = DEFAULT_USER_ID): void {
    this.credentials.saveMiCredentials(creds, userId);
  }

  hasMiCredentials(userId = DEFAULT_USER_ID): boolean {
    return this.credentials.hasMiCredentials(userId);
  }

  loadMiCredentials(userId = DEFAULT_USER_ID): MiCredentials | null {
    return this.credentials.loadMiCredentials(userId);
  }

  clearMiCredentials(userId = DEFAULT_USER_ID): void {
    this.credentials.clearMiCredentials(userId);
  }

  getLastMiUserId(userId = DEFAULT_USER_ID): string | null {
    return this.credentials.getLastMiUserId(userId);
  }

  getStableDeviceId(userId = DEFAULT_USER_ID): string | null {
    return this.credentials.getStableDeviceId(userId);
  }

  clearStableDeviceId(userId = DEFAULT_USER_ID): void {
    this.credentials.clearStableDeviceId(userId);
  }

  // --- Metrics Writes & Maintenance ---

  getLatestHeartRateTimestamp(userId = DEFAULT_USER_ID): number | null {
    return this.metrics.getLatestHeartRateTimestamp(userId);
  }

  upsertHeartRateSamples(
    samples: HeartRateSample[],
    timeZone: string,
    userId = DEFAULT_USER_ID,
  ): number {
    return this.metrics.upsertHeartRateSamples(samples, timeZone, userId);
  }

  upsertRestingHr(samples: RestingHrSample[], userId = DEFAULT_USER_ID): number {
    return this.metrics.upsertRestingHr(samples, userId);
  }

  upsertSleepSessions(
    sessions: SleepSession[],
    timeZone: string,
    userId = DEFAULT_USER_ID,
  ): number {
    return this.metrics.upsertSleepSessions(sessions, timeZone, userId);
  }

  upsertSpO2(samples: SpO2Sample[], timeZone: string, userId = DEFAULT_USER_ID): number {
    return this.metrics.upsertSpO2(samples, timeZone, userId);
  }

  upsertStressSamples(
    samples: StressSample[],
    timeZone: string,
    userId = DEFAULT_USER_ID,
  ): number {
    return this.metrics.upsertStressSamples(samples, timeZone, userId);
  }

  upsertSteps(records: StepsRecord[], timeZone: string, userId = DEFAULT_USER_ID): number {
    return this.metrics.upsertSteps(records, timeZone, userId);
  }

  upsertWorkouts(records: WorkoutRecord[], timeZone: string, userId = DEFAULT_USER_ID): number {
    return this.metrics.upsertWorkouts(records, timeZone, userId);
  }

  upsertCalories(records: CaloriesRecord[], timeZone: string, userId = DEFAULT_USER_ID): number {
    return this.metrics.upsertCalories(records, timeZone, userId);
  }

  commitSyncBatch(
    batch: {
      heartRate: HeartRateSample[];
      restingHr: RestingHrSample[];
      sleep: SleepSession[];
      spo2: SpO2Sample[];
      stress?: StressSample[];
      steps: StepsRecord[];
      calories: CaloriesRecord[];
      workouts: WorkoutRecord[];
    },
    timeZone: string,
    userId: string,
    doneStatus: SyncStatusInfo,
    updatedCreds?: MiCredentials,
  ): void {
    this.metrics.commitSyncBatch(batch, timeZone, userId, doneStatus, updatedCreds);
  }

  clearHealthMetrics(userId = DEFAULT_USER_ID): void {
    this.metrics.clearHealthMetrics(userId);
  }

  pruneOldMetrics(cutoffDate: string, userId = DEFAULT_USER_ID): number {
    return this.metrics.pruneOldMetrics(cutoffDate, userId);
  }

  // --- Metrics Queries (`PulseDataReader`) ---

  getHeartRateByDate(date: string, userId = DEFAULT_USER_ID): HeartRateSample[] {
    return this.metrics.getHeartRateByDate(date, userId);
  }

  getHeartRateByDateRange(
    startDate: string,
    endDate: string,
    userId = DEFAULT_USER_ID,
  ): Map<string, HeartRateSample[]> {
    return this.metrics.getHeartRateByDateRange(startDate, endDate, userId);
  }

  getRestingHrRange(
    startDate: string,
    endDate: string,
    userId = DEFAULT_USER_ID,
  ): Map<string, number> {
    return this.metrics.getRestingHrRange(startDate, endDate, userId);
  }

  getSleepSessionsByDateRange(
    startDate: string,
    endDate: string,
    userId = DEFAULT_USER_ID,
  ): StoredSleepRow[] {
    return this.metrics.getSleepSessionsByDateRange(startDate, endDate, userId);
  }

  getSpO2ByDateRange(
    startDate: string,
    endDate: string,
    userId = DEFAULT_USER_ID,
  ): Map<string, number[]> {
    return this.metrics.getSpO2ByDateRange(startDate, endDate, userId);
  }

  getStressByDateRange(
    startDate: string,
    endDate: string,
    userId = DEFAULT_USER_ID,
  ): Map<string, StressSample[]> {
    return this.metrics.getStressByDateRange(startDate, endDate, userId);
  }

  getStepsByDateRange(
    startDate: string,
    endDate: string,
    userId = DEFAULT_USER_ID,
  ): Map<string, number> {
    return this.metrics.getStepsByDateRange(startDate, endDate, userId);
  }

  getHourlyStepsByDateRange(
    startDate: string,
    endDate: string,
    userId = DEFAULT_USER_ID,
  ): Map<string, Array<{ ts: number; steps: number }>> {
    return this.metrics.getHourlyStepsByDateRange(startDate, endDate, userId);
  }

  getWorkoutsByDateRange(
    startDate: string,
    endDate: string,
    userId = DEFAULT_USER_ID,
  ): StoredWorkoutRow[] {
    return this.metrics.getWorkoutsByDateRange(startDate, endDate, userId);
  }

  getSpO2SamplesByTimestampRange(
    startTs: number,
    endTs: number,
    userId = DEFAULT_USER_ID,
  ): number[] {
    return this.metrics.getSpO2SamplesByTimestampRange(startTs, endTs, userId);
  }

  getSpO2SamplesWithTimestampsByDateRange(
    startDate: string,
    endDate: string,
    userId = DEFAULT_USER_ID,
  ): SpO2Sample[] {
    return this.metrics.getSpO2SamplesWithTimestampsByDateRange(startDate, endDate, userId);
  }

  getCaloriesByDateRange(
    startDate: string,
    endDate: string,
    userId = DEFAULT_USER_ID,
  ): Map<string, number> {
    return this.metrics.getCaloriesByDateRange(startDate, endDate, userId);
  }
}
