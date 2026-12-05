import { describe, expect, it, vi } from 'vitest';
import * as fc from 'fast-check';

vi.mock('electron', () => ({
  app: {
    getVersion: () => '1.0.0',
    isPackaged: false,
    getPath: () => '/tmp',
    on: vi.fn(),
  },
}));

import { createTestDb } from './__tests__/test-db';
import {
  assertSchemaBuildCompatible,
  CURRENT_SCHEMA_VERSION,
  DATABASE_WRITER_IDENTITY_KEY,
  ensureSchema,
  ensureSchemaForBuild,
} from './schema';
import {
  SchemaMigrationNotAuthorizedError,
  SchemaVersionTooNewError,
} from './native-module-error';
import {
  databaseBackupCreatedAtMs,
  parseDatabaseBackupFilename,
} from './database-recovery';

function listSchemaObjects(db: ReturnType<typeof createTestDb>): Array<{ type: string; name: string }> {
  return db
    .prepare(
      `SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`
    )
    .all() as Array<{ type: string; name: string }>;
}

describe('SQLite schema migrations and build compatibility properties', () => {
  it('reaches CURRENT_SCHEMA_VERSION on fresh :memory: DB and is idempotent under repeated ensureSchema calls', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 4 }),
        fc.stringMatching(/^[a-z][a-z0-9_]{2,15}$/),
        fc.string({ maxLength: 40 }),
        (repeatCount, settingKey, settingValue) => {
          const db = createTestDb();
          try {
            ensureSchema(db, ':memory:');
            expect(db.pragma('user_version', { simple: true })).toBe(CURRENT_SCHEMA_VERSION);
            const initialObjects = listSchemaObjects(db);
            expect(initialObjects.length).toBeGreaterThan(0);

            db.prepare(
              `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, 1000)`
            ).run(settingKey, settingValue);

            for (let i = 0; i < repeatCount; i++) {
              ensureSchema(db, ':memory:');
              expect(db.pragma('user_version', { simple: true })).toBe(CURRENT_SCHEMA_VERSION);
              expect(listSchemaObjects(db)).toEqual(initialObjects);
              const row = db
                .prepare(`SELECT value FROM settings WHERE key = ?`)
                .get(settingKey) as { value: string } | undefined;
              expect(row?.value).toBe(settingValue);
            }
          } finally {
            db.close();
          }
        }
      ),
      { numRuns: 12 }
    );
  });

  it('assertSchemaBuildCompatible and ensureSchema fail closed on any future schema version without mutating DB', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: CURRENT_SCHEMA_VERSION + 1, max: CURRENT_SCHEMA_VERSION + 50_000 }),
        fc.boolean(),
        (futureVersion, migrationAllowed) => {
          const db = createTestDb();
          try {
            db.pragma(`user_version = ${futureVersion}`);
            const beforeObjects = listSchemaObjects(db);

            expect(() => assertSchemaBuildCompatible(db, { migrationAllowed })).toThrowError(
              SchemaVersionTooNewError
            );
            try {
              assertSchemaBuildCompatible(db, { migrationAllowed });
            } catch (err) {
              expect(err).toBeInstanceOf(SchemaVersionTooNewError);
              const typed = err as SchemaVersionTooNewError;
              expect(typed.dbVersion).toBe(futureVersion);
              expect(typed.supportedVersion).toBe(CURRENT_SCHEMA_VERSION);
            }

            expect(() => ensureSchema(db, ':memory:')).toThrowError(SchemaVersionTooNewError);
            expect(db.pragma('user_version', { simple: true })).toBe(futureVersion);
            expect(listSchemaObjects(db)).toEqual(beforeObjects);
          } finally {
            db.close();
          }
        }
      ),
      { numRuns: 60 }
    );
  });

  it('assertSchemaBuildCompatible rejects older schema versions when migrationAllowed is false and ensureSchemaForBuild records writer identity', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: CURRENT_SCHEMA_VERSION - 1 }),
        (olderVersion) => {
          const db = createTestDb();
          try {
            db.pragma(`user_version = ${olderVersion}`);
            expect(() => assertSchemaBuildCompatible(db, { migrationAllowed: false })).toThrowError(
              SchemaMigrationNotAuthorizedError
            );
            expect(db.pragma('user_version', { simple: true })).toBe(olderVersion);
          } finally {
            db.close();
          }
        }
      ),
      { numRuns: 50 }
    );

    fc.assert(
      fc.property(
        fc.stringMatching(/^\d+\.\d+\.\d+$/),
        fc.boolean(),
        fc.stringMatching(/^[a-f0-9]{8,16}$/),
        fc.integer({ min: 1, max: 2_000_000_000_000 }),
        (version, isReleaseBuild, fingerprint, writtenAt) => {
          const db = createTestDb();
          try {
            const writer = { version, isReleaseBuild, fingerprint, writtenAt };
            ensureSchemaForBuild(db, ':memory:', { migrationAllowed: true, writer });
            expect(db.pragma('user_version', { simple: true })).toBe(CURRENT_SCHEMA_VERSION);

            ensureSchemaForBuild(db, ':memory:', { migrationAllowed: false, writer });
            const stored = db
              .prepare(`SELECT value FROM settings WHERE key = ?`)
              .get(DATABASE_WRITER_IDENTITY_KEY) as { value: string } | undefined;
            expect(stored).toBeDefined();
            expect(JSON.parse(stored!.value)).toEqual({
              last_writer_version: version,
              last_writer_is_release: isReleaseBuild,
              last_writer_fingerprint: fingerprint,
              last_writer_at: writtenAt,
            });
          } finally {
            db.close();
          }
        }
      ),
      { numRuns: 10 }
    );
  });
});

describe('parseDatabaseBackupFilename and databaseBackupCreatedAtMs properties', () => {
  it('round-trips generated numeric and non-numeric backup filenames accurately', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000 }),
        fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER }),
        (schemaVersion, createdAtMs) => {
          const filename = `dnaforge-backup-v${schemaVersion}-${createdAtMs}.db`;
          expect(parseDatabaseBackupFilename(filename)).toEqual({
            schemaVersion,
            createdAtMs,
          });
          expect(databaseBackupCreatedAtMs(`/tmp/backups/${filename}`)).toBe(createdAtMs);
        }
      ),
      { numRuns: 150 }
    );

    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000 }),
        fc.stringMatching(/^[A-Za-z][A-Za-z0-9_-]{0,20}$/),
        (schemaVersion, token) => {
          const filename = `dnaforge-backup-v${schemaVersion}-${token}.db`;
          expect(parseDatabaseBackupFilename(filename)).toEqual({
            schemaVersion,
            createdAtMs: null,
          });
        }
      ),
      { numRuns: 100 }
    );
  });

  it('rejects arbitrary malformed backup filenames without throwing', () => {
    const validPattern = /^dnaforge-backup-v(\d+)-([^.]+)\.db$/;
    fc.assert(
      fc.property(
        fc.string({ maxLength: 80 }).filter((s) => !validPattern.test(s)),
        (malformed) => {
          expect(parseDatabaseBackupFilename(malformed)).toBeNull();
        }
      ),
      { numRuns: 150 }
    );
  });
});
