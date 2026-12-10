// The contract between the workspace analysis (workspace.ts) and one language analyzer. An adapter turns
// the files of its languages into graph nodes below the feature level (modules, functions, statements and
// the resources they use), the edges between them and the findings it can prove. It never invents a
// feature or the application node: the workspace groups every language's modules into the same features.
import type { BuildStatus, DataFlow, Diagnostic, FlowEdge, GraphEdge, GraphNode, LanguageId, SourceFile } from '../types.js';
import type { FeatureGroups } from './groups.js';

export interface Manifest {
  name?: string;
  features?: { name: string; description?: string; paths: string[] }[];
  modules?: Record<string, { label?: string; description?: string }>;
}

export interface AdapterInput {
  /** Every accepted file of the project, so an adapter can read configuration and cross-language files. */
  files: Map<string, string>;
  /** The source files of this adapter's languages, sorted by path. */
  sources: SourceFile[];
  manifest: Manifest;
  groups: FeatureGroups;
}

export interface CompileResult {
  /** True when a real compiler or type checker ran, false for parsing and name resolution only. */
  ran: boolean;
  tool: string;
  status: BuildStatus;
  detail: string;
}

export interface AdapterOutput {
  /** Modules (parentId from groups.featureFor), their functions and statements, and `resource` nodes (parentId null). */
  nodes: GraphNode[];
  edges: GraphEdge[];
  flowEdges: FlowEdge[];
  dataFlows: DataFlow[];
  /** Findings with moduleId and nodeId already resolved to this adapter's nodes. */
  diagnostics: Diagnostic[];
  compile: CompileResult;
  /** Reasons make coverage partial (something could not be analyzed); notes are informational. */
  reasons: string[];
  notes: string[];
}

export interface LanguageAdapter {
  name: string;
  languages: LanguageId[];
  analyze(input: AdapterInput): AdapterOutput | Promise<AdapterOutput>;
}
