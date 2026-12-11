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
  if (s.frameworks?.length) out.push(`frameworks and platforms recognized: ${s.frameworks.map((f) => `${f.name} (${f.category}${f.language ? `, ${f.language}` : ''})`).join(', ')}`);
  out.push('edge confidence: exact = stated in the source or resolved by a compiler; inferred = matched by the named rule (a framework convention, a URL or name match). Say which one a claim rests on.');
  out.push('');

  out.push('## SELECTED NODE');
  out.push(ref(node));
  const d0 = node.detail;
  if (d0?.route || d0?.framework || d0?.role) out.push(`role: ${d0.role ?? node.kind}${d0.framework ? ` (${d0.framework})` : ''}${d0.route ? ` | route: ${d0.route}` : ''}`);
  for (const r of d0?.security ?? []) out.push(`access rule: ${r.rule} (${r.source}${r.span ? ` @ ${r.span.path}:${r.span.startLine}` : ''}, ${r.confidence})`);
  if (node.kind === 'resource') {
    out.push(`resource: ${d0?.resourceType}${d0?.technology ? ` | technology: ${d0.technology}` : ''}${d0?.description ? ` | ${d0.description}` : ''}`);
    out.push('## EVERY USE OF THIS RESOURCE (component -[kind, confidence, rule]-> resource @ evidence)');
    for (const e of s.edges.filter((x) => x.toId === node.id || x.fromId === node.id).slice(0, 80)) {
      out.push(`- ${lbl(e.fromId)} -[${e.kind}, ${e.confidence ?? 'exact'}, ${e.rule ?? '-'}]-> ${lbl(e.toId)}${e.span ? ` @ ${e.span.path}:${e.span.startLine}: ${lineAt(e.span.path, e.span.startLine)}` : ''}${e.via ? ` | ${e.via}` : ''}`);
      for (const id of [e.fromId, e.toId]) if (byId.has(id)) citeable.add(id);
    }
  }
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
    const how = (e: (typeof s.edges)[number]) => `${e.confidence && e.confidence !== 'exact' ? `, ${e.confidence}` : ''}${e.rule ? `, ${e.rule}` : ''}${e.via ? ` | ${e.via}` : ''}`;
    for (const e of inEdges) out.push(`- [${e.kind}${how(e)}] ${e.fromId} -> ${e.toId}${e.span ? ` @ ${e.span.path}:${e.span.startLine}: ${lineAt(e.span.path, e.span.startLine)}` : ''}`);
    out.push('## CALLS, IMPORTS AND DATA ACCESS OUT OF THIS MODULE');
    for (const e of outEdges) {
      const t = byId.get(e.toId);
      out.push(`- [${e.kind}${how(e)}] ${e.fromId} -> ${e.toId}${t?.kind === 'resource' ? ` (${t.detail?.resourceType}${t.detail?.technology ? `, ${t.detail.technology}` : ''})` : ''}${e.span ? ` @ ${e.span.path}:${e.span.startLine}` : ''}`);
      if (t?.kind === 'resource') citeable.add(t.id);
    }
    const roles = s.nodes.filter((n) => fnIds.has(n.id) && (n.detail?.route || n.detail?.security?.length || n.detail?.framework));
    if (roles.length) {
      out.push('## ROUTES, HANDLERS AND ACCESS RULES IN THIS MODULE');
      for (const n of roles) out.push(`- ${n.id}: ${n.detail?.role ?? n.kind}${n.detail?.framework ? ` (${n.detail.framework})` : ''}${n.detail?.route ? ` ${n.detail.route}` : ''}${n.detail?.security?.length ? ` | access: ${n.detail.security.map((r) => `${r.rule} [${r.source}, ${r.confidence}]`).join('; ')}` : ''}`);
    }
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

  const scopeIds = moduleId ? new Set([moduleId, ...s.nodes.filter((n) => n.parentId === moduleId).map((n) => n.id)]) : null;
  const links = (s.links ?? []).filter((l) => !scopeIds || scopeIds.has(l.fromId) || scopeIds.has(l.toId) || l.viaId === node.id || l.fromId === node.id || l.toId === node.id);
  if (links.length) {
    out.push('## CONNECTIONS ACROSS LANGUAGES AND SERVICES (from -> to, through, rule, evidence)');
    for (const l of links.slice(0, 60)) {
      out.push(`- [${l.kind}, ${l.confidence}, ${l.rule}] ${lbl(l.fromId)} (${l.fromLanguage ?? '?'}) -> ${lbl(l.toId)} (${l.toLanguage ?? '?'})${l.viaId ? ` through ${lbl(l.viaId)}` : ''} | ${l.evidence}${l.spans.length ? ` @ ${l.spans.map((x) => `${x.path}:${x.startLine}`).join(', ')}` : ''}`);
      for (const id of [l.fromId, l.toId, l.viaId]) if (id && byId.has(id)) citeable.add(id);
    }
    out.push('');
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
