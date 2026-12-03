import type { BuildStatus, Check, Diagnostic, GraphEdge, GraphNode, HealthLabel, ImpactPath, NodeHealth } from '../types.js';

export function ownerOf(byId: Map<string, GraphNode>, id: string): GraphNode | undefined {
  let n = byId.get(id);
  while (n && n.kind === 'statement') n = n.parentId ? byId.get(n.parentId) : undefined;
  return n;
}

export function moduleOf(byId: Map<string, GraphNode>, id: string): string | null {
  let n = byId.get(id);
  while (n && n.kind !== 'module') n = n.parentId ? byId.get(n.parentId) : undefined;
  return n?.id ?? null;
}

export function reverseReach(edges: GraphEdge[], starts: string[]) {
  const incoming = new Map<string, GraphEdge[]>();
  for (const e of edges) (incoming.get(e.toId) ?? incoming.set(e.toId, []).get(e.toId)!).push(e);
  const prev = new Map<string, GraphEdge>();
  const order: string[] = [];
  const visited = new Set(starts);
  const q = [...starts];
  while (q.length) {
    const cur = q.shift()!;
    for (const e of incoming.get(cur) ?? []) {
      if (visited.has(e.fromId)) continue;
      visited.add(e.fromId);
      prev.set(e.fromId, e);
      order.push(e.fromId);
      q.push(e.fromId);
    }
  }
  const pathFrom = (id: string) => {
    const out: ImpactPath['edges'] = [];
    let cur = id;
    while (prev.has(cur)) {
      const e = prev.get(cur)!;
      out.push({ fromId: e.fromId, toId: e.toId, kind: e.kind });
      cur = e.toId;
    }
    return out;
  };
  return { order, pathFrom };
}

export function computeImpact(nodes: GraphNode[], edges: GraphEdge[], diagnostics: Diagnostic[]) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const d of diagnostics) {
    d.affectedNodeIds = [];
    d.impactPaths = [];
    if (d.severity !== 'error' || d.coverageLimit) continue;
    const startNode = d.nodeId ? ownerOf(byId, d.nodeId) : d.moduleId ? byId.get(d.moduleId) : undefined;
    if (!startNode) continue;
    const starts = [startNode.id];
    const { order, pathFrom } = reverseReach(edges, starts);
    const affected: string[] = [];
    const seenModules = new Set<string>();
    for (const id of order) {
      affected.push(id);
      d.impactPaths.push({ affectedNodeId: id, edges: pathFrom(id) });
      const m = moduleOf(byId, id);
      if (m && m !== d.moduleId && !seenModules.has(m)) {
        seenModules.add(m);
        if (m !== id) {
          affected.push(m);
          d.impactPaths.push({ affectedNodeId: m, edges: pathFrom(id) });
        }
      }
    }
    d.affectedNodeIds = [...new Set(affected)];
  }
}

export function computeHealth(nodes: GraphNode[], diagnostics: Diagnostic[], checks: Check[], buildStatus: BuildStatus): Record<string, NodeHealth> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const health: Record<string, NodeHealth> = {};
  const directDiags = new Map<string, Diagnostic[]>();
  for (const d of diagnostics) {
    if (d.moduleId) (directDiags.get(d.moduleId) ?? directDiags.set(d.moduleId, []).get(d.moduleId)!).push(d);
  }
  const behavior = checks.filter((c) => c.kind === 'behavior');
  const moduleLabel = (id: string): NodeHealth => {
    const own = directDiags.get(id) ?? [];
    const errs = own.filter((d) => d.severity === 'error' && !d.coverageLimit);
    const warns = own.filter((d) => d.severity === 'warning');
    const affectedBy = diagnostics.filter((d) => d.moduleId !== id && d.affectedNodeIds.includes(id)).map((d) => d.id);
    const mine = behavior.filter((c) => c.nodeIds.includes(id));
    let label: HealthLabel;
    if (errs.length) label = 'Error';
    else if (affectedBy.length) label = 'Potentially affected';
    else if (mine.some((c) => c.status === 'pending')) label = 'Checking';
    else if (mine.length && mine.every((c) => c.status === 'passed')) label = 'Checks passed';
    else if (mine.length) label = 'Checks unavailable';
    else label = 'Unchecked';
    return { label, errors: errs.length, warnings: warns.length, diagnosticIds: own.map((d) => d.id), affectedBy };
  };
  for (const n of nodes) if (n.kind === 'module') health[n.id] = moduleLabel(n.id);
  for (const n of nodes) {
    if (n.kind !== 'function') continue;
    const own = diagnostics.filter((d) => d.nodeId && ownerOf(byId, d.nodeId)?.id === n.id);
    const errs = own.filter((d) => d.severity === 'error' && !d.coverageLimit);
    const affectedBy = diagnostics.filter((d) => d.affectedNodeIds.includes(n.id)).map((d) => d.id);
    if (!own.length && !affectedBy.length) continue;
    health[n.id] = {
      label: errs.length ? 'Error' : affectedBy.length ? 'Potentially affected' : 'Unchecked',
      errors: errs.length, warnings: own.length - errs.length, diagnosticIds: own.map((d) => d.id), affectedBy,
    };
  }
  const rollup = (childIds: string[], extra: Diagnostic[], isApp: boolean): NodeHealth => {
    const ids = new Set<string>();
    const errs = new Set<string>();
    const warns = new Set<string>();
    const affectedBy = new Set<string>();
    for (const c of childIds) {
      for (const d of directDiags.get(c) ?? []) {
        ids.add(d.id);
        if (d.severity === 'error' && !d.coverageLimit) errs.add(d.id);
        else if (d.severity === 'warning') warns.add(d.id);
      }
      for (const a of health[c]?.affectedBy ?? []) affectedBy.add(a);
    }
    for (const d of extra) {
      ids.add(d.id);
      if (d.severity === 'error' && !d.coverageLimit) errs.add(d.id);
      else warns.add(d.id);
    }
    const labels = childIds.map((c) => health[c]?.label);
    let label: HealthLabel;
    if (isApp && buildStatus === 'failed') label = 'Build failed';
    else if (errs.size) label = 'Error';
    else if (affectedBy.size) label = 'Potentially affected';
    else if (labels.length && labels.every((l) => l === 'Checks passed')) label = 'Checks passed';
    else if (labels.some((l) => l === 'Checks unavailable')) label = 'Checks unavailable';
    else label = 'Unchecked';
    return { label, errors: errs.size, warnings: warns.size, diagnosticIds: [...ids], affectedBy: [...affectedBy] };
  };
  const modulesOf = (featureId: string) => nodes.filter((n) => n.kind === 'module' && n.parentId === featureId).map((n) => n.id);
  for (const n of nodes) if (n.kind === 'feature') health[n.id] = rollup(modulesOf(n.id), [], false);
  const allModules = nodes.filter((n) => n.kind === 'module').map((n) => n.id);
  health['app'] = rollup(allModules, diagnostics.filter((d) => !d.moduleId), true);
  return health;
}
