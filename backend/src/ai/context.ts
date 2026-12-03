import type { GraphNode, RevisionRecord, Snapshot } from '../types.js';
import { moduleOf } from '../analysis/impact.js';
import { numbered } from '../util.js';

export interface BuiltContext {
  text: string;
  citeable: Set<string>;
  moduleId: string | null;
  neighborModuleIds: string[];
}

export function buildContext(s: Snapshot, rec: RevisionRecord, opts: { nodeId: string; issueId?: string | null; includeFiles?: string[]; fullSources?: boolean }): BuiltContext {
  const byId = new Map(s.nodes.map((n) => [n.id, n]));
  const files = new Map(s.files.map((f) => [f.path, f.content]));
  const node = byId.get(opts.nodeId)!;
  const moduleId = node.kind === 'module' ? node.id : moduleOf(byId, node.id);
  const out: string[] = [];
  const citeable = new Set<string>();
  const ref = (n: GraphNode) => `${n.id} | ${n.kind} | ${n.label}${n.span ? ` | ${n.span.path}:${n.span.startLine}-${n.span.endLine}` : ''}`;
  const lbl = (id: string) => byId.get(id)?.label ?? id;
  const lineAt = (p: string, l: number) => (files.get(p) ?? '').split('\n')[l - 1]?.trim() ?? '';

  out.push('## PROJECT');
  out.push(`name: ${byId.get('app')?.label} | kind: ${s.projectKind} | revision: ${s.revision} | build: ${s.buildStatus} | coverage: ${s.coverage.status}`);
  const imp = s.files.map((f) => f.content).join('\n');
  out.push(`relative import style: ${/from '\.[^']*\.js'/.test(imp) ? "with .js extensions (e.g. './x.js')" : "extensionless (e.g. './x')"}`);
  out.push(`files: ${s.files.map((f) => f.path).join(', ')}`);
  out.push('');

  out.push('## SELECTED NODE');
  out.push(ref(node));
  out.push('');

  const modules = s.nodes.filter((n) => n.kind === 'module');
  const neighborModuleIds: string[] = [];
  if (!moduleId) {
    out.push('## MODULES');
    for (const m of modules) {
      out.push(`- ${m.id} "${m.label}" (${m.detail?.path}) feature=${lbl(m.parentId!)} health=${s.health[m.id]?.label}${m.detail?.description ? ' — ' + m.detail.description : ''}`);
      for (const f of s.nodes.filter((n) => n.kind === 'function' && n.parentId === m.id && n.detail?.exported)) out.push(`    ${f.id}: ${f.detail?.signature}`);
      citeable.add(m.id);
    }
    out.push('', '## MODULE DEPENDENCIES (importer -> imported)');
    for (const e of s.edges.filter((e) => e.kind === 'imports')) out.push(`- ${lbl(e.fromId)} -> ${lbl(e.toId)}`);
    out.push('');
  } else {
    const mod = byId.get(moduleId)!;
    const fnIds = new Set(s.nodes.filter((n) => n.parentId === moduleId).map((n) => n.id));
    fnIds.add(moduleId);
    const inEdges = s.edges.filter((e) => fnIds.has(e.toId) && !fnIds.has(e.fromId));
    const outEdges = s.edges.filter((e) => fnIds.has(e.fromId) && !fnIds.has(e.toId));
    for (const e of [...inEdges.map((x) => x.fromId), ...outEdges.map((x) => x.toId)]) {
      const m = byId.get(e)?.kind === 'module' ? e : moduleOf(byId, e);
      if (m && m !== moduleId && !neighborModuleIds.includes(m)) neighborModuleIds.push(m);
    }
    const src = files.get(mod.detail!.path!) ?? '';
    const lines = src.split('\n').length;
    out.push(`## SOURCE OF MODULE ${mod.label} (${mod.detail?.path}) — line-numbered`);
    if (lines <= 450 || opts.fullSources) out.push(numbered(src));
    else if (node.span) out.push(numbered(src, Math.max(1, node.span.startLine - 25), node.span.endLine + 25));
    out.push('');
    out.push('## CALLS INTO THIS MODULE (caller -> callee @ call site)');
    for (const e of inEdges) out.push(`- ${e.fromId} -> ${e.toId}${e.span ? ` @ ${e.span.path}:${e.span.startLine}: ${lineAt(e.span.path, e.span.startLine)}` : ''}`);
    out.push('## CALLS AND IMPORTS OUT OF THIS MODULE');
    for (const e of outEdges) out.push(`- [${e.kind}] ${e.fromId} -> ${e.toId}${e.span ? ` @ ${e.span.path}:${e.span.startLine}` : ''}`);
    const flows = s.dataFlows.filter((d) => fnIds.has(d.fromId) || fnIds.has(d.toId));
    if (flows.length) {
      out.push('## DATA FLOW AT CALL SITES (argument -> parameter, result binding)');
      for (const d of flows.slice(0, 60)) out.push(`- ${lbl(d.fromId)} -> ${lbl(d.toId)} @ ${d.span?.path}:${d.span?.startLine}: ${d.bindings.map((b) => `${b.argument} -> ${b.parameter}`).join(', ') || '(no args)'}${d.resultBinding ? ` => ${d.resultBinding}` : ''}`);
    }
    out.push('');
    out.push('## NEIGHBOR MODULE INTERFACES');
    for (const nm of neighborModuleIds) {
      const m = byId.get(nm)!;
      out.push(`- ${m.id} "${m.label}" (${m.detail?.path})${m.detail?.description ? ' — ' + m.detail.description : ''}`);
      for (const f of s.nodes.filter((n) => n.kind === 'function' && n.parentId === nm)) out.push(`    ${f.id} L${f.span?.startLine}: ${f.detail?.signature}`);
    }
    out.push('');
    for (const p of new Set([...(opts.includeFiles ?? []), ...(opts.fullSources ? neighborModuleIds.map((n) => byId.get(n)!.detail!.path!) : [])])) {
      if (p === mod.detail?.path || !files.has(p)) continue;
      out.push(`## SOURCE OF ${p} — line-numbered`, numbered(files.get(p)!), '');
    }
    for (const id of [moduleId, ...neighborModuleIds]) {
      citeable.add(id);
      for (const n of s.nodes) if (n.parentId === id && n.kind === 'function') citeable.add(n.id);
    }
    for (const n of s.nodes) if (n.kind === 'statement' && moduleOf(byId, n.id) === moduleId) citeable.add(n.id);
  }

  const diags = s.diagnostics.filter((d) => !moduleId || d.moduleId === moduleId || d.id === opts.issueId || d.affectedNodeIds.includes(moduleId));
  out.push('## DIAGNOSTICS (deterministic evidence)');
  if (!diags.length) out.push('none');
  for (const d of diags) {
    out.push(`- ${d.id}${d.id === opts.issueId ? ' [SELECTED ISSUE]' : ''} ${d.severity} ${d.category}/${d.rule} in ${lbl(d.moduleId ?? 'app')} at ${d.span ? `${d.span.path}:${d.span.startLine}` : 'no location'} (${d.causeStatus}): ${d.message.split('\n')[0]}`);
    for (const e of d.evidence) out.push(`    evidence ${e.check}${e.code ? ' ' + e.code : ''}: ${e.message.split('\n')[0]}`);
    for (const p of d.impactPaths.filter((x) => byId.get(x.affectedNodeId)?.kind === 'module')) out.push(`    affects ${lbl(p.affectedNodeId)} via ${p.edges.map((e) => `${lbl(e.fromId)} -${e.kind}-> ${lbl(e.toId)}`).join(', ')}`);
  }
  const failing = s.checks.filter((c) => c.status === 'failed');
  if (failing.length) {
    out.push('## FAILING CHECKS');
    for (const c of failing) out.push(`- ${c.name}: ${c.detail.split('\n')[0]}`);
  }
  out.push('');
  out.push('## REQUIREMENTS AND DECISIONS (user-stated; must be preserved)');
  if (!rec.requirements.length) out.push('none recorded');
  for (const r of rec.requirements) out.push(`- [${r.kind}] ${r.text}`);
  out.push('');
  out.push('## NODE INDEX (the only valid citation targets)');
  for (const id of citeable) out.push(ref(byId.get(id)!));
  return { text: out.join('\n'), citeable, moduleId, neighborModuleIds };
}
