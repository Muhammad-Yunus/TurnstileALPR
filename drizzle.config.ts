import 'dotenv/config';
import { defineConfig } from 'drizzle-kit';

const dialect =
  (process.env.DB_DIALECT || 'postgres').toLowerCase() === 'sqlite'
    ? 'sqlite'
    : 'postgresql';

const dbHost = process.env.DB_HOST || 'localhost';
const dbPort = Number(process.env.DB_PORT || 5432);
const dbName = process.env.DB_NAME || 'turnstile_alpr';
const dbUser = process.env.DB_USER || 'postgres';
const dbPassword = process.env.DB_PASSWORD || '';
const dbSsl = process.env.DB_SSL === 'true';

export default defineConfig(
  dialect === 'sqlite'
    ? {
        schema: './server/db/schema.sqlite.ts',
        out: './drizzle/sqlite',
        dialect: 'sqlite',
        dbCredentials: {
          url: process.env.SQLITE_PATH || './data/turnstile_alpr.db',
        },
      }
    : {
        schema: './server/db/schema.ts',
        out: './drizzle/postgres',
        dialect: 'postgresql',
        dbCredentials: {
          host: dbHost,
          port: dbPort,
          database: dbName,
          user: dbUser,
          password: dbPassword,
          ssl: dbSsl,
        },
      }
);
