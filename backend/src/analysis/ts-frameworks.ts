// TypeScript and JavaScript framework catalog, run with the compiler's checker. Express, Koa and Hono routers with
// the prefixes they are mounted under, NestJS controllers, Next.js route files; fetch, axios, superagent, ky and
// Angular HttpClient calls (also through the project's own wrapper functions); Prisma, TypeORM, Mongoose, Sequelize,
// Drizzle, Knex, Firestore, Supabase and SQL strings; kafkajs, amqplib and BullMQ; JWT, Passport and NestJS guards;
// and programs started with child_process. Literal names are `exact`; conventions and partial URLs are `inferred`.
import path from 'node:path';
import ts from 'typescript';
import type { GraphNode, SecurityRule, Span } from '../types.js';
import { Catalog, joinUrl } from './frameworks/catalog.js';
import type { ProjectConfig } from './frameworks/config.js';
import { analyzeSql, looksLikeSql } from './frameworks/sql.js';

export interface TsFrameworkInput {
  program: ts.Program;
  checker: ts.TypeChecker;
  root: string;
  displayed: Set<string>;
  nodes: GraphNode[];
  fnOwner: Map<ts.Node, string>;
  config?: ProjectConfig;
  spanOf: (sf: ts.SourceFile, node: ts.Node, rel: string) => Span;
}

type Str = { value: string; exact: boolean };
const PARAM = (i: number) => `\u0000P${i}\u0000`;
const VERBS = new Set(['get', 'post', 'put', 'patch', 'delete', 'del', 'head', 'options', 'all']);
const ROUTER_FACTORY = /^(express\.Router|Router|express|new Hono|Hono|new Router|Router|fastify|Fastify|new Koa|new KoaRouter|KoaRouter|new Elysia|Elysia)$/;
const AUTH_MIDDLEWARE = /(auth|jwt|login|guard|protect|require|verify|passport|session|token|permission|role|admin|ensure|isAuthenticated|authorize)/i;
const NEST_VERBS: Record<string, string> = { Get: 'GET', Post: 'POST', Put: 'PUT', Patch: 'PATCH', Delete: 'DELETE', Head: 'HEAD', Options: 'OPTIONS', All: 'ANY' };
const PRISMA_READ = /^(findUnique|findUniqueOrThrow|findFirst|findFirstOrThrow|findMany|count|aggregate|groupBy)$/;
const PRISMA_WRITE = /^(create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany)$/;
const REPO_READ = /^(find|findOne|findOneBy|findBy|findAndCount|findOneOrFail|findByIds|count|countBy|exist|exists|query|createQueryBuilder|sum|average|minimum|maximum|findAll|findByPk|findOrCreate|findById|aggregate|countDocuments|estimatedDocumentCount|distinct|where|select|lean|exec|populate|get|list)$/;
const REPO_WRITE = /^(save|insert|update|upsert|delete|remove|softDelete|softRemove|restore|increment|decrement|clear|create|bulkCreate|destroy|truncate|insertMany|updateOne|updateMany|deleteOne|deleteMany|replaceOne|findOneAndUpdate|findOneAndDelete|findByIdAndUpdate|findByIdAndDelete|findOneAndReplace|bulkWrite|set|add|del)$/;

const snake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const clip = (t: string, n = 50) => {
  const s = t.replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};
/** Mongoose's default collection name for a model. */
function pluralize(name: string): string {
  const s = name.toLowerCase();
  if (/(s|x|z|ch|sh)$/.test(s)) return `${s}es`;
  if (/[^aeiou]y$/.test(s)) return `${s.slice(0, -1)}ies`;
  return `${s}s`;
}

export function analyzeTsFrameworks(input: TsFrameworkInput): { catalog: Catalog; notes: string[] } {
  const { program, checker, root, displayed, fnOwner } = input;
  const catalog = new Catalog('typescript');
  const notes: string[] = [];
  const byId = new Map(input.nodes.map((n) => [n.id, n]));
  const counts = { routes: 0, http: 0, httpUnknown: 0, data: 0, messaging: 0, rules: 0, process: 0 };
  const files: { sf: ts.SourceFile; rel: string }[] = [];
  for (const rel of [...displayed].sort()) {
    const sf = program.getSourceFile(`${root}/${rel}`);
    if (sf) files.push({ sf, rel });
  }
  const relOf = (n: ts.Node) => n.getSourceFile().fileName.slice(root.length + 1);
  const span = (n: ts.Node) => input.spanOf(n.getSourceFile(), n, relOf(n));
  const ownerOf = (n: ts.Node): string => {
    for (let p: ts.Node | undefined = n; p; p = p.parent) {
      const id = fnOwner.get(p);
      if (id) return id;
    }
    return `module:${relOf(n)}`;
  };
  const langOf = (rel: string) => (/\.(js|jsx|mjs|cjs)$/i.test(rel) ? 'javascript' : 'typescript');
  const addSecurity = (id: string, rule: SecurityRule) => {
    const n = byId.get(id);
    if (!n) return;
    const list = n.detail?.security ?? [];
    if (list.some((r) => r.rule === rule.rule && r.source === rule.source)) return;
    n.detail = { ...n.detail, security: [...list, rule] };
    counts.rules++;
  };

  const symbolOf = (n: ts.Node): ts.Symbol | undefined => {
    let s = checker.getSymbolAtLocation(n);
    if (s && s.flags & ts.SymbolFlags.Alias) {
      try {
        s = checker.getAliasedSymbol(s);
      } catch {
        return s;
      }
    }
    return s;
  };
  /** The value a name was declared with: `const x = …`, `export default …`, a property `x: …`. */
  const initializerOf = (n: ts.Node, depth = 0): ts.Expression | undefined => {
    if (depth > 8) return undefined;
    const s = ts.isIdentifier(n) || ts.isPropertyAccessExpression(n) ? symbolOf(ts.isPropertyAccessExpression(n) ? n.name : n) : undefined;
    for (const d of s?.declarations ?? []) {
      if (ts.isVariableDeclaration(d) && d.initializer) return d.initializer;
      if (ts.isExportAssignment(d)) return d.expression;
      if (ts.isPropertyAssignment(d)) return d.initializer;
      if (ts.isPropertyDeclaration(d) && d.initializer) return d.initializer;
      if (ts.isShorthandPropertyAssignment(d)) {
        const value = checker.getShorthandAssignmentValueSymbol(d);
        const vd = value?.declarations?.find((x) => ts.isVariableDeclaration(x));
        if (vd && ts.isVariableDeclaration(vd) && vd.initializer) return vd.initializer;
      }
    }
    return undefined;
  };
  const isParamOf = (id: ts.Identifier, fn: ts.SignatureDeclaration | undefined): number => {
    if (!fn) return -1;
    const s = checker.getSymbolAtLocation(id);
    return fn.parameters.findIndex((p) => ts.isIdentifier(p.name) && s?.declarations?.includes(p));
  };

  /** A string the code builds from literals and constants; parameters of `wrapper` become markers, other unknowns `{}`. */
  const str = (e: ts.Expression | undefined, wrapper?: ts.SignatureDeclaration, depth = 0): Str | null => {
    if (!e || depth > 12) return null;
    if (ts.isStringLiteralLike(e)) return { value: e.text, exact: true };
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e)) return str(e.expression, wrapper, depth + 1);
    if (ts.isTemplateExpression(e)) {
      let v = e.head.text;
      let exact = true;
      for (const sp of e.templateSpans) {
        const part = str(sp.expression, wrapper, depth + 1);
        v += (part?.value ?? '{}') + sp.literal.text;
        exact &&= !!part?.exact;
      }
      return { value: v, exact };
    }
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const l = str(e.left, wrapper, depth + 1);
      const r = str(e.right, wrapper, depth + 1);
      return { value: `${l?.value ?? '{}'}${r?.value ?? '{}'}`, exact: !!l?.exact && !!r?.exact };
    }
    if (ts.isIdentifier(e)) {
      const i = isParamOf(e, wrapper);
      if (i >= 0) return { value: PARAM(i), exact: true };
      const init = initializerOf(e);
      const decl = symbolOf(e)?.declarations?.[0];
      const constant = decl && ts.isVariableDeclaration(decl) && decl.parent && (decl.parent.flags & ts.NodeFlags.Const) !== 0;
      return init && constant ? str(init, undefined, depth + 1) : null;
    }
    if (ts.isPropertyAccessExpression(e)) {
      if (/^(process\.env|import\.meta\.env)\./.test(e.getText())) return null;
      const init = initializerOf(e);
      return init ? str(init, undefined, depth + 1) : null;
    }
    if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === 'join' && /path$/.test(e.expression.expression.getText())) {
      const parts = e.arguments.map((a) => str(a, wrapper, depth + 1) ?? { value: '{}', exact: false });
      return { value: parts.map((p) => p.value).join('/'), exact: parts.every((p) => p.exact) };
    }
    return null;
  };

  const entityTable = new Map<ts.Node, string>();
  const mongooseModels = new Map<ts.Node, string>();
  const tableVars = new Map<ts.Node, string>();

  // ----- routers -----

  interface Router {
    key: ts.Node;
    kind: string;
    prefix: string;
    mounts: { parent: ts.Node; prefix: string }[];
  }
  const routers = new Map<ts.Node, Router>();
  const factoryKind = (e: ts.Expression): string | null => {
    const callee = ts.isCallExpression(e) ? e.expression.getText() : ts.isNewExpression(e) ? `new ${e.expression.getText()}` : null;
    if (!callee) return null;
    if (/^(express\.Router|Router|express)$/.test(callee)) return 'Express';
    if (/^(new Hono|Hono)$/.test(callee)) return 'Hono';
    if (/^(new Router|new KoaRouter|KoaRouter)$/.test(callee)) return 'Koa';
    if (/^(fastify|Fastify)$/.test(callee)) return 'Fastify';
    if (/^(new Elysia|Elysia)$/.test(callee)) return 'Elysia';
    return ROUTER_FACTORY.test(callee) ? 'HTTP router' : null;
  };
  const routerOf = (e: ts.Expression | undefined, depth = 0): Router | null => {
    if (!e || depth > 8) return null;
    if (ts.isParenthesizedExpression(e) || ts.isAwaitExpression(e)) return routerOf(e.expression, depth + 1);
    const kind = factoryKind(e);
    if (kind) {
      let r = routers.get(e);
      if (!r) {
        const opts = (ts.isNewExpression(e) || ts.isCallExpression(e)) && e.arguments?.[0] && ts.isObjectLiteralExpression(e.arguments[0]) ? e.arguments[0] : undefined;
        const prefixProp = opts?.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText() === 'prefix');
        r = { key: e, kind, prefix: str(prefixProp?.initializer)?.value ?? '', mounts: [] };
        routers.set(e, r);
      }
      return r;
    }
    if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && /^(use|route|get|post|put|patch|delete|all|basePath)$/.test(e.expression.name.text)) return routerOf(e.expression.expression, depth + 1);
    if (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e)) return routerOf(initializerOf(e), depth + 1);
    return null;
  };

  const handlerIds = (args: readonly ts.Expression[]): { id: string; arg: ts.Expression }[] => {
    const out: { id: string; arg: ts.Expression }[] = [];
    for (const a of args) {
      const own = fnOwner.get(a);
      if (own) {
        out.push({ id: own, arg: a });
        continue;
      }
      if (ts.isIdentifier(a) || ts.isPropertyAccessExpression(a)) {
        const s = symbolOf(ts.isPropertyAccessExpression(a) ? a.name : a);
        for (const d of s?.declarations ?? []) {
          const target = ts.isVariableDeclaration(d) || ts.isPropertyAssignment(d) ? d.initializer : d;
          const id = target ? fnOwner.get(target) : undefined;
          if (id) {
            out.push({ id, arg: a });
            break;
          }
        }
      }
    }
    return out;
  };

  const registrations: { router: Router; method: string; path: string; handlers: { id: string; arg: ts.Expression }[]; middleware: ts.Expression[]; at: ts.Node }[] = [];
  const visitRouters = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const m = n.expression.name.text;
      const router = VERBS.has(m) || m === 'use' || m === 'route' ? routerOf(n.expression.expression) : null;
      if (router) {
        const args = [...n.arguments];
        const p = args[0] ? str(args[0]) : null;
        if ((m === 'use' || m === 'route') && args.length) {
          const children = (p ? args.slice(1) : args).map((a) => routerOf(a)).filter((r): r is Router => !!r && r !== router);
          for (const c of children) c.mounts.push({ parent: router.key, prefix: p?.value ?? '' });
          if (children.length) {
            ts.forEachChild(n, visitRouters);
            return;
          }
        }
        if (VERBS.has(m) && p && /^[/*]|^$/.test(p.value)) {
          const rest = args.slice(1);
          const handlers = handlerIds(rest);
          const last = handlers[handlers.length - 1];
          const middleware = last ? rest.slice(0, rest.indexOf(last.arg)) : [];
          if (last) registrations.push({ router, method: m === 'del' ? 'DELETE' : m === 'all' ? 'ANY' : m.toUpperCase(), path: p.value, handlers: [last], middleware, at: n });
        }
      }
    }
    ts.forEachChild(n, visitRouters);
  };
  for (const f of files) visitRouters(f.sf);
  const prefixes = (r: Router, seen = new Set<ts.Node>()): string[] => {
    if (seen.has(r.key) || !r.mounts.length) return [r.prefix];
    seen.add(r.key);
    return r.mounts.flatMap((m) => {
      const parent = routers.get(m.parent);
      return (parent ? prefixes(parent, new Set(seen)) : ['']).map((p) => joinUrl(p, m.prefix, r.prefix));
    });
  };
  for (const reg of registrations) {
    const full = prefixes(reg.router).map((p) => joinUrl(p, reg.path));
    for (const h of reg.handlers) {
      const n = byId.get(h.id);
      if (!n) continue;
      n.detail = { ...n.detail, route: `${reg.method} ${full[0]}${full.length > 1 ? ` (+${full.length - 1})` : ''}`, role: 'route', framework: reg.router.kind };
      counts.routes++;
      catalog.use(reg.router.kind, 'web', span(reg.at));
      for (const mw of reg.middleware) {
        const text = mw.getText();
        if (AUTH_MIDDLEWARE.test(text)) addSecurity(h.id, { rule: /passport\.authenticate\(/.test(text) ? `passport ${clip(text.replace(/^passport\.authenticate/, ''), 40)}` : `middleware ${clip(text, 40)}`, source: `${reg.method.toLowerCase()}('${reg.path}', ${clip(text, 40)}, …)`, span: span(mw), confidence: 'inferred' });
      }
    }
  }

  // ----- NestJS and Next.js -----

  const decorators = (n: ts.Node): ts.Decorator[] => (ts.canHaveDecorators(n) ? [...(ts.getDecorators(n) ?? [])] : []);
  const decoName = (d: ts.Decorator) => (ts.isCallExpression(d.expression) ? d.expression.expression.getText() : d.expression.getText()).split('.').pop()!;
  const decoArg = (d: ts.Decorator, i = 0) => (ts.isCallExpression(d.expression) ? d.expression.arguments[i] : undefined);
  let nestPrefix = '';
  const nestMiddleware: { path: string; method: string | null; mw: string; at: ts.Node }[] = [];
  const findNest = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      if (n.expression.name.text === 'setGlobalPrefix' && n.arguments[0]) nestPrefix = str(n.arguments[0])?.value ?? nestPrefix;
      if (n.expression.name.text === 'forRoutes') {
        let chain: ts.Expression = n.expression.expression;
        let mw = '';
        while (ts.isCallExpression(chain) && ts.isPropertyAccessExpression(chain.expression)) {
          if (chain.expression.name.text === 'apply') mw = chain.arguments.map((a) => a.getText()).join(', ');
          chain = chain.expression.expression;
        }
        for (const a of n.arguments) {
          if (ts.isObjectLiteralExpression(a)) {
            const p = a.properties.find((x): x is ts.PropertyAssignment => ts.isPropertyAssignment(x) && x.name.getText() === 'path');
            const m = a.properties.find((x): x is ts.PropertyAssignment => ts.isPropertyAssignment(x) && x.name.getText() === 'method');
            const pv = str(p?.initializer)?.value;
            if (pv !== undefined) nestMiddleware.push({ path: pv, method: /RequestMethod\.(\w+)/.exec(m?.initializer.getText() ?? '')?.[1] ?? null, mw, at: a });
          } else {
            const pv = str(a)?.value;
            if (pv !== undefined) nestMiddleware.push({ path: pv, method: null, mw, at: a });
          }
        }
      }
    }
    ts.forEachChild(n, findNest);
  };
  for (const f of files) findNest(f.sf);
  for (const f of files) {
    const visit = (n: ts.Node) => {
      if (ts.isClassDeclaration(n) && n.name) {
        const ctrl = decorators(n).find((d) => decoName(d) === 'Controller');
        const classGuards = decorators(n).filter((d) => decoName(d) === 'UseGuards');
        if (ctrl) {
          const arg = decoArg(ctrl);
          const base = arg && ts.isObjectLiteralExpression(arg) ? (str(arg.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText() === 'path')?.initializer)?.value ?? '') : (str(arg)?.value ?? '');
          for (const m of n.members) {
            if (!ts.isMethodDeclaration(m) || !m.name) continue;
            const verb = decorators(m).find((d) => NEST_VERBS[decoName(d)]);
            if (!verb) continue;
            const id = `fn:${f.rel}#${n.name.text}.${m.name.getText()}`;
            const node = byId.get(id);
            if (!node) continue;
            const route = `${NEST_VERBS[decoName(verb)]} ${joinUrl(nestPrefix, base, str(decoArg(verb))?.value ?? '')}`;
            node.detail = { ...node.detail, route, role: 'route', framework: 'NestJS' };
            counts.routes++;
            catalog.use('NestJS', 'web', span(verb));
            for (const g of [...classGuards, ...decorators(m).filter((d) => decoName(d) === 'UseGuards')]) addSecurity(id, { rule: `guard ${clip(ts.isCallExpression(g.expression) ? g.expression.arguments.map((a) => a.getText()).join(', ') : '', 40)}`, source: `@${clip(g.expression.getText(), 50)}`, span: span(g), confidence: 'exact' });
            for (const d of decorators(m).filter((x) => /^(Roles|Public|Permissions|SetMetadata)$/.test(decoName(x)))) addSecurity(id, { rule: `${decoName(d)}${ts.isCallExpression(d.expression) ? `(${clip(d.expression.arguments.map((a) => a.getText()).join(', '), 30)})` : ''}`, source: `@${clip(d.expression.getText(), 50)}`, span: span(d), confidence: 'exact' });
            const routePath = route.split(' ')[1].replace(/^\//, '').replace(new RegExp(`^${nestPrefix.replace(/^\//, '')}/?`), '');
            for (const mw of nestMiddleware) {
              const pat = new RegExp(`^${mw.path.replace(/^\//, '').replace(/:[^/]+/g, '[^/]+').replace(/\*/g, '.*')}$`);
              if (pat.test(routePath.replace(/:[^/]+/g, 'x')) || mw.path.replace(/^\//, '') === routePath) {
                if (!mw.method || mw.method === 'ALL' || mw.method === NEST_VERBS[decoName(verb)]) addSecurity(id, { rule: `middleware ${clip(mw.mw, 40)}`, source: `consumer.apply(${clip(mw.mw, 30)}).forRoutes(${clip(mw.at.getText(), 40)})`, span: span(mw.at), confidence: 'inferred' });
              }
            }
          }
        }
        for (const d of decorators(n)) {
          if (decoName(d) !== 'Entity') continue;
          const a = decoArg(d);
          const name = a && ts.isObjectLiteralExpression(a) ? str(a.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText() === 'name')?.initializer) : str(a);
          const table = catalog.table(name?.value ?? snake(n.name.text));
          entityTable.set(n, table);
          counts.data++;
          catalog.edge(`module:${f.rel}`, table, 'maps', span(d), name ? 'exact' : 'inferred', name ? 'typeorm-entity' : 'typeorm-default-table-name', name ? `@Entity('${name.value}')` : `@Entity() ${n.name.text} (default table name)`);
          catalog.use('TypeORM', 'data', span(d));
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(f.sf);
    // Next.js file routes: pages/api/** (default export) and app/**/route.ts (exported verbs).
    const pages = /(^|\/)pages\/api\/(.+)\.(t|j)sx?$/.exec(f.rel);
    const app = /(^|\/)app\/(.*)route\.(t|j)s$/.exec(f.rel);
    const toPath = (s: string) => `/${s}`.replace(/\/index$/, '').replace(/\[\.\.\.(\w+)\]/g, '{$1*}').replace(/\[(\w+)\]/g, '{$1}').replace(/\/\([^)]+\)/g, '') || '/';
    if (pages) {
      const n = byId.get(`fn:${f.rel}#default`) ?? input.nodes.find((x) => x.parentId === `module:${f.rel}` && x.detail?.exported);
      if (n) {
        n.detail = { ...n.detail, route: `ANY ${toPath(`api/${pages[2]}`)}`, role: 'route', framework: 'Next.js' };
        counts.routes++;
        catalog.use('Next.js', 'web', n.span);
      }
    } else if (app) {
      for (const verb of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
        const n = byId.get(`fn:${f.rel}#${verb}`);
        if (!n) continue;
        n.detail = { ...n.detail, route: `${verb} ${toPath(app[2].replace(/\/$/, ''))}`, role: 'route', framework: 'Next.js' };
        counts.routes++;
        catalog.use('Next.js', 'web', n.span);
      }
    }
  }

  // ----- HTTP clients, including the project's wrappers around them -----

  const wrappers = new Map<ts.Node, { method: string | null; url: string; exact: boolean; methodParam: number }>();
  const fnOf = (n: ts.Node): ts.SignatureDeclaration | undefined => {
    for (let p: ts.Node | undefined = n.parent; p; p = p.parent) if (ts.isArrowFunction(p) || ts.isFunctionExpression(p) || ts.isFunctionDeclaration(p) || ts.isMethodDeclaration(p)) return p;
    return undefined;
  };
  const objProp = (o: ts.Expression | undefined, name: string) => (o && ts.isObjectLiteralExpression(o) ? o.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText() === name)?.initializer : undefined);
  const axiosBase = (recv: ts.Expression): Str | null => {
    const init = initializerOf(recv);
    if (init && ts.isCallExpression(init) && /\.create$/.test(init.expression.getText())) return str(objProp(init.arguments[0], 'baseURL') ?? objProp(init.arguments[0], 'prefixUrl'));
    return null;
  };
  /** An HTTP request in this call: the method, the URL expression and how it was recognized. */
  const httpCall = (c: ts.CallExpression): { method: string | null; methodExpr?: ts.Expression; url: ts.Expression | undefined; base: Str | null; via: string; lib: string } | null => {
    const e = c.expression;
    const text = e.getText();
    if (ts.isIdentifier(e) && /^(fetch|\$fetch|ofetch|got|ky|axios|request|superagent)$/.test(e.text)) {
      const opts = c.arguments[1] ?? (e.text === 'axios' ? c.arguments[0] : undefined);
      const m = objProp(opts, 'method');
      const url = e.text === 'axios' && c.arguments[0] && ts.isObjectLiteralExpression(c.arguments[0]) ? objProp(c.arguments[0], 'url') : c.arguments[0];
      return { method: m ? (str(m)?.value.toUpperCase() ?? null) : e.text === 'fetch' || e.text === '$fetch' ? 'GET' : null, methodExpr: m, url, base: null, via: `${e.text}(…)`, lib: e.text.replace(/^\$/, '') };
    }
    if (!ts.isPropertyAccessExpression(e)) return null;
    const verb = e.name.text;
    const recv = e.expression;
    const recvText = recv.getText();
    if (VERBS.has(verb) || verb === 'request') {
      const config = c.arguments[0] && ts.isObjectLiteralExpression(c.arguments[0]) ? c.arguments[0] : undefined;
      const urlFromConfig = objProp(config, 'url');
      const known = /^(axios|superagent|ky|got|request|http|this\.http|this\.httpClient|httpClient|api|client|\$http|ofetch|\$axios|this\.\$axios|instance|apiClient|axiosInstance)$/i.test(recvText) || !!axiosBase(recv);
      if (!known && !urlFromConfig) return null;
      if (urlFromConfig && !/^(\/|https?:)/.test(str(urlFromConfig)?.value ?? '')) return null;
      const method = verb === 'request' ? (str(objProp(config, 'method'))?.value.toUpperCase() ?? null) : verb === 'del' ? 'DELETE' : verb.toUpperCase();
      const who = /^[\w.$]+$/.test(recvText) && recvText.length <= 24 ? recvText : 'client';
      const shown = str(urlFromConfig ?? c.arguments[0])?.value;
      return { method, methodExpr: verb === 'request' ? objProp(config, 'method') : undefined, url: urlFromConfig ?? c.arguments[0], base: axiosBase(recv), via: `${who}.${verb}(${urlFromConfig ? '{ url: ' : ''}'${clip(shown ?? '…', 60)}'${urlFromConfig ? ' }' : ''})`, lib: /^(superagent|ky|got|ofetch)$/.test(recvText) ? recvText : /http(Client)?$/i.test(recvText) ? 'Angular HttpClient' : 'axios-style client' };
    }
    void text;
    return null;
  };
  const urlValue = (s: Str | null, base: Str | null): Str | null => {
    if (!s) return null;
    if (base && !/^[a-z]+:\/\//i.test(s.value)) return { value: joinUrl(base.value, s.value), exact: s.exact && base.exact };
    return s;
  };
  const toFactUrl = (v: string) => {
    const s = v.replace(/\$\{[^}]*\}/g, '{}').replace(/[?#].*$/, '').replace(/\/:([A-Za-z_]\w*)/g, '/{$1}');
    return /^([a-z][a-z0-9+.-]*:\/\/|\/|\{)/i.test(s) ? s : `{}/${s}`;
  };
  const allCalls: ts.CallExpression[] = [];
  for (const f of files) {
    const collect = (n: ts.Node) => {
      if (ts.isCallExpression(n)) allCalls.push(n);
      ts.forEachChild(n, collect);
    };
    collect(f.sf);
  }
  for (const c of allCalls) {
    const h = httpCall(c);
    if (!h) continue;
    const w = fnOf(c);
    const u = str(h.url, w);
    if (!u || !u.value.includes('\u0000P')) continue;
    const mp = h.methodExpr && ts.isIdentifier(h.methodExpr) ? isParamOf(h.methodExpr, w) : -1;
    if (w) wrappers.set(w, { method: h.method, url: urlValue(u, h.base)!.value, exact: u.exact, methodParam: mp });
  }
  const wrapperOf = (callee: ts.Expression): { method: string | null; url: string; exact: boolean; methodParam: number } | null => {
    const s = symbolOf(ts.isPropertyAccessExpression(callee) ? callee.name : callee);
    for (const d of s?.declarations ?? []) {
      const target = ts.isVariableDeclaration(d) || ts.isPropertyAssignment(d) ? d.initializer : d;
      const w = target ? wrappers.get(target) : undefined;
      if (w) return w;
    }
    return null;
  };
  for (const c of allCalls) {
    const h = httpCall(c);
    const owner = ownerOf(c);
    if (h) {
      const u = urlValue(str(h.url, undefined), h.base);
      if (u?.value.includes('\u0000P')) continue;
      if (!u) {
        if (!wrappers.has(fnOf(c) as ts.Node)) counts.httpUnknown++;
        continue;
      }
      counts.http++;
      catalog.link({ kind: 'http', fromId: owner, method: h.method, url: toFactUrl(u.value), span: span(c), via: h.via, confidence: u.exact ? 'exact' : 'inferred', language: langOf(relOf(c)) as 'typescript' });
      catalog.use(h.lib, 'http-client', span(c));
      continue;
    }
    const w = wrapperOf(c.expression);
    if (!w) continue;
    let url = w.url;
    let exact = w.exact;
    for (let i = 0; i < c.arguments.length; i++) {
      if (!url.includes(PARAM(i))) continue;
      const a = str(c.arguments[i]);
      url = url.split(PARAM(i)).join(a?.value ?? '{}');
      exact &&= !!a?.exact;
    }
    url = url.replace(/\u0000P\d+\u0000/g, '{}');
    const method = w.methodParam >= 0 ? (str(c.arguments[w.methodParam])?.value.toUpperCase() ?? null) : w.method;
    counts.http++;
    catalog.link({ kind: 'http', fromId: owner, method, url: toFactUrl(url), span: span(c), via: `${clip(c.expression.getText(), 30)}(…) wraps an HTTP request`, confidence: 'inferred', language: langOf(relOf(c)) as 'typescript' });
  }

  // ----- data, messaging, auth, processes -----

  for (const c of allCalls) {
    const callee = c.expression.getText();
    // mongoose.model('User', schema[, 'collection'])
    if (/(^|\.)model$/.test(callee) && /mongoose|^model$/.test(callee) && c.arguments[0] && ts.isStringLiteralLike(c.arguments[0]) && c.arguments.length >= 2) {
      const coll = c.arguments[2] ? str(c.arguments[2]) : null;
      const id = catalog.table(coll?.value ?? pluralize(c.arguments[0].text), 'MongoDB', 'collection');
      mongooseModels.set(c, id);
      counts.data++;
      catalog.edge(`module:${relOf(c)}`, id, 'maps', span(c), coll ? 'exact' : 'inferred', coll ? 'mongoose-model' : 'mongoose-default-collection', `mongoose.model('${c.arguments[0].text}')`);
      catalog.use('Mongoose', 'data', span(c));
    }
    // sequelize.define('User', attrs, { tableName })
    if (/\.define$/.test(callee) && /sequelize/i.test(callee) && c.arguments[0] && ts.isStringLiteralLike(c.arguments[0])) {
      const tn = str(objProp(c.arguments[2], 'tableName'));
      const id = catalog.table(tn?.value ?? pluralize(c.arguments[0].text));
      mongooseModels.set(c, id);
      catalog.edge(`module:${relOf(c)}`, id, 'maps', span(c), tn ? 'exact' : 'inferred', 'sequelize-model', `sequelize.define('${c.arguments[0].text}')`);
      catalog.use('Sequelize', 'data', span(c));
    }
    // Drizzle: pgTable('users', {...})
    if (/^(pgTable|mysqlTable|sqliteTable)$/.test(callee) && c.arguments[0]) {
      const tn = str(c.arguments[0]);
      if (tn) {
        const id = catalog.table(tn.value);
        tableVars.set(c, id);
        catalog.edge(`module:${relOf(c)}`, id, 'maps', span(c), tn.exact ? 'exact' : 'inferred', 'drizzle-table', `${callee}('${tn.value}')`);
        catalog.use('Drizzle ORM', 'data', span(c));
      }
    }
  }
  const modelOfExpr = (e: ts.Expression): string | null => {
    const init = initializerOf(e);
    if (init && ts.isCallExpression(init)) return mongooseModels.get(init) ?? tableVars.get(init) ?? null;
    const s = symbolOf(e);
    for (const d of s?.declarations ?? []) if (ts.isClassDeclaration(d) && entityTable.has(d)) return entityTable.get(d)!;
    return null;
  };
  /** `this.repo` declared `Repository<Article>` (TypeORM, NestJS), `getRepository(Article)`, `dataSource.getRepository(Article)`. */
  const repoTable = (e: ts.Expression): string | null => {
    if (ts.isCallExpression(e) && /(^|\.)getRepository$|(^|\.)getMongoRepository$|(^|\.)getCustomRepository$/.test(e.expression.getText()) && e.arguments[0]) return modelOfExpr(e.arguments[0]);
    const s = symbolOf(ts.isPropertyAccessExpression(e) ? e.name : e);
    for (const d of s?.declarations ?? []) {
      const type = (ts.isPropertyDeclaration(d) || ts.isParameter(d) || ts.isVariableDeclaration(d)) && d.type && ts.isTypeReferenceNode(d.type) ? d.type : undefined;
      if (type && /^(Repository|MongoRepository|TreeRepository|Model)$/.test(type.typeName.getText()) && type.typeArguments?.[0] && ts.isTypeReferenceNode(type.typeArguments[0])) {
        const t = modelOfExpr(type.typeArguments[0].typeName as ts.Identifier);
        if (t) return t;
      }
      const inject = decorators(d).find((x) => decoName(x) === 'InjectRepository' || decoName(x) === 'InjectModel');
      if (inject && decoArg(inject)) return modelOfExpr(decoArg(inject)!);
    }
    return null;
  };
  const dataEdge = (c: ts.CallExpression, table: string, op: string, rule: string, via: string, exact = false) => {
    const kind = REPO_WRITE.test(op) || PRISMA_WRITE.test(op) ? 'writes' : 'reads';
    counts.data++;
    catalog.edge(ownerOf(c), table, kind, span(c), exact ? 'exact' : 'inferred', rule, via);
  };
  for (const c of allCalls) {
    const e = c.expression;
    const at = span(c);
    const owner = ownerOf(c);
    if (ts.isPropertyAccessExpression(e)) {
      const op = e.name.text;
      const recv = e.expression;
      // prisma.user.findMany(…)
      if (ts.isPropertyAccessExpression(recv) && /(^|\.)(prisma|db|client|this\.prisma|tx)$/i.test(recv.expression.getText()) && (PRISMA_READ.test(op) || PRISMA_WRITE.test(op))) {
        const model = recv.name.text;
        const table = input.config?.prismaModels.get(model.charAt(0).toUpperCase() + model.slice(1)) ?? input.config?.prismaModels.get(model) ?? null;
        if (table) {
          dataEdge(c, table, op, 'prisma-client', `${clip(recv.getText(), 30)}.${op}()`, true);
          catalog.use('Prisma', 'data', at);
          continue;
        }
      }
      const repo = repoTable(recv) ?? modelOfExpr(recv);
      if (repo && (REPO_READ.test(op) || REPO_WRITE.test(op))) {
        dataEdge(c, repo, op, 'orm-repository', `${clip(recv.getText(), 30)}.${op}()`);
        continue;
      }
      // supabase.from('table').select()…, db.collection('x').add(…)
      if (op === 'from' && /supabase/i.test(recv.getText()) && c.arguments[0]) {
        const tn = str(c.arguments[0]);
        if (tn) {
          let p: ts.Node = c;
          let kind = 'select';
          while (ts.isPropertyAccessExpression(p.parent) && ts.isCallExpression(p.parent.parent)) {
            kind = p.parent.name.text;
            p = p.parent.parent;
            if (/^(insert|update|upsert|delete|select)$/.test(kind)) break;
          }
          counts.data++;
          catalog.edge(owner, catalog.table(tn.value, 'Supabase (PostgreSQL)'), /^(insert|update|upsert|delete)$/.test(kind) ? 'writes' : 'reads', at, tn.exact ? 'exact' : 'inferred', 'supabase-table', `supabase.from('${tn.value}').${kind}()`);
          catalog.use('Supabase', 'data', at);
        }
        continue;
      }
      if (op === 'collection' && c.arguments[0] && /firestore|db|admin/i.test(recv.getText())) {
        const tn = str(c.arguments[0]);
        if (tn) {
          const chain = c.parent && ts.isPropertyAccessExpression(c.parent) ? c.parent.name.text : 'get';
          const write = /^(add|set|update|delete|doc)$/.test(chain) && !/^(get|where|orderBy|limit|onSnapshot)$/.test(chain) && chain !== 'doc';
          counts.data++;
          catalog.edge(owner, catalog.table(tn.value, 'Firestore', 'collection'), write ? 'writes' : 'reads', at, tn.exact ? 'exact' : 'inferred', 'firestore-collection', `collection('${tn.value}')`);
          catalog.use('Firebase Firestore', 'data', at);
        }
        continue;
      }
      // SQL strings: pool.query('SELECT …'), db.execute(…), knex.raw(…)
      if (/^(query|execute|exec|raw|all|run|get|prepare|unsafe)$/.test(op) && c.arguments[0]) {
        const s = str(c.arguments[0]);
        if (s && looksLikeSql(s.value)) {
          for (const t of analyzeSql(s.value).tables) {
            counts.data++;
            catalog.edge(owner, catalog.table(t.name), t.write ? 'writes' : 'reads', at, s.exact ? 'exact' : 'inferred', 'sql-string', `${clip(recv.getText(), 20)}.${op}("${t.verb} … ${t.name}")`);
          }
          catalog.use('SQL client', 'data', at);
          continue;
        }
      }
      // kafkajs, amqplib, BullMQ
      if (op === 'send' && c.arguments[0] && ts.isObjectLiteralExpression(c.arguments[0]) && objProp(c.arguments[0], 'topic')) {
        const t = str(objProp(c.arguments[0], 'topic'));
        if (t) {
          counts.messaging++;
          catalog.edge(owner, catalog.topic(t.value, 'Kafka'), 'sends', at, t.exact ? 'exact' : 'inferred', 'kafkajs-producer', `producer.send({ topic: '${t.value}' })`);
          catalog.use('kafkajs', 'messaging', at);
        }
        continue;
      }
      if (op === 'subscribe' && c.arguments[0] && ts.isObjectLiteralExpression(c.arguments[0])) {
        const one = objProp(c.arguments[0], 'topic');
        const many = objProp(c.arguments[0], 'topics');
        for (const x of one ? [one] : many && ts.isArrayLiteralExpression(many) ? [...many.elements] : []) {
          const t = str(x);
          if (!t) continue;
          counts.messaging++;
          catalog.edge(owner, catalog.topic(t.value, 'Kafka'), 'receives', at, t.exact ? 'exact' : 'inferred', 'kafkajs-consumer', `consumer.subscribe({ topic: '${t.value}' })`);
          catalog.use('kafkajs', 'messaging', at);
        }
        continue;
      }
      if ((op === 'sendToQueue' || op === 'consume' || op === 'publish') && c.arguments[0] && /channel|ch\b|amqp/i.test(recv.getText())) {
        const q = str(c.arguments[0]);
        if (q) {
          counts.messaging++;
          const id = op === 'publish' ? catalog.topic(q.value, 'RabbitMQ exchange') : catalog.queue(q.value, 'RabbitMQ');
          catalog.edge(owner, id, op === 'consume' ? 'receives' : 'sends', at, q.exact ? 'exact' : 'inferred', 'amqplib', `channel.${op}('${q.value}', …)`);
          const cb = op === 'consume' ? c.arguments[1] : undefined;
          const cbId = cb ? (fnOwner.get(cb) ?? handlerIds([cb])[0]?.id) : undefined;
          if (cbId) catalog.edge(cbId, id, 'receives', at, q.exact ? 'exact' : 'inferred', 'amqplib', `consumer callback of channel.consume('${q.value}')`);
          catalog.use('amqplib (RabbitMQ)', 'messaging', at);
        }
        continue;
      }
      if (/^(sign|verify|decode)$/.test(op) && /^(jwt|jsonwebtoken|this\.jwtService|jwtService)$/.test(recv.getText())) {
        catalog.edge(owner, catalog.auth('JWT', 'JSON Web Tokens signed and verified in code', 'JWT'), 'requests', at, 'exact', 'jwt-library', `${recv.getText()}.${op}(…)`);
        catalog.use(/Service/.test(recv.getText()) ? '@nestjs/jwt' : 'jsonwebtoken', 'security', at);
        continue;
      }
      if (op === 'use' && recv.getText() === 'passport' && c.arguments.length) {
        const a = c.arguments[c.arguments.length - 1];
        const strategy = ts.isNewExpression(a) ? a.expression.getText() : null;
        if (strategy) {
          catalog.edge(owner, catalog.auth(strategy.replace(/Strategy$/, '') || strategy, `Passport ${strategy}`, 'Passport'), 'requests', at, 'exact', 'passport-strategy', `passport.use(new ${strategy}(…))`);
          catalog.use('Passport', 'security', at);
        }
        continue;
      }
      if (/^(spawn|exec|execFile|fork|execSync|spawnSync|execFileSync)$/.test(op) && /^(child_process|cp|childProcess)$/.test(recv.getText())) {
        processFact(c, op);
        continue;
      }
    } else if (ts.isIdentifier(e)) {
      const name = e.text;
      if (/^(spawn|exec|execFile|fork|execSync|spawnSync|execFileSync|execa)$/.test(name)) {
        const s = symbolOf(e);
        const fromChild = s?.declarations?.some((d) => /child_process|execa/.test(d.getSourceFile().fileName) || (ts.isImportSpecifier(d) && /child_process|execa/.test(d.parent.parent.parent.moduleSpecifier.getText()))) ?? false;
        const imported = (checker.getSymbolAtLocation(e)?.declarations ?? []).some((d) => ts.isImportSpecifier(d) && /child_process|execa/.test((d.parent.parent.parent as ts.ImportDeclaration).moduleSpecifier.getText()));
        if (fromChild || imported) processFact(c, name);
      }
      if (/^(collection|doc)$/.test(name) && c.arguments.length >= 2) {
        const tn = str(c.arguments[1]);
        if (tn) {
          const outer = c.parent && ts.isCallExpression(c.parent) ? c.parent.expression.getText() : '';
          const write = /^(addDoc|setDoc|updateDoc|deleteDoc)$/.test(outer);
          counts.data++;
          catalog.edge(owner, catalog.table(tn.value, 'Firestore', 'collection'), write ? 'writes' : 'reads', at, tn.exact ? 'exact' : 'inferred', 'firestore-collection', `${name}(db, '${tn.value}')${outer ? ` in ${outer}()` : ''}`);
          catalog.use('Firebase Firestore', 'data', at);
        }
      }
    }
    if (ts.isNewExpression(c)) continue;
  }
  for (const f of files) {
    const visitNew = (n: ts.Node) => {
      if (ts.isNewExpression(n) && n.arguments?.[0]) {
        const t = n.expression.getText();
        if (/^(Queue|Worker)$/.test(t)) {
          const q = str(n.arguments[0]);
          if (q) {
            counts.messaging++;
            const id = catalog.queue(q.value, 'BullMQ');
            const owner = t === 'Worker' ? (n.arguments[1] ? (fnOwner.get(n.arguments[1]) ?? handlerIds([n.arguments[1]])[0]?.id ?? ownerOf(n)) : ownerOf(n)) : ownerOf(n);
            catalog.edge(owner, id, t === 'Worker' ? 'receives' : 'sends', span(n), q.exact ? 'exact' : 'inferred', 'bullmq', `new ${t}('${q.value}')`);
            catalog.use('BullMQ', 'messaging', span(n));
          }
        }
      }
      ts.forEachChild(n, visitNew);
    };
    visitNew(f.sf);
  }

  function processFact(c: ts.CallExpression, how: string) {
    const a0 = str(c.arguments[0]);
    const rest = c.arguments[1] && ts.isArrayLiteralExpression(c.arguments[1]) ? c.arguments[1].elements.map((x) => str(x)?.value ?? '{}') : [];
    const argv = [...(a0 ? (how.startsWith('exec') && !how.startsWith('execFile') ? a0.value.split(/\s+/) : [a0.value]) : ['{}']), ...rest];
    if (!argv.some((x) => x !== '{}')) return;
    counts.process++;
    catalog.link({ kind: 'process', fromId: ownerOf(c), argv: how === 'fork' ? ['node', ...argv] : argv, span: span(c), via: `${how}(…)`, language: langOf(relOf(c)) as 'typescript' });
  }

  if (Object.values(counts).some((n) => n > 0)) {
    notes.push(`TypeScript/JavaScript frameworks: ${counts.routes} route(s), ${counts.http} HTTP call(s)${counts.httpUnknown ? ` (${counts.httpUnknown} more whose URL is only known at run time)` : ''}, ${counts.data} data access(es), ${counts.messaging} message endpoint(s), ${counts.rules} access rule(s), ${counts.process} started program(s).`);
  }
  void path;
  return { catalog, notes };
}
