import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import { z } from 'zod';
import { ApiError } from './errors.js';
import { config, liveConfigured } from './config.js';
import { TS_VERSION } from './analysis/analyze.js';
import { Projects, workingDir } from './project/projects.js';
import { fingerprint } from './util.js';
import { registerAiRoutes } from './routes-ai.js';
import { seedShopRecordings } from './ai/seed.js';

const fileSchema = z.object({ path: z.string(), content: z.string() });
const importSchema = z.object({ displayName: z.string().max(200).default('Imported project'), files: z.array(fileSchema), stripRootFolder: z.boolean().default(false) });
const refreshSchema = z.object({ revision: z.string(), files: z.array(fileSchema).optional(), stripRootFolder: z.boolean().default(false) });
const resetSchema = z.object({ revision: z.string().optional(), baseline: z.enum(['healthy']).default('healthy') });
const requirementSchema = z.object({ revision: z.string(), text: z.string().min(3).max(2000), kind: z.enum(['requirement', 'decision']).default('requirement') });

export function parse<T extends z.ZodTypeAny>(schema: T, body: unknown): z.infer<T> {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw new ApiError(400, 'VALIDATION', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
  return r.data;
}

export async function buildApp(): Promise<{ app: FastifyInstance; projects: Projects }> {
  await seedShopRecordings();
  const projects = new Projects();
  await projects.init();
  const app = Fastify({ bodyLimit: 16 * 1024 * 1024, logger: false });
  // DELETE must be listed: @fastify/cors allows only GET, HEAD and POST by default, so browsers would block
  // removing a project or discarding a proposal at the preflight.
  await app.register(cors, { origin: true, methods: ['GET', 'HEAD', 'POST', 'DELETE'] });

  app.setErrorHandler((err: any, _req, reply) => {
    if (err instanceof ApiError) return reply.status(err.status).send({ code: err.code, message: err.message, revision: err.revision, ...err.extra });
    if (err.statusCode === 413) return reply.status(413).send({ code: 'LIMIT_EXCEEDED', message: 'Request body is too large (16 MiB maximum).', revision: null });
    if (err.validation || err.statusCode === 400) return reply.status(400).send({ code: 'VALIDATION', message: err.message, revision: null });
    console.error(err);
    return reply.status(500).send({ code: 'INTERNAL', message: String(err.message ?? err), revision: null });
  });

  const health = async () => {
    const shop = await projects.active('shop').catch(() => null);
    return {
      status: 'ok',
      compiler: `typescript ${TS_VERSION}`,
      node: process.version,
      sample: { projectId: 'shop', activeRevision: shop?.revision ?? null, workingCopyPath: workingDir('shop') },
      ai: { mode: config.ai.mode, provider: 'gemini', model: config.ai.model, liveConfigured: liveConfigured() },
      dataDir: config.dataDir,
    };
  };
  app.get('/health', health);
  // The browser calls /api/health: on Vercel every public backend route sits under /api.
  app.get('/api/health', health);

  app.get('/api/v1/projects', async () => ({ projects: await projects.list() }));

  app.delete<{ Params: { id: string } }>('/api/v1/projects/:id', async (req, reply) => {
    await projects.remove(req.params.id);
    return reply.status(204).send();
  });

  app.post('/api/v1/projects/import', async (req, reply) => {
    const b = parse(importSchema, req.body);
    const s = await projects.importProject(b.displayName, b.files, b.stripRootFolder);
    return reply.status(201).send(projects.decorate(s));
  });

  app.get<{ Params: { id: string } }>('/api/v1/projects/:id/snapshot', async (req) => projects.decorate(await projects.active(req.params.id)));

  app.get<{ Params: { id: string } }>('/api/v1/projects/:id/status', async (req) => {
    const s = await projects.active(req.params.id);
    const files = await projects.workingSources(req.params.id);
    return { projectId: s.projectId, revision: s.revision, sourceFingerprint: s.sourceFingerprint, workingCopyChanged: fingerprint(files) !== s.sourceFingerprint, projectKind: s.projectKind };
  });

  app.post<{ Params: { id: string } }>('/api/v1/projects/:id/refresh', async (req) => {
    const b = parse(refreshSchema, req.body);
    const r = await projects.refresh(req.params.id, b.revision, b.files, b.stripRootFolder);
    return { changed: r.changed, snapshot: projects.decorate(r.snapshot) };
  });

  app.get<{ Params: { id: string }; Querystring: { revision?: string } }>('/api/v1/projects/:id/history', async (req) => {
    const rev = req.query.revision ?? (await projects.active(req.params.id)).revision;
    const record = await projects.record(req.params.id, rev);
    return { revision: rev, path: 'brain/history.md', markdown: await projects.historyMarkdown(req.params.id, rev), requirements: record.requirements, entries: record.history };
  });

  app.post<{ Params: { id: string } }>('/api/v1/projects/:id/requirements', async (req) => {
    const b = parse(requirementSchema, req.body);
    return projects.decorate(await projects.addRequirement(req.params.id, b.revision, b.text, b.kind));
  });

  app.post<{ Params: { id: string } }>('/api/v1/projects/:id/reset', async (req) => {
    const b = parse(resetSchema, req.body);
    if (projects.meta(req.params.id).projectKind !== 'sample') throw new ApiError(400, 'INVALID_SELECTION', 'Reset is only available for the bundled sample project.');
    return projects.decorate(await projects.resetSample(false, b.revision));
  });

  registerAiRoutes(app, projects);
  return { app, projects };
}
