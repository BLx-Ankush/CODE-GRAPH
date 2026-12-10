import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { analyzeProject } from '../analysis/workspace.js';
import { fingerprint, nowIso, readTree } from '../util.js';
import { seedRecording } from './recordings.js';

export const breakAuth = (src: string) => src.replace(/export function verifySession[\s\S]*?\n}\n\n/, '');

export async function breakSample(dir: string) {
  const f = path.join(dir, 'src', 'auth', 'auth.ts');
  await fs.writeFile(f, breakAuth((await fs.readFile(f, 'utf8')).replace(/\r\n/g, '\n')), 'utf8');
}

export const TWOFA_BRIEF = 'Add email-based two-factor authentication without breaking the existing login';
export const TWOFA_SUMMARY = 'Add OTP and Email services and a two-step sign-in in Authentication';
export const REPAIR_LOCAL = 'Restore verifySession as a local helper inside Authentication';
export const REPAIR_SESSION = 'Extract session handling into a new Session module used by Authentication';

const AUTH = 'module:src/auth/auth.ts';
export const DISCOUNT_BRIEF = 'Add a Discounts module that takes 10% off, rounding the discount down to whole cents';
export const DISCOUNT_SUMMARY = 'Create a Discount module used by Products';

export async function seedShopRecordings() {
  const files = (await readTree(config.sampleDir)).sort((a, b) => (a.path < b.path ? -1 : 1));
  const rec = async (name: string) => (await fs.readFile(path.join(config.sampleDir, '..', 'recorded', name), 'utf8')).replace(/\r\n/g, '\n');
  const healthyAuth = files.find((f) => f.path === 'src/auth/auth.ts')!.content;
  const fpHealthy = fingerprint(files);
  const brokenFiles = files.map((f) => (f.path === 'src/auth/auth.ts' ? { ...f, content: breakAuth(f.content) } : f));
  const fpBroken = fingerprint(brokenFiles);
  const issue = (await analyzeProject({ displayName: 'Shop', files: brokenFiles })).diagnostics.find((d) => d.rule === 'unresolved-reference');
  const at = nowIso();
  const add = (op: string, fp: string, target: string, request: string, response: unknown) => seedRecording({ op, fingerprint: fp, target, request, response, recordedAt: at });

  add('ask', fpHealthy, 'fn:src/payment/payment.ts#checkout', 'Where does Payment get the amount it charges?', {
    answer: '`checkout` does not compute the amount itself. After `requireUser` confirms the session, it calls `cartTotalCents(token)` in Cart and stores the result in `amountCents`. `cartTotalCents` reads the signed-in user\'s lines through `getCart` and sums `unitPriceCents * quantity`. The unit price was copied from Products when `addToCart` added the line, so later catalog price changes do not alter an existing cart line.',
    citations: [
      { nodeId: 'fn:src/payment/payment.ts#checkout', startLine: 21, endLine: 21, reason: 'amountCents comes from cartTotalCents(token)' },
      { nodeId: 'fn:src/cart/cart.ts#cartTotalCents', reason: 'sums unitPriceCents * quantity over cart lines' },
      { nodeId: 'fn:src/cart/cart.ts#getCart', reason: 'loads the lines for the user returned by requireUser' },
      { nodeId: 'fn:src/cart/cart.ts#addToCart', reason: 'copies product.priceCents into unitPriceCents' },
    ],
    missingEvidence: [],
  });
  add('ask', fpBroken, 'module:src/cart/cart.ts', 'Why is Cart potentially affected?', {
    answer: 'Cart has no compiler error of its own. It is marked potentially affected because `addToCart` and `getCart` call `requireUser` in Authentication, and `requireUser` calls `verifySession`, which no longer exists. The compiler confirms the missing name in Authentication; the impact on Cart is inferred from the call path, so its baseline cart tests were skipped rather than reported as failures.',
    citations: [
      { nodeId: 'fn:src/cart/cart.ts#addToCart', reason: 'calls requireUser(token)' },
      { nodeId: 'fn:src/cart/cart.ts#getCart', reason: 'calls requireUser(token)' },
      { nodeId: 'fn:src/auth/auth.ts#requireUser', reason: 'calls the missing verifySession' },
    ],
    missingEvidence: [],
  });
  add('features', fpHealthy, 'app', 'feature suggestions', {
    features: [
      { name: 'Sign-in', description: 'Credential check and session tokens in Authentication.', moduleIds: [AUTH] },
      { name: 'Shopping', description: 'Browsing products and building a cart.', moduleIds: ['module:src/products/products.ts', 'module:src/cart/cart.ts'] },
      { name: 'Checkout payment', description: 'Charging the cart total and issuing a receipt.', moduleIds: ['module:src/payment/payment.ts', 'module:src/cart/cart.ts', AUTH] },
      { name: 'Account', description: 'Reading and updating the signed-in profile.', moduleIds: ['module:src/profile/profile.ts', AUTH] },
    ],
  });

  add('options', fpHealthy, `${AUTH}|create-module|`, TWOFA_BRIEF, {
    options: [
      {
        summary: TWOFA_SUMMARY,
        rationale: 'Keeps password login intact and adds a separate two-step path, so Cart, Payment and Profile keep authenticating through requireUser unchanged.',
        tradeoff: 'Adds two new modules and a second sign-in flow that the UI must expose; codes are kept in memory.',
        files: [
          { path: 'src/auth/otp.ts', change: 'create' },
          { path: 'src/notify/email.ts', change: 'create' },
          { path: 'src/auth/auth.ts', change: 'modify' },
        ],
        graphChanges: {
          nodes: [
            { id: AUTH, kind: 'module', label: 'Authentication', change: 'modified' },
            { id: 'fn:src/auth/auth.ts#login', kind: 'function', label: 'login', parentId: AUTH, change: 'existing' },
            { id: 'new:src/auth/otp.ts', kind: 'module', label: 'otp', path: 'src/auth/otp.ts', change: 'added' },
            { id: 'new:src/notify/email.ts', kind: 'module', label: 'email', path: 'src/notify/email.ts', change: 'added' },
            { id: 'new:src/auth/otp.ts#verifyOtp', kind: 'function', label: 'verifyOtp', parentId: 'new:src/auth/otp.ts', path: 'src/auth/otp.ts', change: 'added' },
            { id: 'new:src/auth/auth.ts#startTwoFactorLogin', kind: 'function', label: 'startTwoFactorLogin', parentId: AUTH, path: 'src/auth/auth.ts', change: 'added' },
          ],
          edges: [
            { fromId: AUTH, toId: 'new:src/auth/otp.ts', kind: 'imports', change: 'added' },
            { fromId: AUTH, toId: 'new:src/notify/email.ts', kind: 'imports', change: 'added' },
          ],
        },
        suggestedChecks: ['Password login still returns a valid session', 'The emailed code completes sign-in', 'A wrong code is rejected', 'An expired code is rejected'],
      },
    ],
  });
  add('generate', fpHealthy, `${AUTH}|create-module|${TWOFA_SUMMARY}`, TWOFA_SUMMARY, {
    plan: [
      'Create OtpService in src/auth/otp.ts with issueOtp and verifyOtp (5-minute expiry, 3 attempts).',
      'Create EmailService in src/notify/email.ts with an in-memory outbox.',
      'Extract checkCredentials and issueSession inside Authentication so login and the new flow share them.',
      'Add startTwoFactorLogin and completeTwoFactorLogin to Authentication.',
      'Add checks for password login, a correct code, a wrong code and an expired code.',
    ],
    edits: [
      { path: 'src/auth/otp.ts', action: 'create', content: await rec('twofactor/otp.ts') },
      { path: 'src/notify/email.ts', action: 'create', content: await rec('twofactor/email.ts') },
      { path: 'src/auth/auth.ts', action: 'update', content: await rec('twofactor/auth.ts') },
    ],
    tests: [{ name: 'twofactor', content: await rec('twofactor/twofactor.test.ts') }],
    notes: 'requireUser and login keep their signatures, so existing callers are untouched.',
  });

  const productsSrc = files.find((f) => f.path === 'src/products/products.ts')!.content;
  add('options', fpHealthy, 'module:src/products/products.ts|create-module|', DISCOUNT_BRIEF, {
    options: [
      {
        summary: DISCOUNT_SUMMARY,
        rationale: 'Keeps the pricing rule in one module that Products, Cart or Payment can reuse.',
        tradeoff: 'Adds a module; Cart still charges the undiscounted unit price until it adopts discountedPrice.',
        files: [{ path: 'src/products/discount.ts', change: 'create' }, { path: 'src/products/products.ts', change: 'modify' }],
        graphChanges: {
          nodes: [
            { id: 'new:src/products/discount.ts', kind: 'module', label: 'discount', path: 'src/products/discount.ts', change: 'added' },
            { id: 'module:src/products/products.ts', kind: 'module', label: 'Products', change: 'modified' },
          ],
          edges: [{ fromId: 'module:src/products/products.ts', toId: 'new:src/products/discount.ts', kind: 'imports', change: 'added' }],
        },
        suggestedChecks: ['1000 cents becomes 900', '105 cents becomes 95 (discount rounded down)', 'zero stays zero'],
      },
    ],
  });
  add('generate', fpHealthy, `module:src/products/products.ts|create-module|${DISCOUNT_SUMMARY}`, DISCOUNT_SUMMARY, {
    plan: ['Create src/products/discount.ts with discountedCents.', 'Expose discountedPrice from Products.', 'Check the rounding examples.'],
    edits: [
      { path: 'src/products/discount.ts', action: 'create', content: "export const DISCOUNT_PERCENT = 10;\n\nexport function discountedCents(priceCents: number): number {\n  return priceCents - Math.ceil((priceCents * DISCOUNT_PERCENT) / 100);\n}\n" },
      { path: 'src/products/products.ts', action: 'update', content: `import { discountedCents } from './discount';\n\n${productsSrc}\nexport function discountedPrice(id: string): number | undefined {\n  const product = getProduct(id);\n  return product ? discountedCents(product.priceCents) : undefined;\n}\n` },
    ],
    tests: [{ name: 'discount', content: "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { discountedCents } from '../../src/products/discount';\nimport { discountedPrice } from '../../src/products/products';\n\ntest('10% discount is rounded down to whole cents', () => {\n  assert.equal(discountedCents(1000), 900);\n  assert.equal(discountedCents(105), 95);\n  assert.equal(discountedCents(0), 0);\n});\n\ntest('catalog prices expose the discount', () => {\n  assert.equal(discountedPrice('p2'), 135);\n});\n" }],
    notes: 'Recorded example of an incorrect candidate: it rounds the discount up.',
  });

  if (issue) {    add('options', fpBroken, `${AUTH}|repair|${issue.id}`, 'Fix the missing verifySession', {
      options: [
        {
          summary: REPAIR_LOCAL,
          rationale: 'The session map already lives in Authentication, so a local helper is the smallest change and keeps module boundaries as they were.',
          tradeoff: 'Session logic stays mixed with credential logic inside one module.',
          files: [{ path: 'src/auth/auth.ts', change: 'modify' }],
          graphChanges: {
            nodes: [
              { id: AUTH, kind: 'module', label: 'Authentication', change: 'modified' },
              { id: 'new:src/auth/auth.ts#verifySession', kind: 'function', label: 'verifySession', parentId: AUTH, path: 'src/auth/auth.ts', change: 'added' },
              { id: 'fn:src/auth/auth.ts#requireUser', kind: 'function', label: 'requireUser', parentId: AUTH, change: 'existing' },
            ],
            edges: [{ fromId: 'fn:src/auth/auth.ts#requireUser', toId: 'new:src/auth/auth.ts#verifySession', kind: 'calls', change: 'added' }],
          },
          suggestedChecks: ['A fresh session resolves to its user', 'Unknown and expired sessions are rejected'],
        },
        {
          summary: REPAIR_SESSION,
          rationale: 'Sessions become a separately testable dependency that other modules could reuse, and Authentication focuses on credentials.',
          tradeoff: 'Adds a module and a new Authentication → Session dependency; session state moves to another file.',
          files: [
            { path: 'src/auth/session.ts', change: 'create' },
            { path: 'src/auth/auth.ts', change: 'modify' },
          ],
          graphChanges: {
            nodes: [
              { id: 'new:src/auth/session.ts', kind: 'module', label: 'session', path: 'src/auth/session.ts', change: 'added' },
              { id: AUTH, kind: 'module', label: 'Authentication', change: 'modified' },
              { id: 'new:src/auth/session.ts#verifySession', kind: 'function', label: 'verifySession', parentId: 'new:src/auth/session.ts', path: 'src/auth/session.ts', change: 'added' },
              { id: 'module:src/cart/cart.ts', kind: 'module', label: 'Cart', change: 'existing' },
            ],
            edges: [
              { fromId: AUTH, toId: 'new:src/auth/session.ts', kind: 'imports', change: 'added' },
              { fromId: 'fn:src/auth/auth.ts#requireUser', toId: 'new:src/auth/session.ts#verifySession', kind: 'calls', change: 'added' },
            ],
          },
          suggestedChecks: ['The Session module issues and verifies tokens', 'login and requireUser still work'],
        },
      ],
    });
    add('generate', fpBroken, `${AUTH}|repair|${REPAIR_LOCAL}`, REPAIR_LOCAL, {
      plan: ['Re-add verifySession next to the session map in Authentication.', 'Keep requireUser unchanged.', 'Add a check for fresh, unknown and expired sessions.'],
      edits: [{ path: 'src/auth/auth.ts', action: 'update', content: healthyAuth }],
      tests: [{ name: 'session', content: await rec('repair-local/session.test.ts') }],
      notes: 'Restores the expiry rule from the requirements (30 minutes).',
    });
    add('generate', fpBroken, `${AUTH}|repair|${REPAIR_SESSION}`, REPAIR_SESSION, {
      plan: ['Create src/auth/session.ts owning the session map, createSession, verifySession and endSession.', 'Make Authentication import the Session module for login, requireUser and logout.', 'Add checks for the Session module and the unchanged login flow.'],
      edits: [
        { path: 'src/auth/session.ts', action: 'create', content: await rec('repair-session/session.ts') },
        { path: 'src/auth/auth.ts', action: 'update', content: await rec('repair-session/auth.ts') },
      ],
      tests: [{ name: 'session-module', content: await rec('repair-session/session-module.test.ts') }],
      notes: 'Cart, Payment and Profile still call requireUser, so they need no edits.',
    });
  }
}
