import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, llmEnabled } from './config.ts';
import { getDb } from './db.ts';
import { loadCatalogue } from './domain/commerce.ts';
import { apiRouter } from './api.ts';
import { handleMcp } from './mcp.ts';

export async function createApp() {
  await getDb();
  await loadCatalogue();
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '200kb' }));

  // CORS: MCP Inspector and browser-based MCP clients call /mcp cross-origin.
  app.use((req, res, next) => {
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID');
    res.set('Access-Control-Expose-Headers', 'Mcp-Session-Id, WWW-Authenticate');
    res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') return void res.sendStatus(204);
    next();
  });

  app.post('/mcp', handleMcp);
  // Stateless server: no server-initiated stream, no sessions to delete.
  app.get('/mcp', (_req, res) => res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed. Use POST (stateless Streamable HTTP).' }, id: null }));
  app.delete('/mcp', (_req, res) => res.status(405).set('Allow', 'POST').end());

  app.use('/api', apiRouter());

  const here = path.dirname(fileURLToPath(import.meta.url));
  app.use(express.static(path.resolve(here, '..', 'public'), { extensions: ['html'] }));
  return app;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  createApp().then((app) => {
    app.listen(config.port, () => {
      console.log(`Twiggy listening on :${config.port}  (db: ${config.databaseUrl ? 'postgres' : 'pglite ' + config.pgliteDir}, agent: ${llmEnabled() ? config.llmModel : 'offline planner'})`);
    });
  });
}
