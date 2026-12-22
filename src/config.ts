// Central configuration. Every knob is an env var so the deployed app needs no code changes.
const num = (v: string | undefined, d: number) => (v !== undefined && v !== '' && !Number.isNaN(Number(v)) ? Number(v) : d);

export const config = {
  port: num(process.env.PORT, 3000),
  /** Postgres connection string (Neon/Supabase). If unset, an embedded PGlite database is used. */
  databaseUrl: process.env.DATABASE_URL || '',
  /** Directory for the embedded PGlite database ("memory://" for an in-memory one). */
  pgliteDir: process.env.PGLITE_DIR || './.pgdata',
  /** Base URL Genie uses to reach its own MCP endpoint (loopback by default). */
  selfUrl: process.env.SELF_URL || `http://127.0.0.1:${num(process.env.PORT, 3000)}`,

  // Commerce rules
  highValueThreshold: num(process.env.HIGH_VALUE_THRESHOLD, 2000),
  confirmationTtlSeconds: num(process.env.CONFIRMATION_TTL_SECONDS, 600),
  maxQuantityPerItem: num(process.env.MAX_QTY_PER_ITEM, 20),
  maxDeliveryKm: num(process.env.MAX_DELIVERY_KM, 20),
  /** Real seconds per simulated minute for the order-status simulator. */
  simSecondsPerMinute: num(process.env.SIM_SECONDS_PER_MINUTE, 4),
  /** If "true", restaurants are also closed outside their open_hours (IST). is_open=false is always enforced. */
  enforceOpenHours: process.env.ENFORCE_OPEN_HOURS === 'true',

  // LLM (any OpenAI-compatible endpoint: Groq, Gemini, OpenRouter, OpenAI)
  llmBaseUrl: process.env.LLM_BASE_URL || 'https://api.groq.com/openai/v1',
  llmApiKey: process.env.LLM_API_KEY || '',
  llmModel: process.env.LLM_MODEL || 'llama-3.3-70b-versatile',
  /** USD per 1M tokens, for the cost column of the eval report. */
  llmPriceIn: num(process.env.LLM_PRICE_IN_PER_M, 0.59),
  llmPriceOut: num(process.env.LLM_PRICE_OUT_PER_M, 0.79),
  agentMaxSteps: num(process.env.AGENT_MAX_STEPS, 8),
};

export const llmEnabled = () => Boolean(config.llmApiKey);
