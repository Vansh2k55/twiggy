// Auth: scrypt-hashed passwords, opaque random bearer tokens stored as SHA-256 hashes.
// One token works for the REST API, the Genie chat and the MCP endpoint.
import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { getDb } from './db.ts';
import { CommerceError, getUser, type User } from './domain/commerce.ts';
import { DIETS, normalizeAllergens, type Diet } from './domain/guards.ts';
import { CITY_CENTERS, normalizeCity } from './domain/geo.ts';

const TOKEN_TTL_DAYS = 30;
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export function hashPassword(pw: string): string {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}
export function verifyPassword(pw: string, stored: string | null): boolean {
  if (!stored) return false;
  const [, saltHex, keyHex] = stored.split('$');
  const key = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), 32, { N: 16384, r: 8, p: 1 });
  const expected = Buffer.from(keyHex, 'hex');
  return expected.length === key.length && crypto.timingSafeEqual(expected, key);
}

export async function issueToken(userId: string): Promise<string> {
  const token = 'tw_' + crypto.randomBytes(24).toString('base64url');
  const db = await getDb();
  await db.query('INSERT INTO auth_tokens (token_hash,user_id,expires_at) VALUES ($1,$2,$3)', [sha256(token), userId, new Date(Date.now() + TOKEN_TTL_DAYS * 86400_000).toISOString()]);
  return token;
}

export async function userFromToken(token: string | undefined | null): Promise<User | null> {
  if (!token) return null;
  const db = await getDb();
  const { rows } = await db.query<{ user_id: string }>('SELECT user_id FROM auth_tokens WHERE token_hash=$1 AND expires_at > now()', [sha256(token)]);
  if (!rows[0]) return null;
  return getUser(rows[0].user_id);
}

export async function revokeToken(token: string) {
  const db = await getDb();
  await db.query('DELETE FROM auth_tokens WHERE token_hash=$1', [sha256(token)]);
}

export function bearer(req: Request): string | null {
  const h = req.headers.authorization;
  if (h && /^bearer\s+/i.test(h)) return h.replace(/^bearer\s+/i, '').trim();
  return null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: User;
      token?: string;
    }
  }
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const token = bearer(req);
  const user = await userFromToken(token).catch(() => null);
  if (!user) {
    res.status(401).set('WWW-Authenticate', 'Bearer').json({ error: 'unauthorized', message: 'Send Authorization: Bearer <token>. Get one from /api/auth/login or /api/eval/token.' });
    return;
  }
  req.user = user;
  req.token = token!;
  next();
}

// ---------- Profile validation ----------
export interface ProfileInput {
  name?: string;
  diet?: string;
  allergens?: string[];
  city?: string;
  address?: string;
  budget?: number;
  lat?: number;
  lng?: number;
}

export function validateProfile(p: ProfileInput, partial = false) {
  const out: Record<string, unknown> = {};
  if (p.diet !== undefined || !partial) {
    const diet = (p.diet ?? 'nonveg').toLowerCase().replace('non-veg', 'nonveg').replace('vegetarian', 'veg') as Diet;
    if (!DIETS.includes(diet)) throw new CommerceError('invalid_profile', `diet must be one of ${DIETS.join(', ')}`);
    out.diet = diet;
  }
  if (p.allergens !== undefined || !partial) {
    if (p.allergens !== undefined && !Array.isArray(p.allergens)) throw new CommerceError('invalid_profile', 'allergens must be an array');
    const raw = p.allergens ?? [];
    const norm = normalizeAllergens(raw);
    const unknown = raw.filter((a) => !normalizeAllergens([a]).length);
    if (unknown.length) throw new CommerceError('invalid_profile', `Unknown allergens: ${unknown.join(', ')}. Known: dairy, gluten, soy, peanut, tree_nut, egg, shellfish`);
    out.allergens = norm;
  }
  if (p.city !== undefined || !partial) {
    const city = normalizeCity(p.city);
    if (!city) throw new CommerceError('invalid_profile', `city must be one of ${Object.keys(CITY_CENTERS).join(', ')}`);
    out.city = city;
    const c = CITY_CENTERS[city];
    const latOk = typeof p.lat === 'number' && Math.abs(p.lat - c.lat) < 0.5 && typeof p.lng === 'number' && Math.abs(p.lng - c.lng) < 0.5;
    out.lat = latOk ? p.lat : c.lat;
    out.lng = latOk ? p.lng : c.lng;
  }
  if (p.budget !== undefined || !partial) {
    const b = Number(p.budget ?? 500);
    if (!Number.isFinite(b) || b < 50 || b > 100000) throw new CommerceError('invalid_profile', 'budget must be a number between 50 and 100000');
    out.budget = Math.round(b);
  }
  if (p.address !== undefined) out.address = String(p.address).slice(0, 300);
  if (p.name !== undefined) out.name = String(p.name).slice(0, 80);
  return out;
}

export async function createUser(email: string, password: string | null, profile: ProfileInput, isEval = false) {
  const v = validateProfile(profile);
  const id = 'u_' + crypto.randomBytes(8).toString('hex');
  const db = await getDb();
  try {
    await db.query(
      `INSERT INTO users (id,email,password_hash,name,diet,allergens,city,address,lat,lng,budget,is_eval) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [id, email.toLowerCase(), password ? hashPassword(password) : null, (v.name as string) ?? '', v.diet, v.allergens, v.city, (v.address as string) ?? `${v.city} city centre`, v.lat, v.lng, v.budget, isEval],
    );
  } catch (e: any) {
    if (String(e?.message).includes('unique') || e?.code === '23505') throw new CommerceError('email_taken', 'An account with this email already exists', 409);
    throw e;
  }
  return id;
}

export async function updateProfile(userId: string, profile: ProfileInput) {
  const v = validateProfile(profile, true);
  const keys = Object.keys(v);
  if (!keys.length) return getUser(userId);
  const db = await getDb();
  await db.query(`UPDATE users SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(', ')} WHERE id=$1`, [userId, ...keys.map((k) => v[k])]);
  return getUser(userId);
}

export async function login(email: string, password: string) {
  const db = await getDb();
  const { rows } = await db.query<{ id: string; password_hash: string }>('SELECT id,password_hash FROM users WHERE email=$1', [String(email).toLowerCase()]);
  // Constant-ish time: always run scrypt.
  const ok = verifyPassword(password, rows[0]?.password_hash ?? 'scrypt$00$00');
  if (!rows[0] || !ok) throw new CommerceError('invalid_credentials', 'Wrong email or password', 401);
  return issueToken(rows[0].id);
}
