import { analyzeProject, type AnalysisResult, type PackageMount } from '../analysis/workspace.js';
import { languageInfo } from '../analysis/languages.js';
import { computeHealth, computeImpact } from '../analysis/impact.js';
import { runBehaviorChecks, type CheckFile } from '../checks/runner.js';
import { CHECK_ENV, CHECK_ENV_PATH } from '../checks/env.js';
import type { BuildStatus, Check, Diagnostic, NodeHealth, SourceFile } from '../types.js';
import { shortHash } from '../util.js';

export interface Evaluation {
  analysis: AnalysisResult;
  diagnostics: Diagnostic[];
  checks: Check[];
  health: Record<string, NodeHealth>;
  buildStatus: BuildStatus;
}

/** `packages`: installed npm packages per package directory (project/deps.ts); empty analyzes without them. */
export async function evaluate(displayName: string, files: SourceFile[], suite: CheckFile[], workDir: string, packages: PackageMount[] = []): Promise<Evaluation> {
  const checkFiles: CheckFile[] = suite.length ? [...suite, { path: CHECK_ENV_PATH, content: CHECK_ENV, origin: 'sample-suite' }] : [];
  const analysis = await analyzeProject({ displayName, files, checkFiles, packages });
  const behavior = await runBehaviorChecks({ files, checkFiles, analysis, workDir, packages });
  // One compile check per analyzer. TypeScript keeps the id `check:compile`; a language without a compiler in
  // CodeGraph gets a skipped check that says so, instead of looking verified.
  const compileChecks: Check[] = analysis.compiles.map((c) => {
    const ts = c.languages.includes('typescript');
    const names = c.languages.map((l) => languageInfo(l).name).join(' and ');
    return {
      id: ts ? 'check:compile' : `check:compile:${c.languages.join('+')}`,
      name: c.ran ? c.tool : `${names} compile`,
      kind: 'compile',
      scope: 'project',
      nodeIds: [],
      status: !c.ran ? 'skipped' : c.status === 'failed' ? 'failed' : 'passed',
      detail: c.detail,
      origin: 'compiler',
    };
  });
  const behaviorDiags: Diagnostic[] = behavior
    .filter((c) => c.status === 'failed')
    .map((c) => ({
      id: `diag:${shortHash('behavior|' + c.id)}`,
      category: 'code',
      severity: 'error',
      rule: 'behavior-check-failed',
      message: `Behavior check failed: ${c.name}`,
      moduleId: c.nodeIds[c.nodeIds.length - 1] ?? null,
      nodeId: c.nodeIds[c.nodeIds.length - 1] ?? null,
      span: null,
      evidence: [{ check: c.name, code: null, message: c.detail + (c.expected !== undefined ? ` (expected ${JSON.stringify(c.expected)}, actual ${JSON.stringify(c.actual)})` : '') }],
      causeStatus: 'suspected',
      coverageLimit: false,
      affectedNodeIds: [],
      impactPaths: [],
    }));
  const diagnostics = [...analysis.diagnostics, ...behaviorDiags];
  computeImpact(analysis.nodes, analysis.edges, diagnostics);
  const checks = [...compileChecks, ...behavior];
  const buildStatus: BuildStatus = analysis.buildStatus;
  const health = computeHealth(analysis.nodes, diagnostics, checks, buildStatus);
  return { analysis, diagnostics, checks, health, buildStatus };
}
