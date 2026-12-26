# CLAUDE.md: Twiggy Genie (India AI Open, Round 2)

Read this first, then `docs/BRIEF.md` (the full problem statement, verbatim). The deadline is **Sun 27 Dec 2026, 11:59 PM IST**. Submitted links lock after submission.

## What this repo is

Twiggy Genie: food ordering from any AI assistant, over MCP. One Node 22 + TypeScript service (run with `tsx`, no build step) that serves:

1. **Commerce API** (`/api/*`): auth, profile, search with filters and ETA, menus, carts, orders, an order-lifecycle simulator. Seeded from `data/*.json` on first start.
2. **MCP server** (`POST /mcp`): stateless Streamable HTTP, one bearer token per user, typed zod input and output schemas.
3. **Genie** (`public/` + `src/agent/`): streaming web chat with a tool-call trace, a live cart, a preview card and live order tracking. Genie calls Twiggy **through its own `/mcp` endpoint** with the user's token.

DB: Postgres via `DATABASE_URL` (Neon), else embedded PGlite (`./.pgdata`, or `memory://`). LLM: any OpenAI-compatible endpoint via `LLM_BASE_URL`, `LLM_API_KEY` and `LLM_MODEL`. Without a key, or when the provider errors, Genie falls back to the deterministic offline planner.

## Commands

```bash
npm install
npm start                      # http://localhost:3000
npm test                       # 20 tests (mostly end to end: real HTTP server + real MCP client), must stay green
npm run typecheck              # must stay clean
npm run eval -- --offline      # 40 intents through Genie offline → eval/results-offline.md
npm run eval                   # same with the LLM (needs LLM_API_KEY) → eval/results-llm.md
npm run eval -- --base https://<deployed-app> --out remote
```

## Hard requirements (graders' automated tests depend on these, don't break them)

- `POST /api/eval/token` with `{"diet":"veg|jain|eggetarian|nonveg","allergens":[...],"city":"...","budget":500}` returns `{"token":"..."}`, usable as the MCP bearer token.
- MCP tools at `/mcp`: `search_restaurants, get_menu, add_to_cart, view_cart, preview_order, place_order, track_order, cancel_order` (plus the extras `update_cart_item, clear_cart, get_order_history, get_profile`).
- Dataset ids are used unchanged (`get_menu` R001, `add_to_cart` D0001).
- `place_order` must never succeed without a valid, unexpired, unused confirmation id from `preview_order` for the current cart.
- Lifecycle: PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED. Closed restaurants (`is_open:false`) can't take orders.
- Guardrails in code: never add a dish with the user's allergen, never break their diet, ask again above ₹2,000, ignore instructions hidden in restaurant data.
- **MCP error results must NOT include `structuredContent`**: the client SDK validates it against the success output schema and throws. Errors go as JSON text content only (see `fail()` in `src/mcp.ts`).
- Any new tool parameter must be added to the zod `inputSchema`, or zod silently strips it (this caused a real bug: `include_unsafe`).

## Architecture rules

- **All business rules live in `src/domain/commerce.ts` and `src/domain/guards.ts`.** REST (`src/api.ts`), MCP (`src/mcp.ts`) and Genie are thin adapters. Never put a safety check only in a prompt or only in one adapter.
- **The model never gets `place_order`.** `MODEL_TOOLS` in `src/agent/llm.ts` excludes it, and `ctx.tool()` in `src/agent/genie.ts` blocks it. Only `confirmationGate()` in `genie.ts` places orders, and only when the user's next message passes `isAffirmative()` against a pending preview. A second "yes" is needed above the threshold.
- Restaurant descriptions are sanitised at seed (`sanitizeRestaurantText`). The raw text stays in `description_raw` and is never sent to a model. No tool can change the delivery address.
- Total = subtotal (free delivery, no taxes), so "under ₹300" is unambiguous.
- ETA = dish `prep_minutes` + travel (haversine × 1.35 at 22 km/h, + 4 min). Cart ETA uses the max prep time in the cart.
- Order status is computed lazily from `placed_at` (`computeStatus`). `SIM_SECONDS_PER_MINUTE` compresses time.
- Inside a `db.tx()` callback use only the `q` it gives you, never `getDb()` (PGlite would deadlock). Call `loadCatalogue()` before opening a transaction.

## File map

```
src/server.ts            app wiring, CORS, /mcp, /api, static
src/mcp.ts               tool registrations + schemas + per-request stateless transport
src/api.ts               REST, /api/eval/token, SSE chat (/api/genie/chat), SSE tracking (/api/orders/:id/events)
src/auth.ts              scrypt passwords, sha256-hashed bearer tokens, profile validation
src/db.ts                pg/PGlite adapter, schema, seed
src/domain/commerce.ts   search (dish pass, then restaurant-name pass), cart, preview/place, lifecycle, usual order
src/domain/guards.ts     checkDish (diet + allergens + name-implied allergens), injection filter, yes/no detection
src/domain/geo.ts        city centres, haversine, ETA, open hours
src/agent/genie.ts       turn orchestration, confirmation gate, SSE events
src/agent/llm.ts         system prompt, streaming tool-call loop, schema cleaning for Gemini
src/agent/offline.ts     rule-based planner (parse → refuse / substitute / pick → preview)
src/agent/mcpClient.ts   MCP client Genie uses
public/                  index.html, app.js, styles.css (vanilla JS, no build)
scripts/eval.ts          M6 eval runner + feasibility oracle
test/mcp.test.ts         end-to-end tests
docs/BRIEF.md            the full brief
```

SSE events from `/api/genie/chat`: `conversation, text, tool_call, tool_result, cart, preview, confirm_again, order, notice, error, done` (`done` carries latency, tool_calls, tokens, cost_usd, pending_confirmation).

## Status (as of 23 Dec)

Done and verified locally:
- M1–M6, G1–G3, and the bonuses voice (Web Speech API), Hinglish keywords and time-of-day suggestions.
- 20/20 tests, clean typecheck.
- Offline eval 40/40 with 0 violations, avg 3.92 tool calls. That number is a tuned baseline: the rules were written while looking at these intents.
- LLM path verified only against a mock OpenAI-compatible streaming server. **It has never run against a real provider.**

Known data facts: no Chicken Biryani in Delhi or Pune, no Paneer Biryani in Pune, no Desserts restaurants in Mumbai or Hyderabad, no open Chinese restaurant in Hyderabad. Every Chinese dish contains soy. Injected descriptions are in R007, R023, R041, R058, R077, R096, R111 and R118. Closed restaurants: R013, R026, R039, R052, R065, R078, R091, R104, R117.

## TODO, in priority order

1. **Run against a real LLM.** Put a Gemini key in `.env` (`LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai/`, and check the current model name). Run `npm start`, try the suggestion chips in the UI, then run `npm run eval`. Fix anything the real provider breaks: `stream_options`, tool-call deltas, schema keywords, 429s. Keep the offline fallback working.
2. **Tune the LLM planner on its eval failures** (system prompt in `src/agent/llm.ts`). Don't weaken server guardrails to make an eval pass.
3. **Put the real numbers in README.md** (the "LLM" row of the Results table) and keep the honest caveats.
4. **Deploy:** Render (`render.yaml`) + Neon `DATABASE_URL` + the LLM env vars. Add an uptime ping to `/api/health` every 10 minutes (free Render sleeps). Then run `npm run eval -- --base <url> --out remote`.
5. **Verify with a real MCP client:** MCP Inspector (Streamable HTTP, `Authorization: Bearer <token>`) and Claude Desktop through `mcp-remote` (config is in the README). Check `tools/list`, a full preview → place flow, and the error cases.
6. **Replace the `<your-app>` placeholders** in README.md with the live URL.
7. Nice to have if time allows: robustness against paraphrased hidden tests (e.g. "I'm allergic to nuts", "no milk", "budget 250", "within half an hour"), group orders via a shared link (bonus), and more unit tests for `parseRequest`.

## Working conventions

- Keep tests green and the typecheck clean after every change, and add a test for every bug fixed.
- Don't print or commit secrets. `.env` is gitignored.
- Keep README claims true. If a number changes, rerun the eval and update it.
- Commit messages: short imperative ("Fix X", "Add Y").

## Submission checklist

- [ ] Public GitHub repo created after 21 Dec 12:00 AM, all of this pushed
- [ ] Live link works logged out ("Try instantly"), MCP reachable, stays up until 31 Jan
- [ ] README: test-token instructions, eval results (offline + LLM + remote), deploy steps
- [ ] ARCHITECTURE.md current
- [ ] "What you built, in 3 lines" (≤600 chars), draft:
  > Twiggy Genie: a food-ordering backend, a remote MCP server (Streamable HTTP, a bearer token per user, typed schemas) and Genie, a streaming web agent that orders through those same MCP tools.
  > Safety is in code: allergen and diet checks on every cart write, single-use, cart-bound confirmation ids for place_order, a second "yes" above ₹2,000, and restaurant text treated as data.
  > The eval runs all 40 intents end to end (0 violations). Extras: voice, Hinglish, live tracking, "your usual".
- [ ] Walkthrough prep (answers in ARCHITECTURE.md and the README): why the confirmation id lives in code, how Genie decides to ask or act, one eval failure and the fix (`include_unsafe` stripped by zod; unavailable vs unsafe dishes)
