import { analyzeProject, TS_VERSION, type AnalysisResult, type PackageMount } from '../analysis/analyze.js';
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
  const analysis = analyzeProject({ displayName, files, checkFiles, packages });
  const behavior = await runBehaviorChecks({ files, checkFiles, analysis, workDir, packages });
  const errors = analysis.diagnostics.filter((d) => d.severity === 'error' && !d.coverageLimit).length;
  const compile: Check = {
    id: 'check:compile',
    name: `TypeScript ${TS_VERSION} type check`,
    kind: 'compile',
    scope: 'project',
    nodeIds: [],
    status: analysis.buildStatus === 'failed' ? 'failed' : 'passed',
    detail: analysis.buildStatus === 'failed' ? `${errors} error(s)` : analysis.buildStatus === 'partial' ? 'No project errors; coverage is partial' : 'No errors',
    origin: 'compiler',
  };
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
  const checks = [compile, ...behavior];
  const buildStatus: BuildStatus = analysis.buildStatus;
  const health = computeHealth(analysis.nodes, diagnostics, checks, buildStatus);
  return { analysis, diagnostics, checks, health, buildStatus };
}
