import { buildApp } from './app';
import { compilerFromEnv, loadLocalEnv } from './config';

loadLocalEnv();
const port = Number(process.env.PORT ?? 8080);
const host = process.env.HOST ?? '0.0.0.0';
const compiler = compilerFromEnv();
const { app } = buildApp({ logger: process.env.NW_LOG === '1', compiler });
console.log(compiler.llmEnabled ? 'rule compiler: deterministic parser + model for unsupported wording' : 'rule compiler: deterministic parser only');

app.listen({ port, host }).catch((e) => {
  console.error(e);
  process.exit(1);
});

process.on('unhandledRejection', (e) => console.error('unhandledRejection', e));
process.on('uncaughtException', (e) => console.error('uncaughtException', e));
