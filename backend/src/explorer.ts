import { z } from 'zod';
import { aiCall } from './ai/provider.js';
import { buildContext } from './ai/context.js';
import { invalid, notFound, stale } from './errors.js';
import type { Projects } from './project/projects.js';
import type { Span } from './types.js';

const askSchema = z.object({
  answer: z.string().min(1),
  citations: z.array(z.object({ nodeId: z.string(), startLine: z.number().int().optional(), endLine: z.number().int().optional(), reason: z.string() })),
  missingEvidence: z.array(z.string()),
});

const featureSchema = z.object({
  features: z.array(z.object({ name: z.string().min(1).max(60), description: z.string(), moduleIds: z.array(z.string()).min(1) })).min(1).max(12),
});

const ASK_SYSTEM = `You are the Explorer of a code intelligence tool for software projects in any language (TypeScript, JavaScript, Java, Python, COBOL, JCL and others).
Answer the user's question using ONLY the supplied context (source with line numbers, call graph, data flow, diagnostics, requirements).
Rules:
- Every factual claim about the code must be supported by a citation. Cite nodeIds that appear in the NODE INDEX, optionally narrowed with startLine/endLine taken from the line-numbered source.
- Prefer citing the narrowest function or statement that proves the claim.
- If the context does not contain enough evidence, say so plainly in the answer and list what is missing in missingEvidence. Never invent files, functions or behavior.
- Distinguish confirmed facts (compiler/test evidence) from suspicions.
- Keep the answer under 180 words, plain language suitable for a student. Reference code names in backticks.
Return JSON only.`;

const FEATURE_SYSTEM = `You group the modules of a software application (in any language) into user-facing features or workflows.
Use only the module ids listed in MODULES. Each feature cites the module ids that implement it. A module may appear in more than one feature.
Names are 1-4 words. Descriptions are one sentence grounded in the listed functions and dependencies. Return JSON only.`;

export async function ask(projects: Projects, id: string, b: { revision: string; nodeId: string; question: string }) {
  const s = await projects.active(id);
  if (b.revision !== s.revision) throw stale(`You are viewing ${b.revision} but the active revision is ${s.revision}.`, s.revision);
  const byId = new Map(s.nodes.map((n) => [n.id, n]));
  if (!byId.has(b.nodeId)) throw notFound(`Node ${b.nodeId}`, s.revision);
  const rec = await projects.record(id, s.revision);
  const ctx = buildContext(s, rec, { nodeId: b.nodeId });
  const r = await aiCall({
    op: 'ask',
    fingerprint: s.sourceFingerprint,
    target: b.nodeId,
    request: b.question,
    system: ASK_SYSTEM,
    user: `${ctx.text}\n\n## QUESTION about ${b.nodeId}\n${b.question}`,
    schema: askSchema,
  });
  const dropped: string[] = [];
  const citations = r.data.citations.flatMap((c) => {
    const n = byId.get(c.nodeId);
    if (!n || !n.span) {
      dropped.push(c.nodeId);
      return [];
    }
    let span: Span = n.span;
    if (c.startLine && c.startLine >= n.span.startLine && c.startLine <= n.span.endLine) {
      const end = c.endLine && c.endLine >= c.startLine && c.endLine <= n.span.endLine ? c.endLine : c.startLine;
      span = { path: n.span.path, startLine: c.startLine, endLine: end };
    }
    return [{ nodeId: n.id, label: n.label, kind: n.kind, span, reason: c.reason }];
  });
  const missing = [...r.data.missingEvidence];
  if (!citations.length && !missing.length) missing.push('The answer could not be tied to any node in this revision; treat it as unverified.');
  return {
    revision: s.revision,
    nodeId: b.nodeId,
    question: b.question,
    answer: r.data.answer,
    citations,
    droppedCitations: dropped,
    missingEvidence: missing,
    origin: r.origin,
    ...(r.recordedRequest ? { recordedQuestion: r.recordedRequest, fallbackReason: r.fallbackReason } : {}),
  };
}

export async function suggestFeatures(projects: Projects, id: string, b: { revision: string }) {
  const s = await projects.active(id);
  if (b.revision !== s.revision) throw stale(`The active revision is ${s.revision}.`, s.revision);
  const modules = new Set(s.nodes.filter((n) => n.kind === 'module').map((n) => n.id));
  if (!modules.size) throw invalid('The project has no modules to group.', s.revision);
  const rec = await projects.record(id, s.revision);
  const ctx = buildContext(s, rec, { nodeId: 'app' });
  const r = await aiCall({
    op: 'features',
    fingerprint: s.sourceFingerprint,
    target: 'app',
    request: 'feature suggestions',
    system: FEATURE_SYSTEM,
    user: ctx.text,
    schema: featureSchema,
    validate: (d) => d.features.flatMap((f) => f.moduleIds.filter((m) => !modules.has(m)).map((m) => `features[${f.name}] cites unknown module id ${m}`)),
  });
  return {
    revision: s.revision,
    origin: r.origin,
    ...(r.fallbackReason ? { fallbackReason: r.fallbackReason } : {}),
    note: 'Suggestions only. They do not change feature membership, issue counts or coverage.',
    features: r.data.features.map((f) => ({ ...f, moduleIds: f.moduleIds.filter((m) => modules.has(m)) })),
  };
}
