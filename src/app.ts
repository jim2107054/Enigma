import Fastify, { FastifyInstance } from 'fastify';
import { Engine } from './engine';
import { RuleCompileService } from './compile-service';
import { CombineMode } from './evaluator';
import { stringifyExact } from './exact-json';

export function buildApp(opts: { logger?: boolean; combine?: CombineMode; compiler?: RuleCompileService } = {}): { app: FastifyInstance; engine: Engine } {
  const engine = new Engine(opts.combine ?? (process.env.NW_COMBINE === 'first' ? 'first' : 'severity'), opts.compiler);
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 8 * 1024 * 1024 });

  // Accept any content type; parse the JSON ourselves so we can answer MALFORMED_JSON exactly.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', { parseAs: 'string' }, (_req, body, done) => {
    const text = typeof body === 'string' ? body : String(body);
    try {
      done(null, { ok: true, value: JSON.parse(text) });
    } catch {
      done(null, { ok: false });
    }
  });

  app.get('/', async () => 'Enigma , Server is running');

  app.get('/health', async () => ({ status: 'ok' }));

  app.post('/decide', async (req, reply) => {
    const parsed = req.body as { ok: boolean; value?: unknown } | undefined;
    if (!parsed || !parsed.ok) {
      return reply.code(400).send({ error: 'MALFORMED_JSON' });
    }
    const res = await engine.handle(parsed.value);
    return reply.code(res.status).type('application/json').send(stringifyExact(res.body));
  });

  app.setErrorHandler((error, _req, reply) => {
    const e = error as { statusCode?: number };
    if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) {
      void reply.code(400).send({ error: 'MALFORMED_JSON' });
    } else {
      void reply.code(500).send({ error: 'INTERNAL' });
    }
  });

  const purge = setInterval(() => engine.purgeIdle(24 * 3600 * 1000), 10 * 60 * 1000);
  purge.unref();
  app.addHook('onClose', async () => clearInterval(purge));

  return { app, engine };
}
