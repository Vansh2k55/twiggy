// REST API: auth, profile, commerce, order tracking (SSE) and the Genie chat stream.
import express, { type Request, type Response, type NextFunction } from 'express';
import crypto from 'node:crypto';
import { createUser, issueToken, login, requireAuth, revokeToken, updateProfile } from './auth.ts';
import * as C from './domain/commerce.ts';
import { config, llmEnabled } from './config.ts';
import { CITIES } from './domain/geo.ts';
import { ALLERGENS, DIETS } from './domain/guards.ts';
import { runGenieTurn, getConversation } from './agent/genie.ts';

type H = (req: Request, res: Response) => Promise<unknown>;
const h = (fn: H) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);

// Tiny in-memory rate limiter (per IP) for unauthenticated endpoints.
const hits = new Map<string, { n: number; reset: number }>();
function limit(max: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const key = `${req.path}:${req.ip}`;
    const now = Date.now();
    const e = hits.get(key);
    if (!e || e.reset < now) hits.set(key, { n: 1, reset: now + windowMs });
    else if (++e.n > max) return void res.status(429).json({ error: 'rate_limited', message: 'Too many requests, slow down.' });
    next();
  };
}

const publicUser = (u: C.User) => ({ id: u.id, email: u.email, name: u.name, diet: u.diet, allergens: u.allergens, city: u.city, address: u.address, budget: u.budget });

export function apiRouter() {
  const r = express.Router();

  r.get('/health', (_req, res) => res.json({ ok: true, llm: llmEnabled() ? config.llmModel : 'offline-planner' }));
  r.get('/meta', (_req, res) => res.json({ cities: CITIES, diets: DIETS, allergens: ALLERGENS, high_value_threshold: config.highValueThreshold, llm: llmEnabled() ? config.llmModel : null }));

  // ---- Required contract: test token for automated evaluation ----
  r.post(
    '/eval/token',
    limit(120, 60_000),
    h(async (req, res) => {
      const b = req.body ?? {};
      const email = `eval-${crypto.randomBytes(6).toString('hex')}@eval.twiggy.local`;
      const id = await createUser(email, null, { name: b.name ?? 'Guest', diet: b.diet ?? 'nonveg', allergens: b.allergens ?? [], city: b.city ?? 'Bengaluru', budget: b.budget ?? 500, address: b.address }, true);
      res.json({ token: await issueToken(id), user_id: id });
    }),
  );

  // ---- Auth ----
  r.post(
    '/auth/signup',
    limit(20, 60_000),
    h(async (req, res) => {
      const { email, password, ...profile } = req.body ?? {};
      if (typeof email !== 'string' || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new C.CommerceError('invalid_email', 'Enter a valid email');
      if (typeof password !== 'string' || password.length < 8) throw new C.CommerceError('weak_password', 'Password must be at least 8 characters');
      const id = await createUser(email, password, profile);
      res.status(201).json({ token: await issueToken(id), user: publicUser(await C.getUser(id)) });
    }),
  );
  r.post(
    '/auth/login',
    limit(30, 60_000),
    h(async (req, res) => {
      const token = await login(req.body?.email ?? '', req.body?.password ?? '');
      res.json({ token });
    }),
  );
  r.post('/auth/logout', requireAuth, h(async (req, res) => (await revokeToken(req.token!), res.json({ ok: true }))));

  // ---- Profile ----
  r.get('/me', requireAuth, (req, res) => res.json(publicUser(req.user!)));
  r.put('/me', requireAuth, h(async (req, res) => res.json(publicUser(await updateProfile(req.user!.id, req.body ?? {})))));

  // ---- Catalogue ----
  const n = (v: unknown) => (v === undefined || v === '' ? undefined : Number(v));
  const b = (v: unknown) => (v === undefined ? undefined : v === 'true' || v === '1');
  r.get(
    '/restaurants',
    requireAuth,
    h(async (req, res) => {
      const q = req.query as Record<string, string>;
      res.json(
        await C.searchRestaurants(req.user!, {
          query: q.query || q.q,
          cuisine: q.cuisine,
          city: q.city,
          veg_only: b(q.veg_only),
          max_price: n(q.max_price),
          min_rating: n(q.min_rating),
          max_eta_minutes: n(q.max_eta_minutes),
          min_spice: n(q.min_spice),
          max_spice: n(q.max_spice),
          avoid_allergens: q.avoid_allergens ? q.avoid_allergens.split(',') : undefined,
          include_closed: b(q.include_closed),
          sort: q.sort as any,
          limit: n(q.limit),
        }),
      );
    }),
  );
  r.get('/restaurants/:id/menu', requireAuth, h(async (req, res) => res.json(await C.getMenu(req.user!, String(req.params.id), { only_safe: b(req.query.only_safe as string) }))));

  // ---- Cart ----
  r.get('/cart', requireAuth, h(async (req, res) => res.json(await C.viewCart(req.user!))));
  r.post('/cart/items', requireAuth, h(async (req, res) => res.json(await C.addToCart(req.user!, req.body?.dish_id, Number(req.body?.quantity ?? 1), req.body ?? {}))));
  r.patch('/cart/items/:dishId', requireAuth, h(async (req, res) => res.json(await C.updateCartItem(req.user!, String(req.params.dishId), Number(req.body?.quantity)))));
  r.delete('/cart', requireAuth, h(async (req, res) => res.json(await C.clearCart(req.user!))));

  // ---- Orders ----
  r.post('/orders/preview', requireAuth, h(async (req, res) => res.json(await C.previewOrder(req.user!))));
  r.post('/orders', requireAuth, h(async (req, res) => res.status(201).json(await C.placeOrder(req.user!, req.body?.confirmation_id, req.body?.acknowledge_high_value === true))));
  r.get('/orders', requireAuth, h(async (req, res) => res.json({ orders: await C.listOrders(req.user!), usual: await C.usualOrder(req.user!) })));
  r.get('/orders/:id', requireAuth, h(async (req, res) => res.json(await C.trackOrder(req.user!, String(req.params.id)))));
  r.post('/orders/:id/cancel', requireAuth, h(async (req, res) => res.json(await C.cancelOrder(req.user!, String(req.params.id)))));

  // G3: live order tracking pushed over SSE. Fetch-based client sends the bearer header.
  r.get(
    '/orders/:id/events',
    requireAuth,
    h(async (req, res) => {
      const user = req.user!;
      const id = String(req.params.id);
      const first = await C.trackOrder(user, id); // 404s before we start streaming
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      let last = '';
      const send = (o: any) => {
        if (o.status === last) return;
        last = o.status;
        res.write(`event: status\ndata: ${JSON.stringify(o)}\n\n`);
      };
      send(first);
      const timer = setInterval(async () => {
        try {
          const o = await C.trackOrder(user, id);
          send(o);
          if (o.status === 'DELIVERED' || o.status === 'CANCELLED') end();
          else res.write(': ping\n\n');
        } catch {
          end();
        }
      }, 1500);
      const end = () => {
        clearInterval(timer);
        res.end();
      };
      req.on('close', () => clearInterval(timer));
    }),
  );

  // ---- Genie chat (SSE stream of text, tool calls, cart and preview events) ----
  r.post(
    '/genie/chat',
    requireAuth,
    h(async (req, res) => {
      const message = String(req.body?.message ?? '').slice(0, 2000);
      if (!message.trim()) throw new C.CommerceError('empty_message', 'Say something to Genie');
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      const emit = (type: string, data: unknown) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
      try {
        await runGenieTurn({ user: req.user!, token: req.token!, conversationId: req.body?.conversation_id, message, emit, forceOffline: req.body?.mode === 'offline' });
      } catch (e: any) {
        console.error('[genie] turn failed', e);
        emit('error', { message: 'Genie hit an error. Please try again.' });
      }
      res.end();
    }),
  );
  r.get('/genie/conversations/:id', requireAuth, h(async (req, res) => res.json(await getConversation(req.user!.id, String(req.params.id)))));

  // ---- Errors ----
  r.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof C.CommerceError) return void res.status(err.status).json({ error: err.code, message: err.message, details: err.details });
    if (err?.type === 'entity.parse.failed') return void res.status(400).json({ error: 'bad_json', message: 'Body must be JSON' });
    console.error('[api] error', err);
    res.status(500).json({ error: 'internal', message: 'Internal error' });
  });
  return r;
}
