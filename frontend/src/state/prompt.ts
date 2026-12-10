// Adaptive prompt handling. Auto mode decides between a guided exchange and a
// direct technical plan from what the request names (existing modules,
// functions or files, technical terms and constraints), never from its length.
// The guided questions are built from the project's own modules; they are
// labeled as CodeGraph guidance, not as model output.
import type { GraphIndex } from '@/graph/model';

const TECH_TERMS = [
  'jwt', 'oauth', 'otp', 'totp', '2fa', 'two-factor', 'middleware', 'endpoint', 'route', 'schema', 'interface', 'type', 'async',
  'cache', 'token', 'session', 'expiry', 'expiration', 'ttl', 'webhook', 'database', 'sql', 'api', 'hash', 'bcrypt', 'regex', 'retry',
  'queue', 'refactor', 'extract', 'module', 'function', 'class', 'export', 'import', 'test', 'assert', 'cents', 'rounding', 'email',
  'sms', 'smtp', 'rate limit', 'pagination', 'validation', 'error handling', 'dependency', 'inject', 'callback', 'promise', 'typescript',
];
const CONSTRAINTS = /\b(using|with|without|so that|must|should|only|when|unless|preserve|keep|instead of|returns?|throws?|rounded|expire[sd]?)\b/gi;

export interface PromptSignals {
  symbols: string[];
  terms: string[];
  constraints: number;
  score: number;
}

export function promptSignals(text: string, idx: GraphIndex | null): PromptSignals {
  const lower = text.toLowerCase();
  const symbols = new Set<string>();
  for (const n of idx?.snap.nodes ?? []) {
    if (n.kind !== 'module' && n.kind !== 'function') continue;
    const label = n.label.toLowerCase();
    if (label.length >= 4 && new RegExp(`\\b${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(lower)) symbols.add(n.label);
    const path = n.detail?.path?.toLowerCase();
    if (path && lower.includes(path)) symbols.add(path);
  }
  const terms = TECH_TERMS.filter((t) => new RegExp(`(^|[^a-z])${t.replace(/[-]/g, '\\-')}([^a-z]|$)`).test(lower));
  const constraints = (text.match(CONSTRAINTS) ?? []).length;
  const score = symbols.size * 2 + terms.length + Math.min(constraints, 3);
  return { symbols: [...symbols], terms, constraints, score };
}

/** Guided when the request leaves the what, where or constraints open; technical when it names them. */
export function classifyPrompt(text: string, idx: GraphIndex | null): 'guided' | 'technical' {
  return promptSignals(text, idx).score >= 4 ? 'technical' : 'guided';
}

export const wantsRepair = (text: string) => /\b(fix|repair|resolve|correct|debug|restore)\b/i.test(text);

export type Topic = 'auth' | 'payment' | 'profile' | 'catalog' | 'cart' | 'generic';

export function topicOf(text: string): Topic {
  const t = text.toLowerCase();
  if (/(login|log in|sign[- ]?in|auth|password|session|two-factor|2fa|otp|token)/.test(t)) return 'auth';
  if (/(pay|checkout|charge|refund|invoice|receipt)/.test(t)) return 'payment';
  if (/(profile|account|display name|avatar)/.test(t)) return 'profile';
  if (/(cart|basket)/.test(t)) return 'cart';
  if (/(product|catalog|stock|inventory|discount|price)/.test(t)) return 'catalog';
  return 'generic';
}

/** Suggested goals per topic. They are prompts the user can pick, not claims about the code. */
export const GOALS: Record<Topic, string[]> = {
  auth: ['Add email-based two-factor authentication', 'Expire sessions after inactivity', 'Lock an account after repeated wrong passwords'],
  payment: ['Issue a receipt for each charge', 'Support refunds of a charge', 'Reject charges above a limit'],
  profile: ['Let users change their email address', 'Validate display names'],
  cart: ['Remove a line from the cart', 'Cap the quantity per line'],
  catalog: ['Apply a percentage discount to prices', 'List products that are out of stock'],
  generic: ['Add a new module next to the selected one', 'Extract part of the selected module into its own module'],
};

const HOST_HINT: Record<Topic, RegExp> = {
  auth: /auth|login|session/i,
  payment: /pay|checkout/i,
  profile: /profile|user/i,
  cart: /cart/i,
  catalog: /product|catalog/i,
  generic: /$^/,
};

/** Host module candidates: the context module first, then modules whose name or path matches the topic. */
export function hostCandidates(idx: GraphIndex, topic: Topic, contextModule: string | null): string[] {
  const code = idx.modules.filter((m) => m.kind === 'module');
  const matches = code.filter((m) => HOST_HINT[topic].test(`${m.label} ${m.detail?.path ?? ''}`)).map((m) => m.id);
  const ordered = [...(contextModule ? [contextModule] : []), ...matches, ...code.map((m) => m.id)];
  return [...new Set(ordered)].slice(0, 5);
}
