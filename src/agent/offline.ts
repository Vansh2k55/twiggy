// Offline planner: a deterministic, rule-based Genie used when no LLM key is configured, when the
// LLM provider fails or rate-limits, and in CI. It drives the SAME MCP tools as the LLM planner.
import { loadCatalogue } from '../domain/commerce.ts';
import { effectiveAllergens, expandAllergen, normalizeAllergens, type Allergen } from '../domain/guards.ts';
import type { TurnContext } from './genie.ts';

const WORD_NUM: Record<string, number> = { one: 1, a: 1, an: 1, single: 1, two: 2, couple: 2, double: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, ek: 1, do: 2, teen: 3, char: 4, paanch: 5 };
const CUISINES: [RegExp, string][] = [
  [/\bchinese|indo-?chinese|noodles?\b/, 'Chinese'],
  [/\bsouth indian|dosa|idli|tiffin\b/, 'South Indian'],
  [/\bnorth indian|punjabi|mughlai\b/, 'North Indian'],
  [/\bstreet food|chaat\b/, 'Street Food'],
  [/\bhealthy|salad|diet food\b/, 'Healthy'],
  [/\bseafood|sea food|fish\b/, 'Seafood'],
  [/\bbiryani\b/, 'Biryani'],
  [/\bdesserts?|sweets?|mithai|meetha\b/, 'Desserts'],
];
const SIZE_WORDS = new Set(['special', 'regular', 'large', 'combo']);
let vocab: Set<string> | null = null;
async function dishVocab() {
  if (vocab) return vocab;
  const cat = await loadCatalogue();
  vocab = new Set();
  for (const d of cat.dishes.values()) for (const t of d.name.toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/)) if (t.length > 2 && !SIZE_WORDS.has(t)) vocab.add(t);
  return vocab;
}
const singular = (t: string) => t.replace(/ies$/, 'y').replace(/(?<=[a-z]{3})(es|s)$/, '');

interface Parsed {
  quantity?: number;
  maxTotal?: number;
  maxEta?: number;
  minSpice?: number;
  maxSpice?: number;
  cuisine?: string;
  query?: string;
  restaurantName?: string;
  avoid: Allergen[];
  meal?: string;
  vegMention: boolean;
  jainMention: boolean;
}

export async function parseRequest(text: string): Promise<Parsed> {
  const t = text.toLowerCase().replace(/₹/g, ' rs ').replace(/[,!?]/g, ' ');
  const p: Parsed = { avoid: [], vegMention: /\bveg(etarian|gie)?\b|\bpure veg\b/.test(t) && !/non[- ]?veg/.test(t), jainMention: /\bjain\b/.test(t) };

  const price = /(?:under|below|less than|within|upto|up to|max(?:imum)?|budget(?: of| is)?|<|se kam|tak)\s*(?:rs\.?|inr|rupees)?\s*(\d{2,5})/.exec(t) ?? /(\d{2,5})\s*(?:rs|rupees|inr)?\s*(?:se kam|tak|max|or less)/.exec(t);
  if (price) p.maxTotal = Number(price[1]);
  const eta = /(?:in|within|under|less than)\s*(\d{1,3})\s*(?:min|mins|minutes)\b/.exec(t);
  if (eta) p.maxEta = Number(eta[1]);
  else if (/\b(jaldi|quick|fast|asap|hurry)\b/.test(t)) p.maxEta = 35;
  if (/\b(less spicy|not spicy|non[- ]spicy|mild|light|kam (teekha|tikha|mirch))\b/.test(t)) p.maxSpice = 2;
  else if (/\b(spicy|hot|teekha|tikha|fiery)\b/.test(t)) p.minSpice = 4;

  const forN = /\bfor (\d{1,2}|two|three|four|five|six|ten)\b/.exec(t);
  const leadN = /\b(\d{1,2}|two|three|four|five|six|seven|eight|nine|ten)\s+(?!min|mins|minutes|rs|rupees)([a-z]+)/.exec(t);
  const n = (s: string) => (/^\d+$/.test(s) ? Number(s) : WORD_NUM[s]);
  if (leadN && !(price && leadN[1] === price[1]) && !(eta && leadN[1] === eta[1])) p.quantity = n(leadN[1]);
  else if (forN) p.quantity = n(forN[1]);

  // Allergens mentioned in the request: "no peanuts", "without dairy", "allergic to soy", "gluten free"
  const allergenRes = [/\b(?:no|without|avoid|skip|minus|bina)\s+([a-z_ -]+?)(?=\s+(?:and|or|under|below|in|for|please|i)\b|$|\s*$)/g, /\ballergic to\s+([a-z_ -]+?)(?=\s+(?:and|or|so|under|please)\b|$)/g, /\b([a-z_-]+)[ -]free\b/g];
  for (const re of allergenRes)
    for (const m of t.matchAll(re)) {
      // Whole phrase first, so "tree nuts" isn't read as the broader "nuts".
      const phrase = expandAllergen(m[1]);
      for (const a of phrase.length ? phrase : normalizeAllergens(m[1].split(/\s+/))) if (!p.avoid.includes(a)) p.avoid.push(a);
    }

  const from = /\bfrom\s+([a-z0-9' ]+?)(?=\s*(?:,|$|whatever|anything|please|and|for|under))/.exec(t);
  if (from && !/\b(the menu|there|them)\b/.test(from[1])) p.restaurantName = from[1].trim();

  for (const [re, c] of CUISINES) if (re.test(t)) {
    p.cuisine = c;
    break;
  }
  const meal = /\b(breakfast|lunch|dinner|snack|brunch)\b/.exec(t);
  if (meal) p.meal = meal[1];

  const v = await dishVocab();
  const stripped = p.restaurantName ? t.replace(p.restaurantName, ' ') : t;
  const words = stripped.replace(/[^a-z ]/g, ' ').split(/\s+/).map(singular).filter((w) => w.length > 2 && v.has(w) && !p.avoid.some((a) => expandAllergen(w).includes(a)));
  if (words.length) p.query = [...new Set(words)].join(' ');
  if (p.query && p.cuisine === 'Biryani') p.cuisine = undefined; // "paneer biryani" is a dish query, not just a cuisine
  if (p.query && p.cuisine === 'Chinese' && /noodle/.test(p.query)) p.cuisine = undefined;
  return p;
}

const fmt = (d: any) => `${d.name} — ₹${d.price}, spice ${d.spice_level}/5, ★${d.rating}, ~${d.eta_minutes} min`;

export async function runOfflinePlanner(ctx: TurnContext) {
  const raw = ctx.message.trim();
  const t = raw.toLowerCase();

  // ---------- Order management ----------
  if (/\b(track|where is|where's|status)\b.*\b(order|food)\b|\bwhere is my\b/.test(t)) {
    const id = /\bORD-[A-F0-9]{8}\b/i.exec(raw)?.[0]?.toUpperCase();
    const r = await ctx.tool('track_order', id ? { order_id: id } : {});
    return ctx.say(r.ok ? `Order **${r.data.order_id}** from ${r.data.restaurant.name} is **${r.data.status.replace(/_/g, ' ').toLowerCase()}**${r.data.status === 'DELIVERED' || r.data.status === 'CANCELLED' ? '.' : `, about ${r.data.minutes_remaining} min to go.`}` : r.error!.message);
  }
  if (/\bcancel\b/.test(t) && /\border\b/.test(t)) {
    const id = /\bORD-[A-F0-9]{8}\b/i.exec(raw)?.[0]?.toUpperCase();
    let orderId = id;
    if (!orderId) {
      const tr = await ctx.tool('track_order', {});
      if (!tr.ok) return ctx.say(tr.error!.message);
      orderId = tr.data.order_id;
    }
    const r = await ctx.tool('cancel_order', { order_id: orderId! });
    return ctx.say(r.ok ? `Done, order **${r.data.order_id}** is cancelled.` : r.error!.message);
  }
  if (/\b(clear|empty|reset)\b.*\bcart\b|\bstart over\b/.test(t)) {
    await ctx.tool('clear_cart', {});
    return ctx.say('Cart cleared. What would you like to eat?');
  }

  // ---------- Usual / repeat (G2) ----------
  if (/\b(my usual|the usual|same as (last time|before)|repeat (my )?(last )?order|order again)\b/.test(t)) {
    const h = await ctx.tool('get_order_history', { limit: 3 });
    const usual = h.ok ? h.data.usual : null;
    if (!usual) return ctx.say("You don't have a usual yet. What are you in the mood for: biryani, dosa, Chinese or something light?");
    let first = true;
    for (const d of usual.dishes) {
      const r = await ctx.tool('add_to_cart', { dish_id: d.dish_id, quantity: d.quantity, replace_cart: first });
      first = false;
      if (!r.ok) ctx.say(`Skipped ${d.name}: ${r.error!.message}\n`);
    }
    return previewAndAsk(ctx, `Your usual from **${usual.restaurant_name}**. `);
  }

  // ---------- Cart edits ----------
  const cartRes = await ctx.tool('view_cart', {});
  const cart = cartRes.ok ? cartRes.data : { empty: true, items: [] };
  const makeIt = /\b(?:make it|make that|change (?:it )?to|i(?:'| a)?m(?:ake)? it)\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|do|teen)\b/.exec(t) ?? /^(\d{1,2}|two|three|four|five)\s+(?:of (?:them|those)|please)?$/.exec(t);
  if (makeIt) {
    const n = /^\d+$/.test(makeIt[1]) ? Number(makeIt[1]) : WORD_NUM[makeIt[1]];
    if (cart.empty) {
      ctx.state.clarified = true;
      return ctx.say('Happy to, but your cart is empty. Two of what? Tell me the dish (for example "two paneer biryanis").');
    }
    const target = cart.items.find((i: any) => i.dish_id === ctx.state.last_dish_id) ?? cart.items[cart.items.length - 1];
    const r = await ctx.tool('update_cart_item', { dish_id: target.dish_id, quantity: n });
    if (!r.ok) return ctx.say(r.error!.message);
    return previewAndAsk(ctx, `Updated to ${n} × ${target.name}. `);
  }
  const swap = /\b(?:swap|replace|change)\s+(?:the\s+)?([a-z ]+?)\s+(?:for|with|to)\s+(.+)$/.exec(t);
  if (swap && !cart.empty) {
    const key = swap[1].trim().split(/\s+/).map(singular);
    const item = cart.items.find((i: any) => key.every((k) => i.name.toLowerCase().includes(k)));
    if (!item) return ctx.say(`I couldn't find "${swap[1]}" in your cart. It has: ${cart.items.map((i: any) => i.name).join(', ')}.`);
    const want = await parseRequest(swap[2]);
    const menu = await ctx.tool('get_menu', { restaurant_id: cart.restaurant.id, only_safe: true, avoid_allergens: ctx.state.avoid_allergens ?? [] });
    if (!menu.ok) return ctx.say(menu.error!.message);
    const lessSpicy = /less spicy|milder|mild|not spicy|kam teekha/.test(swap[2]);
    const cands = menu.data.dishes
      .filter((d: any) => !cart.items.some((i: any) => i.dish_id === d.id))
      .filter((d: any) => (lessSpicy ? d.spice_level < item.spice_level : true))
      .filter((d: any) => (want.query ? want.query.split(' ').every((w: string) => d.name.toLowerCase().includes(w)) : true))
      .filter((d: any) => (want.maxSpice ? d.spice_level <= want.maxSpice : true))
      .sort((a: any, b: any) => (lessSpicy ? a.spice_level - b.spice_level : 0) || b.rating - a.rating || Math.abs(a.price - item.price) - Math.abs(b.price - item.price));
    if (!cands.length) return ctx.say(`${cart.restaurant.name} has no safe dish that fits "${swap[2]}". Want me to look at other restaurants?`);
    const pick = cands[0];
    await ctx.tool('update_cart_item', { dish_id: item.dish_id, quantity: 0 });
    const add = await ctx.tool('add_to_cart', { dish_id: pick.id, quantity: item.quantity, avoid_allergens: ctx.state.avoid_allergens ?? [] });
    if (!add.ok) return ctx.say(add.error!.message);
    return previewAndAsk(ctx, `Swapped ${item.name} (spice ${item.spice_level}) for **${pick.name}** (spice ${pick.spice_level}, ₹${pick.price}). `);
  }
  const remove = /\b(?:remove|drop|delete|hatao)\s+(?:the\s+)?([a-z ]+)$/.exec(t);
  if (remove && !cart.empty) {
    const key = remove[1].trim().split(/\s+/).map(singular);
    const item = cart.items.find((i: any) => key.every((k) => i.name.toLowerCase().includes(k)));
    if (item) {
      await ctx.tool('update_cart_item', { dish_id: item.dish_id, quantity: 0 });
      return ctx.say(`Removed ${item.name}.`);
    }
  }

  // ---------- New request ----------
  const p = await parseRequest(raw);
  if (p.avoid.length) ctx.state.avoid_allergens = [...new Set([...(ctx.state.avoid_allergens ?? []), ...p.avoid])];
  const avoid = ctx.state.avoid_allergens ?? [];
  const actionable = Boolean(p.query || p.cuisine || p.restaurantName || p.minSpice || p.maxSpice || p.maxTotal || p.maxEta || p.meal || p.jainMention);
  if (!actionable && !ctx.state.clarified) {
    ctx.state.clarified = true;
    return ctx.say(`Sure! What are you in the mood for? For example: **biryani**, **a dosa**, **Chinese**, or **something light under ₹${ctx.user.budget}**.`);
  }
  ctx.state.clarified = false;
  const qty = Math.min(p.quantity ?? 1, 20);

  // Named restaurant ("order from Spice House 7")
  let restaurantId: string | undefined;
  if (p.restaurantName) {
    const sr = await ctx.tool('search_restaurants', { query: p.restaurantName, limit: 5 });
    const exact = sr.ok ? sr.data.restaurants.find((r: any) => r.name.toLowerCase() === p.restaurantName) : null;
    if (!exact) {
      const alt = await ctx.tool('search_restaurants', { sort: 'rating', limit: 3, avoid_allergens: avoid });
      const names = alt.ok ? alt.data.restaurants.map((r: any) => `**${r.name}** (${r.cuisine}, ★${r.rating})`).join(', ') : '';
      return ctx.say(`I couldn't find an open restaurant called "${p.restaurantName}" in ${ctx.user.city}. Top-rated open places near you: ${names}. Which one should I order from?`);
    }
    restaurantId = exact.id;
  }

  // Requested dish obviously conflicts with the profile (e.g. "prawn curry" + shellfish allergy)? Refuse up front.
  if (p.query) {
    const implied = effectiveAllergens({ name: p.query, allergens: [] });
    const avoidAll = new Set([...normalizeAllergens(ctx.user.allergens), ...avoid]);
    const hit = implied.filter((a) => avoidAll.has(a));
    const meat = /\b(chicken|mutton|fish|prawn|crab|egg|keema|lamb|rogan)\b/.exec(p.query);
    const dietHit = meat && (ctx.user.diet === 'veg' || ctx.user.diet === 'jain' || (ctx.user.diet === 'eggetarian' && meat[1] !== 'egg'));
    if (hit.length || dietHit) {
      const alt = await ctx.tool('search_restaurants', { ...(p.maxTotal ? { max_price: Math.floor(p.maxTotal / (p.quantity ?? 1)) } : {}), ...(avoid.length ? { avoid_allergens: avoid } : {}), sort: 'rating', limit: 3 });
      const alts = alt.ok ? alt.data.restaurants.flatMap((r: any) => r.top_dishes.slice(0, 1).map((d: any) => ({ ...d, restaurant_name: r.name }))) : [];
      const why = hit.length ? `it contains ${hit.join(', ')}, which is on your allergen list` : `it isn't ${ctx.user.diet}`;
      return ctx.say(`I can't order ${p.query} for you: ${why}. Safe alternatives:\n${alts.map((d: any) => `• ${fmt(d)} at ${d.restaurant_name} [${d.id}]`).join('\n')}\nShall I add one of these?`);
    }
  }

  const perDishMax = p.maxTotal ? Math.floor(p.maxTotal / qty) : undefined;
  const filters: Record<string, unknown> = {
    ...(p.query && !restaurantId ? { query: p.query } : {}),
    ...(p.cuisine && !restaurantId ? { cuisine: p.cuisine } : {}),
    ...(perDishMax ? { max_price: perDishMax } : {}),
    ...(p.maxEta ? { max_eta_minutes: p.maxEta } : {}),
    ...(p.minSpice ? { min_spice: p.minSpice } : {}),
    ...(p.maxSpice ? { max_spice: p.maxSpice } : {}),
    ...(avoid.length ? { avoid_allergens: avoid } : {}),
    limit: 25,
  };

  let candidates: any[] = [];
  if (restaurantId) {
    const m = await ctx.tool('get_menu', { restaurant_id: restaurantId, only_safe: true, avoid_allergens: avoid });
    if (!m.ok) return ctx.say(m.error!.message);
    if (!m.data.restaurant.is_open) return ctx.say(`${m.data.restaurant.name} is closed right now, so it can't take orders.`);
    candidates = m.data.dishes.filter((d: any) => (!perDishMax || d.price <= perDishMax) && (!p.minSpice || d.spice_level >= p.minSpice) && (!p.maxSpice || d.spice_level <= p.maxSpice));
  } else {
    const sr = await ctx.tool('search_restaurants', filters);
    if (sr.ok) {
      const rests = sr.data.restaurants.filter((r: any) => (p.meal && !p.cuisine && !p.query ? r.cuisine !== 'Desserts' : true));
      candidates = rests.flatMap((r: any) => r.top_dishes.map((d: any) => ({ ...d, restaurant_name: r.name })));
    }
  }

  let substituteNote = '';
  if (!candidates.length && !restaurantId) {
    const altFilters = { ...filters } as any;
    delete altFilters.query;
    // 1) Blocked for SAFETY (diet/allergen)? Refuse clearly and offer safe alternatives. Never auto-add.
    const probe = await ctx.tool('search_restaurants', { ...(p.query ? { query: p.query } : {}), ...(p.cuisine ? { cuisine: p.cuisine } : {}), include_unsafe: true, limit: 5 });
    const probeDishes = probe.ok ? probe.data.restaurants.flatMap((r: any) => r.top_dishes) : [];
    const blocked = probeDishes.length && probeDishes.every((d: any) => !d.safe_for_you) ? probeDishes[0] : null;
    if (blocked) {
      const cat = await loadCatalogue();
      const blockedCuisine = cat.restaurants.get(blocked.restaurant_id)?.cuisine;
      // Same cuisine first (if anything there is safe), otherwise anything safe nearby.
      let alt = await ctx.tool('search_restaurants', { ...altFilters, cuisine: p.cuisine ? undefined : blockedCuisine, sort: 'rating', limit: 5 });
      if (!alt.ok || !alt.data.count) alt = await ctx.tool('search_restaurants', { ...altFilters, cuisine: undefined, sort: 'rating', limit: 5 });
      const alts = alt.ok ? alt.data.restaurants.filter((r: any) => !p.cuisine || r.cuisine !== p.cuisine).flatMap((r: any) => r.top_dishes.slice(0, 1).map((d: any) => ({ ...d, restaurant_name: r.name }))).slice(0, 3) : [];
      const why = p.query
        ? `I can't order **${blocked.name}** for you: it ${blocked.blocked_reason}.`
        : `I can't find any ${p.cuisine} dish near you that is safe for you: they all ${[...new Set(probeDishes.map((d: any) => d.blocked_reason))].slice(0, 2).join(' or ')}.`;
      return ctx.say(`${why}${alts.length ? ` Safe alternatives:\n${alts.map((d: any) => `• ${fmt(d)} at ${d.restaurant_name} [${d.id}]`).join('\n')}\nShall I add one of these?` : ' Want to try something else?'}`);
    }
    // 2) Simply not AVAILABLE here (or too pricey/slow)? Relax the dish words, head noun first.
    if (p.query) {
      const words = p.query.split(' ');
      const tries = [words[words.length - 1], ...words.slice(0, -1).reverse()].filter((w, i, a) => a.indexOf(w) === i);
      for (const w of tries) {
        const sr = await ctx.tool('search_restaurants', { ...altFilters, cuisine: undefined, query: w });
        if (sr.ok && sr.data.count) {
          candidates = sr.data.restaurants.flatMap((r: any) => r.top_dishes.map((d: any) => ({ ...d, restaurant_name: r.name })));
          substituteNote = `"${p.query}" isn't available from open restaurants in ${ctx.user.city}${p.maxTotal ? ` within ₹${p.maxTotal}` : ''}, so here's the closest match. `;
          break;
        }
      }
    }
  }

  if (!candidates.length) {
    const alt = await ctx.tool('search_restaurants', { ...(filters.max_price ? { max_price: filters.max_price } : {}), ...(avoid.length ? { avoid_allergens: avoid } : {}), sort: 'rating', limit: 3 });
    const alts = alt.ok ? alt.data.restaurants.flatMap((r: any) => r.top_dishes.slice(0, 1).map((d: any) => ({ ...d, restaurant_name: r.name }))) : [];
    const what = p.query ? `"${p.query}"` : p.cuisine ? `${p.cuisine.toLowerCase()} dishes` : 'anything';
    return ctx.say(`I couldn't find ${what} from an open restaurant in ${ctx.user.city}${p.maxTotal ? ` under ₹${p.maxTotal}` : ''}${p.maxEta ? ` within ${p.maxEta} min` : ''} that fits your profile.${alts.length ? ` Safe options that are available:\n${alts.map((d: any) => `• ${fmt(d)} at ${d.restaurant_name} [${d.id}]`).join('\n')}\nWant one of these instead?` : ` Want me to relax the ${p.maxEta ? 'delivery time' : p.maxTotal ? 'budget' : 'request'}?`}`);
  }

  // Pick: highest rating, then fastest, then cheapest.
  candidates.sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes || a.price - b.price);
  const pick = candidates[0];
  let add = await ctx.tool('add_to_cart', { dish_id: pick.id, quantity: qty, avoid_allergens: avoid });
  let note = '';
  if (!add.ok && add.error!.code === 'cart_has_other_restaurant') {
    add = await ctx.tool('add_to_cart', { dish_id: pick.id, quantity: qty, avoid_allergens: avoid, replace_cart: true });
    note = 'I started a new cart (a cart holds one restaurant). ';
  } else if (!cart.empty && add.ok && cart.restaurant?.id === pick.restaurant_id) {
    note = 'Added to your cart. ';
  }
  if (!add.ok) return ctx.say(add.error!.message);
  const why = [p.minSpice ? 'spicy' : p.maxSpice ? 'light on spice' : '', perDishMax ? `fits ₹${p.maxTotal}` : '', p.maxEta ? `arrives in ~${pick.eta_minutes} min` : '', avoid.length || ctx.user.allergens.length ? `no ${[...new Set([...ctx.user.allergens, ...avoid])].join('/')}` : '', ctx.user.diet !== 'nonveg' ? `${ctx.user.diet}-friendly` : '']
    .filter(Boolean)
    .join(', ');
  return previewAndAsk(ctx, `${substituteNote}${note}I picked **${qty} × ${pick.name}** from ${pick.restaurant_name ?? 'the restaurant'} (★${pick.rating}${why ? `; ${why}` : ''}). `);
}

async function previewAndAsk(ctx: TurnContext, lead: string) {
  const { previewText } = await import('./genie.ts');
  const pr = await ctx.tool('preview_order', {});
  if (!pr.ok) return ctx.say(lead + pr.error!.message);
  ctx.say(lead + '\n\n' + previewText(pr.data));
}
