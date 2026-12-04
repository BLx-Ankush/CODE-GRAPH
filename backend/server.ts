// The backend's entry on Vercel, where it is the Fastify entrypoint of the `backend` service (see ../vercel.json).
// Vercel's Node runtime intercepts listen() and hands requests to the server it creates, so listen() is not
// awaited: its promise only settles once a real socket listens. Locally, `npm run demo` starts src/main.ts.
import type { FastifyInstance } from 'fastify';
import { buildApp } from './src/app.js';
import { config } from './src/config.js';

const { app }: { app: FastifyInstance } = await buildApp();
app.listen({ port: config.port, host: config.host }).catch((err) => {
  console.error(err);
  process.exit(1);
});
