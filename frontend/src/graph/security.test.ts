import { describe, expect, it } from 'vitest';
import type { CrossLink, GraphEdge, GraphNode, SecurityRule, Snapshot } from '@/api/types';
import { buildIndex } from './model';
import { maskedSecrets, rolesOf, rollupText, securityIndex } from './security';

const sp = (path: string, line: number) => ({ path, startLine: line, endLine: line });
const rule = (r: string, confidence: 'exact' | 'inferred' = 'exact'): SecurityRule => ({ rule: r, source: 'test', span: sp('Sec.java', 1), confidence });
const fn = (id: string, parent: string, detail: GraphNode['detail'] = {}): GraphNode => ({ id, kind: 'function', label: id.split('#')[1], parentId: parent, span: sp(id.slice(3).split('#')[0], 1), detail });
const mod = (id: string, parent: string, detail: GraphNode['detail'] = {}): GraphNode => ({ id, kind: 'module', label: id.slice(7), parentId: parent, span: sp(id.slice(7), 1), detail });

const nodes: GraphNode[] = [
  { id: 'app', kind: 'application', label: 'App', parentId: null, span: null },
  { id: 'feat:api', kind: 'feature', label: 'API', parentId: 'app', span: null },
  { id: 'feat:ext', kind: 'feature', label: 'External', parentId: 'app', span: null, detail: { role: 'external' } },
  mod('module:Users.java', 'feat:api', { language: 'java' }),
  fn('fn:Users.java#list', 'module:Users.java', { route: 'GET /users', security: [rule('authenticated', 'inferred')] }),
  fn('fn:Users.java#signup', 'module:Users.java', { route: 'POST /users', security: [rule('permitAll', 'inferred')] }),
  fn('fn:Users.java#remove', 'module:Users.java', { route: 'DELETE /users/{id}' }),
  fn('fn:Users.java#admin', 'module:Users.java', { route: 'GET /admin', security: [rule("hasAnyRole('ADMIN', 'ROLE_OPS')")] }),
  fn('fn:Users.java#posts', 'module:Users.java', { route: 'GET /posts', security: [rule('permissions: IsAuthenticatedOrReadOnly')] }),
  fn('fn:Users.java#newPost', 'module:Users.java', { route: 'POST /posts', security: [rule('permissions: IsAuthenticatedOrReadOnly')] }),
  fn('fn:Users.java#me', 'module:Users.java', { route: 'GET /me', security: [rule('authentication: JSONWebTokenAuthentication')] }),
  mod('module:Svc.java', 'feat:api', { language: 'java' }),
  fn('fn:Svc.java#delete', 'module:Svc.java'),
  fn('fn:Svc.java#save', 'module:Svc.java'),
  fn('fn:Svc.java#onEvent', 'module:Svc.java', { role: 'message-listener' }),
  mod('module:COACTUPC.cbl', 'feat:api', { language: 'cobol', role: 'cics-program' }),
  mod('module:Jwt.java', 'feat:api', { language: 'java' }),
  fn('fn:Jwt.java#sign', 'module:Jwt.java'),
  { id: 'res:users', kind: 'resource', label: 'users', parentId: 'feat:ext', span: null, detail: { resourceType: 'table' } },
  { id: 'res:jwt', kind: 'resource', label: 'JWT', parentId: 'feat:ext', span: null, detail: { resourceType: 'auth-provider' } },
  mod('module:client.ts', 'feat:api', { language: 'typescript' }),
  fn('fn:client.ts#del', 'module:client.ts'),
];
const edges: GraphEdge[] = [
  { fromId: 'fn:Users.java#remove', toId: 'fn:Svc.java#delete', kind: 'calls', span: sp('Users.java', 9) },
  { fromId: 'fn:Svc.java#delete', toId: 'res:users', kind: 'writes', span: sp('Svc.java', 4), via: 'repo.deleteById(id)', confidence: 'inferred' },
  { fromId: 'fn:Users.java#signup', toId: 'fn:Svc.java#save', kind: 'calls', span: sp('Users.java', 5) },
  { fromId: 'fn:Svc.java#save', toId: 'res:users', kind: 'writes', span: sp('Svc.java', 8), via: 'repo.save(u)' },
  { fromId: 'fn:Jwt.java#sign', toId: 'res:jwt', kind: 'requests', span: sp('Jwt.java', 3) },
];
const links: CrossLink[] = [
  { id: 'l1', kind: 'http', fromId: 'fn:client.ts#del', fromLanguage: 'typescript', toId: 'fn:Users.java#remove', toLanguage: 'java', viaId: null, confidence: 'inferred', rule: 'url-match', evidence: 'DELETE /users/{id}', spans: [sp('client.ts', 2)] },
  { id: 'l2', kind: 'http', fromId: 'fn:client.ts#del', fromLanguage: 'typescript', toId: 'fn:Users.java#list', toLanguage: 'java', viaId: null, confidence: 'inferred', rule: 'url-match', evidence: 'GET /users', spans: [sp('client.ts', 3)] },
];
const files = [
  { path: 'src/main/resources/application.yml', content: 'spring:\n  datasource:\n    url: jdbc:postgresql://db/app\n    password: ********\njwt:\n  secret: ********\n' },
  { path: 'app/cbl/COACTUPC.cbl', content: '      ******************************************************************\n      * header\n' },
  { path: 'docker-compose.yml', content: 'services:\n  db:\n    environment:\n      - POSTGRES_PASSWORD=********\n' },
  { path: '.env', content: 'DATABASE_URL=postgres://app:********@db/app\nAPI_KEY=********\n' },
  { path: 'tests/test_login.py', content: 'data = {"password": "********"}\n' },
];
const idx = buildIndex({ nodes, edges, links, files, flowEdges: [], dataFlows: [], diagnostics: [], checks: [], health: {} } as unknown as Snapshot);
const sec = securityIndex(idx);
const e = (id: string) => sec.byId.get(id)!;

describe('access states', () => {
  it('reads protected, open by rule and no rule found from the attached rules', () => {
    expect(e('fn:Users.java#list')).toMatchObject({ state: 'protected', method: 'GET', path: '/users', confidence: 'inferred' });
    expect(e('fn:Users.java#signup')).toMatchObject({ state: 'open' });
    expect(e('fn:Users.java#remove')).toMatchObject({ state: 'none', confidence: null });
  });

  it('opens read-only methods under IsAuthenticatedOrReadOnly and protects the rest', () => {
    expect(e('fn:Users.java#posts').state).toBe('open');
    expect(e('fn:Users.java#newPost').state).toBe('protected');
  });

  it('does not count an authentication class alone as a permission rule', () => {
    const me = e('fn:Users.java#me');
    expect(me.state).toBe('none');
    expect(me.notes[0]).toMatch(/identity is checked, but no permission rule/);
  });

  it('marks message listeners as not over HTTP and CICS programs as secured outside the code', () => {
    expect(e('fn:Svc.java#onEvent')).toMatchObject({ kind: 'listener', state: 'internal' });
    expect(e('module:COACTUPC.cbl')).toMatchObject({ kind: 'cics', state: 'outside' });
  });
});

describe('roles', () => {
  it('names roles from Spring, NestJS, DRF and FastAPI rules', () => {
    expect(e('fn:Users.java#admin').roles).toEqual(['ADMIN', 'OPS']);
    expect(rolesOf("roles ADMIN, EDITOR")).toEqual(['ADMIN', 'EDITOR']);
    expect(rolesOf("Roles('admin')")).toEqual(['admin']);
    expect(rolesOf('permissions: IsAuthenticated, IsAdminUser')).toEqual(['admin']);
    expect(rolesOf('requires get_current_active_superuser (OAuth2PasswordBearer)')).toEqual(['superuser']);
    expect(rolesOf('authenticated')).toEqual([]);
    expect(sec.roles).toEqual(['ADMIN', 'OPS']);
  });
});

describe('review flags', () => {
  it('flags a route with no rule that deletes from a sensitive table, with the path that reaches it', () => {
    expect(e('fn:Users.java#remove').review).toMatchObject({ kind: 'delete', resource: 'users', path: ['remove', 'delete'] });
    expect(e('fn:Users.java#remove').review!.reason).toMatch(/^No access rule was found, and it deletes from users through remove → delete/);
  });

  it('flags an open route that writes, and never a protected one', () => {
    expect(e('fn:Users.java#signup').review).toMatchObject({ kind: 'write', resource: 'users' });
    expect(e('fn:Users.java#list').review).toBeNull();
    expect(e('fn:Users.java#me').review).toBeNull();
  });

  it('marks a cross-language call into a route without protection', () => {
    expect([...sec.openLinks]).toEqual(['l1']);
    expect(e('fn:Users.java#remove').callers.map((l) => l.id)).toEqual(['l1']);
  });
});

describe('rollups, identity and masked keys', () => {
  it('counts each module, feature and the application', () => {
    const r = sec.rollup.get('module:Users.java')!;
    expect(r).toMatchObject({ http: 7, protected: 3, open: 2, none: 2, review: 2 });
    expect(rollupText(r)).toBe('3 of 7 routes protected');
    expect(sec.rollup.get('app')!.total).toBe(9);
  });

  it('marks components that sign or verify tokens', () => {
    expect(sec.identity.get('fn:Jwt.java#sign')).toEqual(['JWT']);
    expect(sec.identity.get('module:Jwt.java')).toEqual(['JWT']);
  });

  it('lists masked keys by file with their full YAML path, and ignores COBOL comment banners', () => {
    const keys = maskedSecrets(files).map((s) => `${s.path}:${s.line} ${s.key} ${s.kind}${s.test ? ' test' : ''}`);
    expect(keys).toEqual([
      '.env:1 password in a connection URL url',
      '.env:2 API_KEY config',
      'docker-compose.yml:4 services.db.environment.POSTGRES_PASSWORD config',
      'src/main/resources/application.yml:4 spring.datasource.password config',
      'src/main/resources/application.yml:6 jwt.secret config',
      'tests/test_login.py:1 password code test',
    ]);
  });
});
