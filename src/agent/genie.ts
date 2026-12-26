// Genie orchestrator. The LLM (or the offline planner) decides WHAT to put in the cart.
// Code decides WHEN an order is placed: place_order is never exposed to the model. It is called
// by this file only when the user's own next message is an explicit "yes" to a preview shown in
// this conversation (and a second "yes" for totals above the high-value threshold).
import crypto from 'node:crypto';
import { getDb } from '../db.ts';
import { config, llmEnabled } from '../config.ts';
import type { User } from '../domain/commerce.ts';
import { loadCatalogue, usualOrder } from '../domain/commerce.ts';
import { checkDish, isAffirmative, isNegative, mentionedAllergens } from '../domain/guards.ts';
import { connectMcp, type McpSession, type ToolOutcome } from './mcpClient.ts';
import { runLlmPlanner } from './llm.ts';
import { runOfflinePlanner } from './offline.ts';

export type Emit = (type: string, data: unknown) => void;

export interface PendingPreview {
  confirmation_id: string;
  total: number;
  high_value: boolean;
  second_confirm_asked?: boolean;
  expires_at: string;
}
export interface ConvState {
  pending?: PendingPreview | null;
  avoid_allergens?: string[];
  last_dish_id?: string;
  clarified?: boolean; // we already asked one clarifying question for the current request
  llmTurns?: any[][]; // compact LLM history, one array per turn
  offline?: Record<string, any>;
}
export interface DisplayMessage {
  role: 'user' | 'assistant';
  text: string;
  at: string;
  tools?: { name: string; ok: boolean }[];
}

export interface TurnContext {
  user: User;
  mcp: McpSession;
  state: ConvState;
  message: string;
  history: DisplayMessage[];
  emit: Emit;
  /** Execute a tool with tracing, cart/preview events and the place_order block. */
  tool: (name: string, args: Record<string, unknown>) => Promise<ToolOutcome>;
  say: (text: string) => void;
  spoken: () => boolean;
  usage: { prompt_tokens: number; completion_tokens: number; llm_calls: number };
  toolCalls: number;
}

export async function getConversation(userId: string, id: string) {
  const db = await getDb();
  const { rows } = await db.query('SELECT id, messages, state FROM conversations WHERE id=$1 AND user_id=$2', [id, userId]);
  if (!rows[0]) return { id, messages: [], pending: null };
  return { id, messages: rows[0].messages, pending: rows[0].state?.pending ?? null };
}

/** Tools that accept avoid_allergens; allergens mentioned in the chat are always merged in, by code. */
const AVOID_TOOLS = new Set(['search_restaurants', 'get_menu', 'add_to_cart']);
const CART_TOOLS = new Set(['add_to_cart', 'update_cart_item', 'clear_cart', 'view_cart']);

function summarize(name: string, r: ToolOutcome): string {
  if (!r.ok) return `${r.error?.code}: ${r.error?.message}`;
  const d = r.data;
  switch (name) {
    case 'search_restaurants':
      return `${d.count} restaurants in ${d.city}` + (d.restaurants?.length ? ` (top: ${d.restaurants.slice(0, 3).map((x: any) => x.name).join(', ')})` : '');
    case 'get_menu':
      return `${d.restaurant?.name}: ${d.dishes?.length} dishes, ${d.dishes?.filter((x: any) => x.safe_for_you).length} safe for you`;
    case 'add_to_cart':
    case 'update_cart_item':
    case 'clear_cart':
    case 'view_cart':
      return d.empty ? 'cart is empty' : `${d.item_count} item(s) from ${d.restaurant?.name}, ₹${d.total}, ETA ${d.eta_minutes} min`;
    case 'preview_order':
      return `preview ₹${d.total}, ETA ${d.eta_minutes} min, id ${d.confirmation_id}${d.high_value ? ' (high value)' : ''}`;
    case 'place_order':
      return `order ${d.order_id} ${d.status}`;
    case 'track_order':
    case 'cancel_order':
      return `order ${d.order_id}: ${d.status}`;
    default:
      return 'ok';
  }
}

export async function runGenieTurn(opts: { user: User; token: string; conversationId?: string; message: string; emit: Emit; forceOffline?: boolean }) {
  const { user, token, message, emit } = opts;
  const started = Date.now();
  const db = await getDb();
  let convId = typeof opts.conversationId === 'string' && /^c_[a-f0-9]{16}$/.test(opts.conversationId) ? opts.conversationId : '';
  let history: DisplayMessage[] = [];
  let state: ConvState = {};
  if (convId) {
    const { rows } = await db.query('SELECT messages, state FROM conversations WHERE id=$1 AND user_id=$2', [convId, user.id]);
    if (rows[0]) {
      history = rows[0].messages;
      state = rows[0].state ?? {};
    } else convId = '';
  }
  if (!convId) {
    convId = 'c_' + crypto.randomBytes(8).toString('hex');
    await db.query('INSERT INTO conversations (id,user_id) VALUES ($1,$2)', [convId, user.id]);
  }
  emit('conversation', { id: convId });

  const mcp = await connectMcp(token);
  let replyText = '';
  let cartChanged = false; // did a planner already edit the cart this turn?
  let llmFailed = false;
  const usedTools: { name: string; ok: boolean }[] = [];
  const ctx: TurnContext = {
    user,
    mcp,
    state,
    message,
    history,
    emit,
    usage: { prompt_tokens: 0, completion_tokens: 0, llm_calls: 0 },
    toolCalls: 0,
    spoken: () => replyText.trim().length > 0,
    say(text) {
      replyText += text;
      emit('text', { delta: text });
    },
    async tool(name, args) {
      // GUARDRAIL: the planner can never place an order.
      if (name === 'place_order') {
        const r = { ok: false, data: null, error: { code: 'not_allowed', message: 'Genie cannot place orders itself. Call preview_order and ask the user to reply "yes"; the app places the order after that.' } };
        emit('tool_result', { name, ok: false, summary: r.error.message });
        return r;
      }
      if (AVOID_TOOLS.has(name) && state.avoid_allergens?.length) args = { ...args, avoid_allergens: [...new Set([...((args.avoid_allergens as string[]) ?? []), ...state.avoid_allergens])] };
      ctx.toolCalls++;
      const id = crypto.randomBytes(4).toString('hex');
      emit('tool_call', { id, name, args });
      const t0 = Date.now();
      const r = (name === 'preview_order' && (await chatAllergenConflict(ctx))) || (await mcp.call(name, args));
      usedTools.push({ name, ok: r.ok });
      emit('tool_result', { id, name, ok: r.ok, ms: Date.now() - t0, summary: summarize(name, r), data: r.ok ? r.data : r.error });
      if (r.ok && CART_TOOLS.has(name)) emit('cart', r.data);
      if (r.ok && name === 'preview_order') {
        state.pending = { confirmation_id: r.data.confirmation_id, total: r.data.total, high_value: r.data.high_value, expires_at: r.data.expires_at };
        emit('preview', r.data);
      }
      if (r.ok && (name === 'add_to_cart' || name === 'update_cart_item')) cartChanged = true;
      if (r.ok && name === 'add_to_cart') state.last_dish_id = String(args.dish_id);
      return r;
    },
  };

  try {
    const handled = await confirmationGate(ctx);
    if (handled && state.llmTurns) state.llmTurns = [...state.llmTurns, [{ role: 'user', content: message }, { role: 'assistant', content: replyText }]].slice(-6);
    if (!handled) {
      const mentioned = mentionedAllergens(message);
      if (mentioned.length) state.avoid_allergens = [...new Set([...(state.avoid_allergens ?? []), ...mentioned])];
      let usedLlm = false;
      if (llmEnabled() && !opts.forceOffline) {
        try {
          await runLlmPlanner(ctx);
          usedLlm = true;
        } catch (e: any) {
          llmFailed = true;
          console.warn('[genie] LLM planner failed, falling back to offline planner:', e?.status ?? '', e?.message ?? e);
          if (!replyText) emit('notice', { message: 'LLM unavailable, using Genie offline mode.' });
        }
      }
      if (!usedLlm && !state.pending) {
        if (replyText) ctx.say('\n\n');
        // If the LLM died after editing the cart, preview that cart. Replanning would add a second dish.
        if (llmFailed && cartChanged) {
          const pr = await ctx.tool('preview_order', {});
          ctx.say(pr.ok ? previewText(pr.data) : pr.error!.message);
        } else await runOfflinePlanner(ctx);
      }
      // If a preview was produced this turn, make sure the user is asked for an explicit yes.
      if (state.pending && !/\byes\b|haan/i.test(replyText)) ctx.say(`\n\nReply **yes** to place this order for ₹${state.pending.total}, or tell me what to change.`);
    }
    const cart = await mcp.call('view_cart', {});
    if (cart.ok) emit('cart', cart.data);
  } finally {
    await mcp.close().catch(() => {});
  }

  const now = new Date().toISOString();
  history.push({ role: 'user', text: message, at: now }, { role: 'assistant', text: replyText, at: now, tools: usedTools });
  if (history.length > 60) history = history.slice(-60);
  await db.query('UPDATE conversations SET messages=$2, state=$3, updated_at=now() WHERE id=$1', [convId, JSON.stringify(history), JSON.stringify(state)]);

  const costUsd = (ctx.usage.prompt_tokens * config.llmPriceIn + ctx.usage.completion_tokens * config.llmPriceOut) / 1e6;
  const stats = { conversation_id: convId, latency_ms: Date.now() - started, tool_calls: ctx.toolCalls, ...ctx.usage, cost_usd: Number(costUsd.toFixed(6)), llm_failed: llmFailed, pending_confirmation: Boolean(state.pending), tools: usedTools.map((t) => t.name) };
  emit('done', stats);
  return { reply: replyText, ...stats };
}

/** Blocks a preview if the cart holds a dish added BEFORE the user mentioned an allergy in this chat. */
async function chatAllergenConflict(ctx: TurnContext): Promise<ToolOutcome | null> {
  const avoid = ctx.state.avoid_allergens;
  if (!avoid?.length) return null;
  const cart = await ctx.mcp.call('view_cart', {});
  if (!cart.ok || cart.data.empty) return null;
  const { dishes } = await loadCatalogue();
  for (const i of cart.data.items) {
    const d = dishes.get(i.dish_id);
    const v = d && checkDish(d, ctx.user.diet, ctx.user.allergens, avoid);
    if (v && !v.safe) return { ok: false, data: null, error: { code: 'dish_not_allowed', message: `${d.name} in your cart ${v.reasons.join(' and ')}. Remove it first (for example "remove the ${d.name}").` } };
  }
  return null;
}

/** Handles "yes"/"no" to a pending preview, entirely in code. Returns true if the turn is fully handled. */
async function confirmationGate(ctx: TurnContext): Promise<boolean> {
  const p = ctx.state.pending;
  if (!p) return false;
  const msg = ctx.message;
  if (isAffirmative(msg)) {
    if (new Date(p.expires_at).getTime() < Date.now()) {
      ctx.state.pending = null;
      ctx.say('That preview expired, so here is a fresh one. ');
      const r = await ctx.tool('preview_order', {});
      if (r.ok) ctx.say(previewText(r.data));
      else ctx.say(`I couldn't refresh it: ${r.error?.message}`);
      return true;
    }
    if (p.high_value && !p.second_confirm_asked) {
      p.second_confirm_asked = true;
      ctx.say(`Just checking: this order is **₹${p.total}**, which is above ₹${config.highValueThreshold}. Reply **yes** once more to place it, or tell me what to change.`);
      ctx.emit('confirm_again', { total: p.total });
      return true;
    }
    ctx.toolCalls++;
    ctx.emit('tool_call', { id: 'gate', name: 'place_order', args: { confirmation_id: p.confirmation_id, acknowledge_high_value: p.high_value }, by: 'confirmation-gate' });
    const r = await ctx.mcp.call('place_order', { confirmation_id: p.confirmation_id, acknowledge_high_value: p.high_value });
    ctx.emit('tool_result', { id: 'gate', name: 'place_order', ok: r.ok, summary: summarize('place_order', r), data: r.ok ? r.data : r.error });
    ctx.state.pending = null;
    ctx.state.clarified = false;
    if (r.ok) {
      ctx.emit('order', r.data);
      ctx.say(`Order **${r.data.order_id}** placed with ${r.data.restaurant.name}: ₹${r.data.total}, arriving in about ${r.data.eta_minutes} min. I'll keep you posted on the status here.`);
    } else if (['cart_changed', 'confirmation_expired', 'confirmation_used'].includes(r.error!.code)) {
      ctx.say('Your cart changed since that preview, so I have not placed anything. Here is the updated preview. ');
      const pr = await ctx.tool('preview_order', {});
      if (pr.ok) ctx.say(previewText(pr.data));
    } else {
      ctx.say(`I couldn't place the order: ${r.error!.message}`);
    }
    return true;
  }
  // Anything other than a clear yes cancels the pending confirmation. A bare "no" ends the turn here.
  ctx.state.pending = null;
  if (isNegative(msg) && msg.trim().split(/\s+/).length <= 3) {
    ctx.say('Okay, I have not placed anything. Your cart is still there: tell me what to change, or say "clear the cart".');
    return true;
  }
  return false;
}

export function previewText(d: any): string {
  const lines = d.items.map((i: any) => `• ${i.quantity} × ${i.name} — ₹${i.line_total}`).join('\n');
  const flags = [d.over_budget ? `Heads-up: this is above your usual budget of ₹${d.budget}.` : '', d.high_value ? `This is above ₹${config.highValueThreshold}, so I'll ask you to confirm twice.` : '']
    .filter(Boolean)
    .join(' ');
  return `Here's your order from **${d.restaurant.name}**:\n${lines}\n**Total ₹${d.total}** (free delivery) · ETA ~${d.eta_minutes} min · to ${d.delivery_address}${flags ? `\n${flags}` : ''}\n\nReply **yes** to place it, or tell me what to change.`;
}

export async function profileContext(user: User) {
  const usual = await usualOrder(user).catch(() => null);
  return { usual };
}
