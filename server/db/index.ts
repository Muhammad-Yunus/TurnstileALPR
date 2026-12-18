import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { Pool } from 'pg';
import { drizzle as drizzlePg, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { drizzle as drizzleSqlite, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as pgSchema from './schema.ts';
import * as sqliteSchema from './schema.sqlite.ts';

export type ActiveDialect = 'postgres' | 'sqlite';

export interface DbContext {
  dialect: ActiveDialect;
  pgDb?: NodePgDatabase<typeof pgSchema>;
  sqliteDb?: BetterSQLite3Database<typeof sqliteSchema>;
  pgPool?: Pool;
  sqliteConn?: Database.Database;
  connectionInfo: {
    requestedDialect: string;
    activeDialect: ActiveDialect;
    host?: string;
    port?: number;
    database?: string;
    pgError?: string;
  };
}

let cachedContext: DbContext | null = null;

async function ensurePostgresTables(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS gates (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      code TEXT NOT NULL UNIQUE,
      lane_direction TEXT NOT NULL DEFAULT 'IN',
      rtsp_url TEXT NOT NULL,
      webrtc_url TEXT NOT NULL,
      thumbnail_url TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'ONLINE',
      barrier_state TEXT NOT NULL DEFAULT 'CLOSED',
      modbus_host TEXT NOT NULL DEFAULT '127.0.0.1',
      modbus_port INTEGER NOT NULL DEFAULT 502,
      modbus_unit_id INTEGER NOT NULL DEFAULT 1,
      open_coil INTEGER NOT NULL DEFAULT 0,
      close_coil INTEGER NOT NULL DEFAULT 1,
      sensor_register INTEGER NOT NULL DEFAULT 100,
      barrier_hold_delay DOUBLE PRECISION NOT NULL DEFAULT 5.0,
      ocr_confidence_min DOUBLE PRECISION NOT NULL DEFAULT 0.85,
      auto_open_threshold DOUBLE PRECISION NOT NULL DEFAULT 0.90,
      reads_today INTEGER NOT NULL DEFAULT 0,
      last_ocr_confidence DOUBLE PRECISION,
      last_plate TEXT,
      last_vehicle_type TEXT,
      last_read_at TIMESTAMP,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS gates_status_idx ON gates(status);

    CREATE TABLE IF NOT EXISTS registered_vehicles (
      id SERIAL PRIMARY KEY,
      plate_number TEXT NOT NULL UNIQUE,
      owner_name TEXT NOT NULL,
      vehicle_type TEXT NOT NULL,
      vehicle_color_hex TEXT NOT NULL DEFAULT '#2B2D30',
      access_status TEXT NOT NULL DEFAULT 'REGISTERED',
      notes TEXT NOT NULL DEFAULT '',
      valid_until TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS parking_sessions (
      id SERIAL PRIMARY KEY,
      plate_number TEXT NOT NULL,
      vehicle_id INTEGER REFERENCES registered_vehicles(id) ON DELETE SET NULL,
      entry_gate_id INTEGER REFERENCES gates(id) ON DELETE SET NULL,
      exit_gate_id INTEGER REFERENCES gates(id) ON DELETE SET NULL,
      entry_time TIMESTAMP NOT NULL DEFAULT NOW(),
      exit_time TIMESTAMP,
      duration_seconds INTEGER,
      status TEXT NOT NULL DEFAULT 'IN_PARK',
      entry_snapshot_key TEXT,
      exit_snapshot_key TEXT
    );
    CREATE INDEX IF NOT EXISTS parking_sessions_plate_idx ON parking_sessions(plate_number);
    CREATE INDEX IF NOT EXISTS parking_sessions_status_idx ON parking_sessions(status);

    CREATE TABLE IF NOT EXISTS detection_logs (
      id SERIAL PRIMARY KEY,
      gate_id INTEGER NOT NULL REFERENCES gates(id) ON DELETE CASCADE,
      session_id INTEGER REFERENCES parking_sessions(id) ON DELETE SET NULL,
      plate_number TEXT NOT NULL,
      ocr_confidence DOUBLE PRECISION NOT NULL,
      vehicle_type TEXT NOT NULL,
      vehicle_color_hex TEXT NOT NULL DEFAULT '#2B2D30',
      vehicle_bbox_json TEXT NOT NULL,
      plate_bbox_json TEXT NOT NULL,
      full_frame_key TEXT NOT NULL,
      plate_crop_key TEXT NOT NULL,
      decision_status TEXT NOT NULL,
      modbus_action TEXT NOT NULL DEFAULT 'NONE',
      latency_ms INTEGER NOT NULL DEFAULT 0,
      detected_at TIMESTAMP NOT NULL DEFAULT NOW(),
      telemetry_json TEXT
    );
    CREATE INDEX IF NOT EXISTS detection_logs_gate_idx ON detection_logs(gate_id);
    CREATE INDEX IF NOT EXISTS detection_logs_plate_idx ON detection_logs(plate_number);
    CREATE INDEX IF NOT EXISTS detection_logs_detected_at_idx ON detection_logs(detected_at);

    CREATE UNIQUE INDEX IF NOT EXISTS parking_sessions_active_plate_uidx
      ON parking_sessions(plate_number) WHERE status = 'IN_PARK';

    CREATE TABLE IF NOT EXISTS system_logs (
      id SERIAL PRIMARY KEY,
      trace_id TEXT NOT NULL,
      level TEXT NOT NULL DEFAULT 'INFO',
      component TEXT NOT NULL,
      gate_id INTEGER REFERENCES gates(id) ON DELETE SET NULL,
      gate_code TEXT,
      message TEXT NOT NULL,
      context_json TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS system_logs_trace_idx ON system_logs(trace_id);
    CREATE INDEX IF NOT EXISTS system_logs_level_idx ON system_logs(level);
    CREATE INDEX IF NOT EXISTS system_logs_created_at_idx ON system_logs(created_at);
  `);
}

function ensureSqliteTables(sqlite: Database.Database): void {
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS gates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      code TEXT NOT NULL UNIQUE,
      lane_direction TEXT NOT NULL DEFAULT 'IN',
      rtsp_url TEXT NOT NULL,
      webrtc_url TEXT NOT NULL,
      thumbnail_url TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'ONLINE',
      barrier_state TEXT NOT NULL DEFAULT 'CLOSED',
      modbus_host TEXT NOT NULL DEFAULT '127.0.0.1',
      modbus_port INTEGER NOT NULL DEFAULT 502,
      modbus_unit_id INTEGER NOT NULL DEFAULT 1,
      open_coil INTEGER NOT NULL DEFAULT 0,
      close_coil INTEGER NOT NULL DEFAULT 1,
      sensor_register INTEGER NOT NULL DEFAULT 100,
      barrier_hold_delay REAL NOT NULL DEFAULT 5.0,
      ocr_confidence_min REAL NOT NULL DEFAULT 0.85,
      auto_open_threshold REAL NOT NULL DEFAULT 0.90,
      reads_today INTEGER NOT NULL DEFAULT 0,
      last_ocr_confidence REAL,
      last_plate TEXT,
      last_vehicle_type TEXT,
      last_read_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS gates_status_idx ON gates(status);

    CREATE TABLE IF NOT EXISTS registered_vehicles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plate_number TEXT NOT NULL UNIQUE,
      owner_name TEXT NOT NULL,
      vehicle_type TEXT NOT NULL,
      vehicle_color_hex TEXT NOT NULL DEFAULT '#2B2D30',
      access_status TEXT NOT NULL DEFAULT 'REGISTERED',
      notes TEXT NOT NULL DEFAULT '',
      valid_until TEXT
    );

    CREATE TABLE IF NOT EXISTS parking_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plate_number TEXT NOT NULL,
      vehicle_id INTEGER REFERENCES registered_vehicles(id) ON DELETE SET NULL,
      entry_gate_id INTEGER REFERENCES gates(id) ON DELETE SET NULL,
      exit_gate_id INTEGER REFERENCES gates(id) ON DELETE SET NULL,
      entry_time TEXT NOT NULL,
      exit_time TEXT,
      duration_seconds INTEGER,
      status TEXT NOT NULL DEFAULT 'IN_PARK',
      entry_snapshot_key TEXT,
      exit_snapshot_key TEXT
    );
    CREATE INDEX IF NOT EXISTS parking_sessions_plate_idx ON parking_sessions(plate_number);
    CREATE INDEX IF NOT EXISTS parking_sessions_status_idx ON parking_sessions(status);

    CREATE TABLE IF NOT EXISTS detection_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      gate_id INTEGER NOT NULL REFERENCES gates(id) ON DELETE CASCADE,
      session_id INTEGER REFERENCES parking_sessions(id) ON DELETE SET NULL,
      plate_number TEXT NOT NULL,
      ocr_confidence REAL NOT NULL,
      vehicle_type TEXT NOT NULL,
      vehicle_color_hex TEXT NOT NULL DEFAULT '#2B2D30',
      vehicle_bbox_json TEXT NOT NULL,
      plate_bbox_json TEXT NOT NULL,
      full_frame_key TEXT NOT NULL,
      plate_crop_key TEXT NOT NULL,
      decision_status TEXT NOT NULL,
      modbus_action TEXT NOT NULL DEFAULT 'NONE',
      latency_ms INTEGER NOT NULL DEFAULT 0,
      detected_at TEXT NOT NULL,
      telemetry_json TEXT
    );
    CREATE INDEX IF NOT EXISTS detection_logs_gate_idx ON detection_logs(gate_id);
    CREATE INDEX IF NOT EXISTS detection_logs_plate_idx ON detection_logs(plate_number);
    CREATE INDEX IF NOT EXISTS detection_logs_detected_at_idx ON detection_logs(detected_at);

    CREATE UNIQUE INDEX IF NOT EXISTS parking_sessions_active_plate_uidx
      ON parking_sessions(plate_number) WHERE status = 'IN_PARK';

    CREATE TABLE IF NOT EXISTS system_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trace_id TEXT NOT NULL,
      level TEXT NOT NULL DEFAULT 'INFO',
      component TEXT NOT NULL,
      gate_id INTEGER REFERENCES gates(id) ON DELETE SET NULL,
      gate_code TEXT,
      message TEXT NOT NULL,
      context_json TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS system_logs_trace_idx ON system_logs(trace_id);
    CREATE INDEX IF NOT EXISTS system_logs_level_idx ON system_logs(level);
    CREATE INDEX IF NOT EXISTS system_logs_created_at_idx ON system_logs(created_at);
  `);
}

export async function initDb(): Promise<DbContext> {
  if (cachedContext) return cachedContext;

  const requestedDialect = (process.env.DB_DIALECT || 'postgres').toLowerCase();
  const dbHost = process.env.DB_HOST?.trim();
  const dbPort = Number(process.env.DB_PORT || 5432);
  const dbName = process.env.DB_NAME?.trim() || 'turnstile_alpr';
  const dbUser = process.env.DB_USER?.trim() || 'postgres';
  const dbPassword = process.env.DB_PASSWORD ?? '';
  const dbSsl = process.env.DB_SSL === 'true';

  let pgError: string | undefined;

  if (requestedDialect === 'postgres' && (dbHost || process.env.DATABASE_URL)) {
    try {
      const pool = dbHost
        ? new Pool({
            host: dbHost,
            port: dbPort,
            database: dbName,
            user: dbUser,
            password: dbPassword,
            ssl: dbSsl ? { rejectUnauthorized: false } : false,
            connectionTimeoutMillis: 3000,
          })
        : new Pool({
            connectionString: process.env.DATABASE_URL,
            connectionTimeoutMillis: 3000,
          });

      await pool.query('SELECT 1');
      await ensurePostgresTables(pool);
      const pgDb = drizzlePg(pool, { schema: pgSchema });
      cachedContext = {
        dialect: 'postgres',
        pgDb,
        pgPool: pool,
        connectionInfo: {
          requestedDialect,
          activeDialect: 'postgres',
          host: dbHost || 'connection_url',
          port: dbPort,
          database: dbName,
        },
      };
      console.log(`[DB] Connected to PostgreSQL (${dbHost || 'DATABASE_URL'}:${dbPort}/${dbName}) via Drizzle ORM`);
      return cachedContext;
    } catch (err) {
      pgError = err instanceof Error ? err.message : String(err);
      const allowFallback = process.env.DB_ALLOW_SQLITE_FALLBACK !== 'false';
      if (!allowFallback) {
        throw new Error(
          `[DB] PostgreSQL connection failed (${pgError}) and DB_ALLOW_SQLITE_FALLBACK=false`
        );
      }
      console.warn(`[DB] PostgreSQL connection failed (${pgError}); using SQLite fallback`);
    }
  }

  const sqlitePath = path.resolve(
    process.cwd(),
    process.env.SQLITE_PATH || './data/turnstile_alpr.db'
  );
  fs.mkdirSync(path.dirname(sqlitePath), { recursive: true });
  const sqliteConn = new Database(sqlitePath);
  ensureSqliteTables(sqliteConn);
  const sqliteDb = drizzleSqlite(sqliteConn, { schema: sqliteSchema });
  cachedContext = {
    dialect: 'sqlite',
    sqliteDb,
    sqliteConn,
    connectionInfo: {
      requestedDialect,
      activeDialect: 'sqlite',
      database: sqlitePath,
      pgError,
    },
  };
  console.log(`[DB] Connected to SQLite (${sqlitePath}) via Drizzle ORM`);
  return cachedContext;
}

export function getDbSync(): DbContext {
  if (!cachedContext) {
    throw new Error('Database not initialized. Call initDb() first.');
  }
  return cachedContext;
}

export async function checkDbHealth(): Promise<{
  ok: boolean;
  latencyMs: number;
  error?: string;
}> {
  const started = performance.now();
  try {
    const ctx = getDbSync();
    if (ctx.dialect === 'postgres' && ctx.pgPool) {
      await ctx.pgPool.query('SELECT 1');
    } else if (ctx.sqliteConn) {
      ctx.sqliteConn.prepare('SELECT 1').get();
    }
    return { ok: true, latencyMs: Math.round(performance.now() - started) };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - started),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
