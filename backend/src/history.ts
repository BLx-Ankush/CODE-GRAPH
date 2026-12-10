import type { RevisionRecord, Snapshot } from './types.js';
import { TS_VERSION } from './analysis/analyze.js';

export function renderHistory(s: Snapshot, r: RevisionRecord): string {
  const byId = new Map(s.nodes.map((n) => [n.id, n]));
  const label = (id: string | null) => (id ? byId.get(id)?.label ?? id : 'project');
  const out: string[] = [];
  out.push(`# Project memory · ${label('app')}`, '');
  out.push('| Field | Value |', '|---|---|');
  out.push(`| Project | ${s.projectId} (${s.projectKind}) |`);
  out.push(`| Revision | ${s.revision} |`);
  out.push(`| Parent revision | ${r.parentRevision ?? 'none'} |`);
  out.push(`| Source fingerprint | ${s.sourceFingerprint} |`);
  out.push(`| Published | ${s.publishedAt} |`);
  out.push(`| Analyzer | ${s.languages?.length ? s.languages.map((l) => `${l.name}: ${l.analyzer ?? 'not analyzed'}`).join('; ') : `TypeScript ${TS_VERSION}`} |`);
  out.push(`| Coverage | ${s.coverage.status}${s.coverage.reasons.length ? ' — ' + s.coverage.reasons.join(' ') : ''} |`, '');

  out.push('## Revision and architecture', '', '### Features', '');
  const modules = s.nodes.filter((n) => n.kind === 'module');
  for (const f of s.nodes.filter((n) => n.kind === 'feature')) {
    const mods = modules.filter((m) => m.parentId === f.id).map((m) => m.label);
    out.push(`- **${f.label}**${f.detail?.description ? ' — ' + f.detail.description : ''} · modules: ${mods.join(', ') || 'none'}`);
  }
  out.push('', '### Modules', '');
  for (const m of modules) {
    out.push(`#### ${m.label} · \`${m.detail?.path}\``, '');
    if (m.detail?.description) out.push(`- Responsibility: ${m.detail.description}`);
    const fns = s.nodes.filter((n) => n.kind === 'function' && n.parentId === m.id && n.detail?.exported);
    out.push(`- Public interface:${fns.length ? '' : ' none exported'}`);
    for (const f of fns) out.push(`  - \`${f.detail?.signature}\` (L${f.span?.startLine})`);
    const deps = s.edges.filter((e) => e.kind === 'imports' && e.fromId === m.id).map((e) => label(e.toId));
    const users = s.edges.filter((e) => e.kind === 'imports' && e.toId === m.id).map((e) => label(e.fromId));
    out.push(`- Depends on: ${deps.join(', ') || 'none'}`);
    out.push(`- Used by: ${users.join(', ') || 'none'}`);
    out.push(`- Health: ${s.health[m.id]?.label ?? 'Unchecked'}`, '');
  }

  out.push('## Requirements and decisions', '');
  if (!r.requirements.length) out.push('- None recorded yet. Inferred code facts are listed above and are not requirements.');
  for (const q of r.requirements) out.push(`- **${q.kind === 'decision' ? 'Decision' : 'Requirement'}** (${q.id}) · ${q.text} _(origin: ${q.origin}, since ${q.revision})_`);
  out.push('');

  out.push('## Issues and checks', '');
  out.push(`- Build: ${s.buildStatus}`);
  const open = s.diagnostics.filter((d) => !d.coverageLimit);
  out.push(`- Open findings: ${open.length ? '' : 'none'}`);
  for (const d of open) {
    const loc = d.span ? `\`${d.span.path}:${d.span.startLine}\`` : 'no source location';
    out.push(`  - **${d.severity}** \`${d.id}\` · ${label(d.moduleId)} · ${loc} · ${d.evidence.map((e) => e.check + (e.code ? ' ' + e.code : '')).join(' + ')} · ${d.message.split('\n')[0]} (${d.causeStatus})`);
  }
  const cov = s.diagnostics.filter((d) => d.coverageLimit).length;
  if (cov) out.push(`- Coverage limits: ${cov} finding(s) from missing external declarations or configuration.`);
  const b = s.checks.filter((c) => c.kind === 'behavior');
  const count = (st: string) => b.filter((c) => c.status === st).length;
  out.push(`- Behavior checks: ${b.length ? `${count('passed')} passed, ${count('failed')} failed, ${count('skipped')} skipped` : 'none registered'}`);
  for (const c of b.filter((c) => c.status !== 'passed')) out.push(`  - ${c.status}: ${c.name} — ${c.detail.split('\n')[0]}`);
  out.push('');

  out.push('## Accepted history', '');
  r.history.forEach((h, i) => {
    out.push(`${i + 1}. **${h.fromRevision ?? '∅'} → ${h.toRevision}** · ${h.kind} · ${h.at} · ${h.summary}`);
    if (h.request) out.push(`   - Request: ${h.request}`);
    if (h.optionSummary) out.push(`   - Chosen option: ${h.optionSummary}${h.proposalId ? ` (${h.proposalId})` : ''}`);
    if (h.changedPaths.length) out.push(`   - Changed files: ${h.changedPaths.map((p) => '`' + p + '`').join(', ')}`);
    if (h.changedModules.length) out.push(`   - Changed modules: ${h.changedModules.join(', ')}`);
    if (h.checks.length) {
      const p = h.checks.filter((c) => c.status === 'passed').length;
      out.push(`   - Checks: ${p}/${h.checks.length} passed`);
    }
  });
  out.push('');
  return out.join('\n');
}
