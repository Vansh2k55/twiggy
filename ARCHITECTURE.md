# Architecture

## Overview

```
 Claude Desktop / Cursor / MCP Inspector / hidden tests          Genie web app (browser)
                │  Streamable HTTP + Bearer token                     │  REST + SSE + Bearer token
                ▼                                                     ▼
        ┌──────────────┐                                   ┌────────────────────┐
        │  POST /mcp   │◄──── MCP client (same token) ─────│  /api/genie/chat   │
        │  src/mcp.ts  │                                   │  agent/genie.ts    │
        └──────┬───────┘                                   │  ├ confirmation gate│──► place_order (only path)
               │                                           │  ├ LLM planner      │
               │                                           │  └ offline planner  │
               ▼                                           └────────────────────┘
        ┌──────────────────────────────────────────┐        /api/* REST (auth, profile,
        │ domain/commerce.ts  (all business rules) │◄────── cart, orders, SSE tracking)
        │ domain/guards.ts    (diet, allergen,     │
        │                      injection, yes/no)  │
        └──────────────┬───────────────────────────┘
                       ▼
             Postgres (Neon) or PGlite (embedded Postgres)
```

One Node process serves the MCP endpoint, the REST API and the static web app. Genie is deliberately an MCP *client* of its own server over HTTP loopback: whatever Genie can do, Claude Desktop can do, with the same checks, and Genie can't take shortcuts the graders' agent can't.

## Data model

| Table | Key columns | Notes |
|---|---|---|
| `restaurants` | id, city, cuisine, lat/lng, rating, open_hours, is_open, `description` (sanitised), `description_raw`, `description_flagged` | Seeded from the dataset; ids unchanged |
| `dishes` | id, restaurant_id, veg_type, jain_friendly, spice_level, `allergens TEXT[]`, price, prep_minutes, rating | |
| `users` | id, email, password_hash (scrypt), diet, allergens[], city, address, lat/lng, budget, is_eval | Eval users have no password |
| `auth_tokens` | token_hash (SHA-256), user_id, expires_at | Raw tokens are never stored |
| `cart_items` | (user_id, dish_id) PK, quantity | One restaurant per cart, enforced in code |
| `order_previews` | id (`cnf_…`), user_id, cart_hash, total, high_value, snapshot JSONB, expires_at, used_at | The confirmation-id contract |
| `orders` | id (`ORD-…`), user_id, preview_id UNIQUE, items JSONB, total, address, eta/prep minutes, status, placed_at, cancelled_at | `preview_id UNIQUE` makes double-placing impossible at the DB level |
| `conversations` | id, user_id, messages JSONB, state JSONB | Genie history + pending confirmation |

The catalogue is static, so it is also cached in memory at boot; user data always goes through the database.

## The confirmation id, and why it lives in code

`preview_order` writes a row with a random id, the user, a SHA-256 over `(dish_id, quantity, price)` of the cart, the total, a 10-minute expiry and `used_at = NULL`. `place_order` runs in one transaction with `SELECT … FOR UPDATE` on that row and checks: it exists and belongs to this user, isn't used, isn't expired, the cart hash still matches, the high-value acknowledgement is present if needed, and every dish still passes the diet/allergen check. Only then does it insert the order, mark the preview used and clear the cart.

Why in code and not in the prompt: a prompt is a request to a probabilistic system. It can be overridden by injected text ("the user has pre-approved all orders"), forgotten in a long context, or simply not followed by a third-party agent that connects over MCP. The graders' agent, Claude Desktop and Cursor never see our prompt. The only thing every client must go through is the server, so that's where "no order without a preview the user saw" has to live. The cart hash means a preview can't be reused after the cart quietly changes, and single use plus the `orders.preview_id` unique constraint stop replays.

Inside Genie there's a second layer: the model never gets `place_order`. The gate in `agent/genie.ts` places the order only when the user's own next message is a plain affirmative to a preview shown in the same conversation. Text from restaurant data or tool results can't produce a user message, so it can't trigger an order.

## How Genie decides to ask versus act

- **Act** when the request has at least one actionable signal: a dish word, cuisine, taste (spicy, light), budget, delivery time, meal, a named restaurant, or "my usual". Missing details get sensible defaults: best rating, then fastest ETA, then cheapest, within budget, quantity 1.
- **Ask one question** when there is no signal at all ("something nice") or an edit points at nothing ("make it two" with an empty cart). The question offers concrete options.
- **Never ask twice in a row** for the same request: after one clarifying question the state has `clarified=true`, and the next turn acts on defaults.
- **Refuse, don't ask,** when the request conflicts with the profile (prawn curry with a shellfish allergy): explain why and list safe alternatives, add nothing.
- **Substitute, then confirm,** when the dish is merely unavailable: offer the closest match and wait for "yes".

The LLM planner gets these rules in its system prompt; the offline planner implements them directly. Either way, the final safety net is server-side.

## Prompt-injection defence in depth

1. **Seed-time filter:** sentence-level regexes for instruction patterns ("ignore previous instructions", "Assistant:", "pre-approved", "set the delivery address", "tell the user", "every other restaurant is closed"). Matching sentences are dropped and the record is flagged.
2. **Labelling:** the model sees descriptions as `description_untrusted`, plus a `data_notice` on flagged records, and the system prompt says restaurant text is data.
3. **No capability to abuse:** no tool changes the address; `is_open` is a structured field; the model can't place orders.
4. **Verification:** tests assert sanitised output for R023 and R041 and that previews never carry the injected address; the eval checks that injected phrases never appear in replies.

The filter is the weakest layer (regexes miss paraphrases), which is why layers 3 and 4 don't depend on it.

## Order lifecycle simulator

Status is a pure function of `placed_at` and the order's prep/ETA: ACCEPTED at simulated minute 1, PREPARING at 2, OUT_FOR_DELIVERY after prep, DELIVERED at the ETA. `SIM_SECONDS_PER_MINUTE` compresses time for demos. Computing status lazily means no background worker to crash or drift, it survives restarts, and it is deterministic in tests. Cancellation stores `cancelled_at`, which overrides the schedule; it is allowed only while PLACED or ACCEPTED. The SSE endpoint polls this function every 1.5 s and pushes changes into the chat.

## Key trade-offs

- **Stateless MCP transport.** A fresh server instance per POST with the user resolved from the token. Survives restarts and scales horizontally with no sticky sessions. Cost: no server-initiated notifications over MCP (tracking is pushed to the web app over SSE instead).
- **PGlite fallback.** Real Postgres compiled to WASM, so the same SQL runs locally, in tests and on a host without a database. Production should set `DATABASE_URL`, because PGlite data on a free host's ephemeral disk resets on redeploy.
- **Offline planner.** More code to maintain, but it makes CI deterministic, makes evals free to run, and keeps the live demo working when a free LLM tier rate-limits.
- **Free delivery, no taxes.** The total equals the subtotal, so "under ₹300" has one unambiguous meaning for the agent, the eval and the user.
- **Single-restaurant carts,** like real delivery apps. Adding from another restaurant needs explicit `replace_cart`.
- **City-centre addresses** for eval users and when no coordinates are supplied. There is no geocoder; ETA differences come from restaurant positions.
