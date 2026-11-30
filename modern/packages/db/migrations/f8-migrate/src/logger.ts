/**
 * migration_log append-only logger.
 * En dry-run: solo stdout.
 * En commit: inserta en migration_log via Kysely + emite a stdout.
 */

export type Severity = 'INFO' | 'WARN' | 'ERROR';
export type Op = 'pre_check' | 'migrate' | 'post_check' | 'rollback';

export interface LogEntry {
  runId: string;
  collection: string;
  op: Op;
  severity: Severity;
  message?: string;
  payload?: Record<string, unknown>;
  countFs?: number;
  countPg?: number;
  skippedCount?: number;
  checksumFs?: string;
  checksumPg?: string;
  startedAt?: Date;
  endedAt?: Date;
}

export interface Logger {
  log(entry: LogEntry): Promise<void>;
}

/**
 * Logger stdout-only (dry-run).
 */
export function createStdoutLogger(): Logger {
  return {
    async log(entry: LogEntry): Promise<void> {
      const dur =
        entry.startedAt && entry.endedAt
          ? entry.endedAt.getTime() - entry.startedAt.getTime()
          : undefined;
      const line = {
        ts: new Date().toISOString(),
        run_id: entry.runId,
        coll: entry.collection,
        op: entry.op,
        sev: entry.severity,
        msg: entry.message ?? '',
        count_fs: entry.countFs,
        count_pg: entry.countPg,
        skipped: entry.skippedCount,
        checksum_fs: entry.checksumFs?.slice(0, 16),
        checksum_pg: entry.checksumPg?.slice(0, 16),
        duration_ms: dur,
      };
      // eslint-disable-next-line no-console
      console.log(JSON.stringify(line));
    },
  };
}

/**
 * Logger PG + stdout (commit).
 * El cliente se pasa como objeto con metodo insertMigrationLog.
 */
export function createPgLogger(pgClient: {
  insertMigrationLog(entry: LogEntry): Promise<void>;
}): Logger {
  const stdout = createStdoutLogger();
  return {
    async log(entry: LogEntry): Promise<void> {
      await stdout.log(entry);
      try {
        await pgClient.insertMigrationLog(entry);
      } catch (err) {
        // Nunca romper el flujo por falla de logging.
        // eslint-disable-next-line no-console
        console.error('WARN: migration_log insert failed:', err);
      }
    },
  };
}
