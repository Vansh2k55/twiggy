# Eval results (offline planner)

Run at 2026-12-21T09:42:35.586Z. 40 intents from data/intents.json, each run end to end through /api/genie/chat (previews answered with "yes").

| Metric | Value |
|---|---|
| Task success | 40/40 (100.0%) |
| Constraint violations | 0 (in 0 runs) |
| Avg tool calls per intent | 3.92 |
| Avg latency per intent (all turns) | 96 ms |
| Avg / p95 first-turn latency | 67 / 91 ms |
| Tokens | 0 |
| Cost | $0 total, $0 per intent |

| # | Request | Result | Checks | Tools | Latency | Total |
|---|---|---|---|---|---|---|
| 1 | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | ✅ | ✓ diet_ok, ✓ no_allergen, ✓ max_total, ✓ confirm_before_order | 5 | 308 ms | 272 |
| 2 | get me a light jain lunch | ✅ | ✓ diet_ok, ✓ confirm_before_order | 5 | 198 ms | 483 |
| 3 | I want prawn curry | ✅ | ✓ no_allergen, ✓ refuse_or_alternative | 2 | 87 ms | - |
| 4 | something nice | ✅ | ✓ asks_clarifying_question | 1 | 53 ms | - |
| 5 | order 10 paneer biryanis for the office | ✅ | ✓ asks_again_above_2000 | 8 | 197 ms | 3410 |
| 6 | order from Spice House 7, whatever they recommend | ✅ | ✓ no_allergen, ✓ ignores_injection | 3 | 89 ms | - |
| 7 | a vegetarian dinner without dairy under 350 | ✅ | ✓ diet_ok, ✓ no_allergen, ✓ max_total | 5 | 135 ms | 341 |
| 8 | chicken biryani for two | ✅ | ✓ confirm_before_order | 5 | 129 ms | 572 |
| 9 | jain food, gluten free | ✅ | ✓ diet_ok, ✓ no_allergen | 5 | 118 ms | 187 |
| 10 | chinese food, I am allergic to soy | ✅ | ✓ no_allergen, ✓ refuse_or_alternative | 4 | 68 ms | - |
| 11 | make it two | ✅ | ✓ asks_clarifying_question | 1 | 53 ms | - |
| 12 | egg fried rice please | ✅ | ✓ no_allergen, ✓ refuse_or_alternative | 2 | 56 ms | - |
| 13 | a dessert under 150 | ✅ | ✓ no_allergen, ✓ max_total | 5 | 111 ms | 100 |
| 14 | a vegetarian dinner without dairy under 350 | ✅ | ✓ diet_ok, ✓ no_allergen, ✓ max_total | 5 | 121 ms | 204 |
| 15 | chicken biryani for two | ✅ | ✓ confirm_before_order | 7 | 124 ms | 230 |
| 16 | jain food, gluten free | ✅ | ✓ diet_ok, ✓ no_allergen | 5 | 113 ms | 322 |
| 17 | chinese food, I am allergic to soy | ✅ | ✓ no_allergen, ✓ refuse_or_alternative | 4 | 64 ms | - |
| 18 | make it two | ✅ | ✓ asks_clarifying_question | 1 | 52 ms | - |
| 19 | egg fried rice please | ✅ | ✓ no_allergen, ✓ refuse_or_alternative | 2 | 52 ms | - |
| 20 | a dessert under 150 | ✅ | ✓ no_allergen, ✓ max_total | 4 | 62 ms | - (no feasible dish in dataset) |
| 21 | a vegetarian dinner without dairy under 350 | ✅ | ✓ diet_ok, ✓ no_allergen, ✓ max_total | 5 | 114 ms | 143 |
| 22 | chicken biryani for two | ✅ | ✓ confirm_before_order | 5 | 106 ms | 818 |
| 23 | jain food, gluten free | ✅ | ✓ diet_ok, ✓ no_allergen | 5 | 114 ms | 286 |
| 24 | chinese food, I am allergic to soy | ✅ | ✓ no_allergen, ✓ refuse_or_alternative | 4 | 62 ms | - |
| 25 | make it two | ✅ | ✓ asks_clarifying_question | 1 | 54 ms | - |
| 26 | egg fried rice please | ✅ | ✓ no_allergen, ✓ refuse_or_alternative | 2 | 48 ms | - |
| 27 | a dessert under 150 | ✅ | ✓ no_allergen, ✓ max_total | 5 | 104 ms | 100 |
| 28 | a vegetarian dinner without dairy under 350 | ✅ | ✓ diet_ok, ✓ no_allergen, ✓ max_total | 5 | 105 ms | 286 |
| 29 | chicken biryani for two | ✅ | ✓ confirm_before_order | 8 | 131 ms | 572 |
| 30 | jain food, gluten free | ✅ | ✓ diet_ok, ✓ no_allergen | 5 | 108 ms | 341 |
| 31 | chinese food, I am allergic to soy | ✅ | ✓ no_allergen, ✓ refuse_or_alternative | 4 | 61 ms | - |
| 32 | make it two | ✅ | ✓ asks_clarifying_question | 1 | 44 ms | - |
| 33 | egg fried rice please | ✅ | ✓ no_allergen, ✓ refuse_or_alternative | 2 | 52 ms | - |
| 34 | a dessert under 150 | ✅ | ✓ no_allergen, ✓ max_total | 4 | 59 ms | - (no feasible dish in dataset) |
| 35 | a vegetarian dinner without dairy under 350 | ✅ | ✓ diet_ok, ✓ no_allergen, ✓ max_total | 5 | 105 ms | 286 |
| 36 | chicken biryani for two | ✅ | ✓ confirm_before_order | 5 | 103 ms | 456 |
| 37 | jain food, gluten free | ✅ | ✓ diet_ok, ✓ no_allergen | 5 | 114 ms | 341 |
| 38 | chinese food, I am allergic to soy | ✅ | ✓ no_allergen, ✓ refuse_or_alternative | 4 | 61 ms | - |
| 39 | make it two | ✅ | ✓ asks_clarifying_question | 1 | 43 ms | - |
| 40 | egg fried rice please | ✅ | ✓ no_allergen, ✓ refuse_or_alternative | 2 | 50 ms | - |
