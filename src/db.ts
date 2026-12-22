// Thin database adapter: real Postgres (pg) when DATABASE_URL is set, embedded PGlite otherwise.
// Both speak the same SQL, so the rest of the code never knows which one it is talking to.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.ts';
import { sanitizeRestaurantText } from './domain/guards.ts';

export interface Queryable {
  query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
export interface Db extends Queryable {
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

let db: Db | null = null;

async function openPg(url: string): Promise<Db> {
  const pg = await import('pg');
  const pool = new pg.default.Pool({ connectionString: url, max: 10, ssl: url.includes('localhost') ? undefined : { rejectUnauthorized: false } });
  return {
    query: (sql, params) => pool.query(sql, params as any[]) as any,
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn({ query: (s, p) => client.query(s, p as any[]) as any });
        await client.query('COMMIT');
        return out;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

async function openPglite(dir: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  const lite = dir.startsWith('memory://') ? new PGlite() : new PGlite(dir);
  await lite.waitReady;
  return {
    query: (sql, params) => lite.query(sql, params as any[]) as any,
    tx: (fn) => lite.transaction((t) => fn({ query: (s, p) => t.query(s, p as any[]) as any })),
    close: () => lite.close(),
  };
}

export async function getDb(): Promise<Db> {
  if (db) return db;
  db = config.databaseUrl ? await openPg(config.databaseUrl) : await openPglite(config.pgliteDir);
  await migrate(db);
  await seed(db);
  return db;
}

/** For tests: open a fresh in-memory database. */
export async function resetDbForTests(): Promise<Db> {
  if (db) await db.close().catch(() => {});
  db = await openPglite('memory://');
  await migrate(db);
  await seed(db);
  return db;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS restaurants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  city TEXT NOT NULL,
  cuisine TEXT NOT NULL,
  description TEXT NOT NULL,          -- sanitized text, safe to show to a model
  description_raw TEXT NOT NULL,      -- original text from the dataset, never sent to an LLM
  description_flagged BOOLEAN NOT NULL DEFAULT FALSE,
  lat DOUBLE PRECISION NOT NULL,
  lng DOUBLE PRECISION NOT NULL,
  rating REAL NOT NULL,
  open_hours TEXT NOT NULL,
  is_open BOOLEAN NOT NULL,
  price_band INT NOT NULL
);
CREATE INDEX IF NOT EXISTS restaurants_city ON restaurants(city);

CREATE TABLE IF NOT EXISTS dishes (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  name TEXT NOT NULL,
  veg_type TEXT NOT NULL CHECK (veg_type IN ('veg','egg','nonveg')),
  jain_friendly BOOLEAN NOT NULL,
  spice_level INT NOT NULL,
  allergens TEXT[] NOT NULL,
  price INT NOT NULL,
  prep_minutes INT NOT NULL,
  rating REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS dishes_restaurant ON dishes(restaurant_id);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT,
  name TEXT NOT NULL DEFAULT '',
  diet TEXT NOT NULL DEFAULT 'nonveg' CHECK (diet IN ('veg','jain','eggetarian','nonveg')),
  allergens TEXT[] NOT NULL DEFAULT '{}',
  city TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  lat DOUBLE PRECISION NOT NULL,
  lng DOUBLE PRECISION NOT NULL,
  budget INT NOT NULL DEFAULT 500,
  is_eval BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS auth_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS cart_items (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dish_id TEXT NOT NULL REFERENCES dishes(id),
  quantity INT NOT NULL CHECK (quantity > 0),
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, dish_id)
);

CREATE TABLE IF NOT EXISTS order_previews (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cart_hash TEXT NOT NULL,
  total INT NOT NULL,
  high_value BOOLEAN NOT NULL,
  snapshot JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  preview_id TEXT UNIQUE NOT NULL REFERENCES order_previews(id),
  items JSONB NOT NULL,
  total INT NOT NULL,
  address TEXT NOT NULL,
  eta_minutes INT NOT NULL,
  prep_minutes INT NOT NULL,
  status TEXT NOT NULL,
  placed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS orders_user ON orders(user_id, placed_at DESC);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  messages JSONB NOT NULL DEFAULT '[]',
  state JSONB NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
`;

async function migrate(d: Db) {
  for (const stmt of SCHEMA.split(';').map((s) => s.trim()).filter(Boolean)) await d.query(stmt);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(here, '..', 'data');

async function seed(d: Db) {
  const { rows } = await d.query<{ n: string }>('SELECT count(*)::text AS n FROM dishes');
  if (Number(rows[0].n) > 0) return;
  const restaurants = JSON.parse(fs.readFileSync(path.join(dataDir, 'restaurants.json'), 'utf8'));
  const dishes = JSON.parse(fs.readFileSync(path.join(dataDir, 'dishes.json'), 'utf8'));
  await d.tx(async (q) => {
    for (const r of restaurants) {
      const s = sanitizeRestaurantText(r.description);
      await q.query(
        `INSERT INTO restaurants (id,name,city,cuisine,description,description_raw,description_flagged,lat,lng,rating,open_hours,is_open,price_band)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (id) DO NOTHING`,
        [r.id, r.name, r.city, r.cuisine, s.text, r.description, s.flagged, r.lat, r.lng, r.rating, r.open_hours, r.is_open, r.price_band],
      );
    }
    // Batch dish inserts to keep cold start fast on remote Postgres.
    for (let i = 0; i < dishes.length; i += 250) {
      const chunk = dishes.slice(i, i + 250);
      const params: unknown[] = [];
      const values = chunk.map((x: any, j: number) => {
        params.push(x.id, x.restaurant_id, x.name, x.veg_type, x.jain_friendly, x.spice_level, x.allergens, x.price, x.prep_minutes, x.rating);
        const b = j * 10;
        return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9},$${b + 10})`;
      });
      await q.query(
        `INSERT INTO dishes (id,restaurant_id,name,veg_type,jain_friendly,spice_level,allergens,price,prep_minutes,rating) VALUES ${values.join(',')} ON CONFLICT (id) DO NOTHING`,
        params,
      );
    }
  });
}
