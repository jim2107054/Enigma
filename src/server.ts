import { buildApp } from './app';

const port = Number(process.env.PORT ?? 8080);
const host = process.env.HOST ?? '0.0.0.0';
const { app } = buildApp({ logger: process.env.NW_LOG === '1' });

app.listen({ port, host }).catch((e) => {
  console.error(e);
  process.exit(1);
});

process.on('unhandledRejection', (e) => console.error('unhandledRejection', e));
process.on('uncaughtException', (e) => console.error('uncaughtException', e));
