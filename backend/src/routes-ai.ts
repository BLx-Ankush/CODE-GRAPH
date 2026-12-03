import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parse } from './app.js';
import { Builder } from './builder/builder.js';
import { ask, suggestFeatures } from './explorer.js';
import type { Projects } from './project/projects.js';

const askSchema = z.object({ revision: z.string(), nodeId: z.string(), question: z.string().min(3).max(2000) });
const optionsSchema = z.object({
  revision: z.string(),
  moduleId: z.string(),
  intent: z.enum(['repair', 'create-module']),
  issueId: z.string().nullish(),
  brief: z.string().max(4000).default(''),
});
const previewSchema = z.object({ revision: z.string(), optionId: z.string() });
const applySchema = z.object({ revision: z.string(), proposalId: z.string(), candidateDigest: z.string(), requestId: z.string().min(4).max(200) });
const predictSchema = z.object({ proposalId: z.string(), predictedModuleIds: z.array(z.string()) });
const revSchema = z.object({ revision: z.string() });

type P = { Params: { id: string } };
type PP = { Params: { id: string; proposalId: string } };

export function registerAiRoutes(app: FastifyInstance, projects: Projects) {
  const builder = new Builder(projects);
  const base = '/api/v1/projects/:id';
  app.post<P>(`${base}/ask`, async (req) => ask(projects, req.params.id, parse(askSchema, req.body)));
  app.post<P>(`${base}/feature-suggestions`, async (req) => suggestFeatures(projects, req.params.id, parse(revSchema, req.body)));
  app.post<P>(`${base}/options`, async (req) => builder.options(req.params.id, parse(optionsSchema, req.body)));
  app.post<P>(`${base}/previews`, async (req) => builder.preview(req.params.id, parse(previewSchema, req.body)));
  app.get<PP>(`${base}/proposals/:proposalId`, async (req) => {
    const p = await builder.getProposal(req.params.id, req.params.proposalId);
    return { ...p.preview, prediction: p.preview.prediction, predictionResult: p.prediction ?? null, appliedRevision: p.appliedRevision ?? null };
  });
  app.delete<PP>(`${base}/proposals/:proposalId`, async (req) => builder.discard(req.params.id, req.params.proposalId));
  app.post<P>(`${base}/predictions`, async (req) => builder.predict(req.params.id, parse(predictSchema, req.body)));
  app.post<P>(`${base}/apply`, async (req) => builder.apply(req.params.id, parse(applySchema, req.body)));
}
