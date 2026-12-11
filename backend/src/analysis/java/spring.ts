// Java framework catalog: what Spring, Jakarta and common libraries say about data, messaging, HTTP and security.
// JPA entities and Spring Data repositories map to tables; JDBC, JPQL and MyBatis SQL name tables; cache, Kafka,
// RabbitMQ and JMS annotations and templates name caches, topics and queues; RestTemplate, WebClient, RestClient,
// Feign and java.net.http calls become HTTP facts the workspace matches to routes; Spring Security rules and
// method-security annotations are attached to the routes they protect. Names written in the source are `exact`;
// framework defaults (default table names, Spring Data method names, Ant-pattern matches) are `inferred`.
import type { Confidence, GraphNode, SecurityRule, Span } from '../../types.js';
import { field, fields, named, type Node } from '../treesitter.js';
import { Catalog, joinUrl } from '../frameworks/catalog.js';
import type { ProjectConfig } from '../frameworks/config.js';
import { analyzeSql, looksLikeSql } from '../frameworks/sql.js';
import { annotationArg, annotationsOf, joinPath, lastSegment, spanOf, stringValue, type Ann, type JavaAnalysis, type JMethod, type JType } from './adapter.js';

type Str = { value: string; exact: boolean };

const REPO_BASE = /^(Repository|CrudRepository|ListCrudRepository|PagingAndSortingRepository|ListPagingAndSortingRepository|JpaRepository|MongoRepository|ReactiveCrudRepository|ReactiveMongoRepository|R2dbcRepository|ElasticsearchRepository|Neo4jRepository|CassandraRepository|JpaSpecificationExecutor|QuerydslPredicateExecutor|RevisionRepository|ReactiveSortingRepository|CoroutineCrudRepository)$/;
const READ_NAME = /^(find|read|get|query|search|stream|count|exists|list|load|fetch)/;
const WRITE_NAME = /^(save|insert|update|delete|remove|persist|merge|flush|create|upsert|truncate|batch)/;
const MAPPING: Record<string, string> = { GetMapping: 'GET', PostMapping: 'POST', PutMapping: 'PUT', DeleteMapping: 'DELETE', PatchMapping: 'PATCH', RequestMapping: 'ANY', GetExchange: 'GET', PostExchange: 'POST', PutExchange: 'PUT', DeleteExchange: 'DELETE', PatchExchange: 'PATCH', HttpExchange: 'ANY' };
const REST_TEMPLATE: Record<string, string | null> = {
  getForObject: 'GET', getForEntity: 'GET', postForObject: 'POST', postForEntity: 'POST', postForLocation: 'POST', put: 'PUT', delete: 'DELETE', patchForObject: 'PATCH',
  headForHeaders: 'HEAD', optionsForAllow: 'OPTIONS', exchange: null, execute: null,
};
const VERBS = new Set(['get', 'post', 'put', 'delete', 'patch', 'head', 'options']);
const JDBC_CLASS = /^(JdbcTemplate|NamedParameterJdbcTemplate|JdbcOperations|NamedParameterJdbcOperations|JdbcClient|Statement|PreparedStatement|CallableStatement|Connection|EntityManager|Session|DSLContext|SqlSession|DatabaseClient)$/;
const JDBC_METHOD = /^(query|queryForObject|queryForList|queryForMap|queryForRowSet|queryForStream|update|batchUpdate|execute|executeQuery|executeUpdate|executeLargeUpdate|addBatch|prepareStatement|prepareCall|createNativeQuery|createQuery|createSQLQuery|createNativeMutationQuery|createSelectionQuery|createMutationQuery|sql|fetch|selectOne|selectList|insert|delete)$/;
const AUTHZ = /^(permitAll|authenticated|hasRole|hasAnyRole|hasAuthority|hasAnyAuthority|denyAll|anonymous|fullyAuthenticated|rememberMe|access|hasIpAddress|not)$/;
const MATCHER = /^(requestMatchers|antMatchers|mvcMatchers|regexMatchers|pathMatchers|securityMatcher|anyRequest|anyExchange)$/;
const MECHANISMS: Record<string, [string, string]> = {
  formLogin: ['Form login', 'Username and password login form (Spring Security)'],
  httpBasic: ['HTTP Basic', 'HTTP Basic authentication (Spring Security)'],
  oauth2Login: ['OAuth 2.0 login', 'Sign-in with an OAuth 2.0 / OpenID Connect provider (Spring Security)'],
  oauth2ResourceServer: ['JWT resource server', 'Bearer tokens validated as an OAuth 2.0 resource server (Spring Security)'],
  saml2Login: ['SAML 2.0 login', 'SAML 2.0 single sign-on (Spring Security)'],
  x509: ['X.509 client certificates', 'Client-certificate authentication (Spring Security)'],
  ldapAuthentication: ['LDAP', 'LDAP directory authentication (Spring Security)'],
};

const snake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2').toLowerCase();
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const clipText = (t: string, n = 40) => {
  const s = t.replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};

/** An Ant-style path pattern (`/owners/**`, `/api/*\/items`, `/pets/{id}`) as a regular expression over a route path. */
function antRegex(pattern: string): RegExp {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*' && pattern[i + 1] === '*') {
      re += '.*';
      i++;
      if (pattern[i + 1] === '/') i++;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const end = pattern.indexOf('}', i);
      re += '[^/]+';
      i = end < 0 ? pattern.length : end;
    } else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re.replace(/\/\.\*$/, '(/.*)?')}/?$`);
}

export class JavaFrameworks {
  readonly catalog = new Catalog('java');
  readonly notes: string[] = [];
  private readonly config: ProjectConfig;
  private readonly byId: Map<string, GraphNode>;
  private readonly entityTables = new Map<JType, { id: string; exact: boolean; via: string } | null>();
  private readonly entityByName = new Map<string, string>();
  private readonly repoTable = new Map<JType, string>();
  private readonly fieldInfo = new Map<JType, Map<string, { value: Node | null; annotations: Ann[] }>>();
  private readonly tableHome = new Map<string, { path: string; mongo: boolean }>();
  private readonly counts = { entities: 0, repositories: 0, sql: 0, http: 0, httpUnknown: 0, messaging: 0, cache: 0, rules: 0, process: 0 };
  private readonly springBoot: boolean;

  constructor(private readonly a: JavaAnalysis) {
    this.config = a.input.config;
    this.byId = new Map(a.nodes.map((n) => [n.id, n]));
    this.springBoot = this.config.values.size > 0 || [...a.input.files.entries()].some(([p, t]) => /(^|\/)(pom\.xml|build\.gradle(\.kts)?)$/.test(p) && t.includes('spring-boot'));
  }

  run(): this {
    const types = this.a.files.flatMap((f) => f.all);
    for (const t of types) this.entityTable(t);
    for (const t of types) this.repository(t);
    for (const t of types) this.mybatis(t);
    for (const t of types) this.declarativeClient(t);
    const listeners = types.flatMap((t) => t.methods.filter((m) => m.annotations.some((x) => x.name === 'EventListener' || x.name === 'TransactionalEventListener')));
    for (const t of types) {
      for (const m of t.methods) {
        this.methodAnnotations(t, m);
        this.calls(m, listeners);
      }
    }
    this.security(types);
    this.routes(types);
    this.storedIn();
    const c = this.counts;
    if (Object.values(c).some((n) => n > 0)) {
      this.notes.push(
        `Java frameworks: ${c.entities} persistent type(s) mapped to tables, ${c.repositories} repositor${c.repositories === 1 ? 'y' : 'ies'}, ${c.sql} SQL statement(s), ${c.http} HTTP call(s)${c.httpUnknown ? ` (${c.httpUnknown} more whose URL is only known at run time)` : ''}, ${c.messaging} message endpoint(s), ${c.cache} cache use(s), ${c.rules} access rule(s), ${c.process} started program(s).`,
      );
    }
    return this;
  }

  // ----- helpers -----

  private span(t: JType | JMethod, n: Node): Span {
    return spanOf(('file' in t ? t.file : t.type.file).path, n);
  }

  private node(id: string): GraphNode | undefined {
    return this.byId.get(id);
  }

  private addSecurity(id: string, rule: SecurityRule) {
    const n = this.node(id);
    if (!n) return;
    const list = n.detail?.security ?? [];
    if (list.some((r) => r.rule === rule.rule && r.source === rule.source)) return;
    n.detail = { ...n.detail, security: [...list, rule] };
    this.counts.rules++;
  }

  private fieldsOf(t: JType): Map<string, { value: Node | null; annotations: Ann[] }> {
    const memo = this.fieldInfo.get(t);
    if (memo) return memo;
    const out = new Map<string, { value: Node | null; annotations: Ann[] }>();
    for (const m of named(field(t.node, 'body'))) {
      if (m.type !== 'field_declaration' && m.type !== 'constant_declaration') continue;
      const anns = annotationsOf(m);
      for (const d of fields(m, 'declarator')) {
        const name = field(d, 'name')?.text;
        if (name) out.set(name, { value: field(d, 'value'), annotations: anns });
      }
    }
    this.fieldInfo.set(t, out);
    return out;
  }

  /** A string the code builds from literals, constants, `@Value` properties and `String.format`; unknown parts become `{}`. */
  private str(n: Node | null, m: JMethod | null, owner?: JType, depth = 0): Str | null {
    if (!n || depth > 14) return null;
    const type = owner ?? m?.type ?? null;
    switch (n.type) {
      case 'string_literal':
        return { value: stringValue(n) ?? '', exact: true };
      case 'text_block':
        return { value: n.text.replace(/^"""[^\n]*\n?/, '').replace(/"""$/, ''), exact: true };
      case 'parenthesized_expression':
        return this.str(named(n)[0] ?? null, m, owner, depth + 1);
      case 'element_value_array_initializer':
        return this.str(named(n)[0] ?? null, m, owner, depth + 1);
      case 'binary_expression': {
        if (n.children.find((c) => c && !c.isNamed)?.text !== '+') return null;
        const l = this.str(field(n, 'left'), m, owner, depth + 1);
        const r = this.str(field(n, 'right'), m, owner, depth + 1);
        if (!l && !r) return null;
        return { value: `${l?.value ?? '{}'}${r?.value ?? '{}'}`, exact: !!l?.exact && !!r?.exact };
      }
      case 'identifier': {
        if (m) {
          const ls = this.a.locals(m).get(n.text);
          if (ls) return ls.length === 1 && ls[0].init ? this.str(ls[0].init, m, owner, depth + 1) : null;
        }
        for (let t: JType | null = type; t; t = t.outer) {
          const f = this.fieldsOf(t).get(n.text);
          if (f) return this.fieldValue(t, f, depth);
        }
        const st = type?.file.staticSingle.get(n.text);
        if (st) {
          const owner2 = this.a.byFqn.get(st[0]);
          const f = owner2 ? this.fieldsOf(owner2).get(n.text) : undefined;
          if (owner2 && f) return this.fieldValue(owner2, f, depth);
        }
        return null;
      }
      case 'field_access': {
        const obj = field(n, 'object');
        const name = field(n, 'field')?.text;
        if (!obj || !name || !type) return null;
        const r = this.a.resolveType(obj.type === 'identifier' ? obj : null, { file: type.file, type, method: m });
        const fromType = r?.k === 'type' ? r.t : null;
        if (fromType) {
          const f = this.fieldsOf(fromType).get(name);
          if (f) return this.fieldValue(fromType, f, depth);
        }
        if (obj.type === 'this' && type) {
          const f = this.fieldsOf(type).get(name);
          if (f) return this.fieldValue(type, f, depth);
        }
        return null;
      }
      case 'method_invocation': {
        const name = field(n, 'name')?.text ?? '';
        const obj = field(n, 'object');
        const args = named(field(n, 'arguments'));
        if (name === 'format' && obj?.text === 'String' && args[0]) {
          const f = this.str(args[0], m, owner, depth + 1);
          return f ? { value: f.value.replace(/%[-#+ 0,(]*\d*(?:\.\d+)?[sdfxXbBc]/g, '{}'), exact: false } : null;
        }
        if (name === 'formatted' && obj) {
          const f = this.str(obj, m, owner, depth + 1);
          return f ? { value: f.value.replace(/%[-#+ 0,(]*\d*(?:\.\d+)?[sdfxXbBc]/g, '{}'), exact: false } : null;
        }
        if ((name === 'create' && obj?.text === 'URI') || ((name === 'fromHttpUrl' || name === 'fromUriString') && /UriComponentsBuilder/.test(obj?.text ?? ''))) return this.str(args[0] ?? null, m, owner, depth + 1);
        if (name === 'concat' && obj) {
          const l = this.str(obj, m, owner, depth + 1);
          const r = this.str(args[0] ?? null, m, owner, depth + 1);
          return { value: `${l?.value ?? '{}'}${r?.value ?? '{}'}`, exact: !!l?.exact && !!r?.exact };
        }
        if (['toUriString', 'toString', 'build', 'encode', 'toUri'].includes(name) && obj) {
          const parts: string[] = [];
          let cur: Node | null = obj;
          let exact = true;
          let base: Str | null = null;
          while (cur?.type === 'method_invocation') {
            const cn = field(cur, 'name')?.text ?? '';
            const ca = named(field(cur, 'arguments'));
            if (cn === 'path' || cn === 'pathSegment') {
              const s = this.str(ca[0] ?? null, m, owner, depth + 1);
              parts.unshift(s?.value ?? '{}');
              exact &&= !!s?.exact;
            } else if (cn === 'fromHttpUrl' || cn === 'fromUriString' || cn === 'fromPath') {
              base = this.str(ca[0] ?? null, m, owner, depth + 1);
              break;
            }
            cur = field(cur, 'object');
          }
          if (!base) return null;
          return { value: parts.reduce((acc, p) => joinUrl(acc, p), base.value), exact: exact && base.exact };
        }
        return null;
      }
      default:
        return null;
    }
  }

  private fieldValue(t: JType, f: { value: Node | null; annotations: Ann[] }, depth: number): Str | null {
    const v = f.annotations.find((x) => x.name === 'Value');
    if (v) {
      const raw = stringValue(annotationArg(v.node, ['value']));
      if (raw === null) return null;
      const r = this.config.resolve(raw);
      return r ? { value: r.value, exact: r.exact } : null;
    }
    return f.value ? this.str(f.value, null, t, depth + 1) : null;
  }

  /** Every string of an annotation attribute that may hold one string or an array. */
  private strings(n: Node | null, t: JType): Str[] {
    if (!n) return [];
    const items = n.type === 'element_value_array_initializer' ? named(n) : [n];
    return items.map((x) => this.str(x, null, t)).filter((x): x is Str => !!x).map((x) => (x.value.includes('${') ? (this.config.resolve(x.value) ?? { value: x.value, exact: false }) : x));
  }

  // ----- persistence -----

  private defaultTableName(entity: string): string {
    const strategy = this.config.get('spring.jpa.hibernate.naming.physical-strategy')?.value ?? '';
    if (/Standard/.test(strategy)) return entity;
    return this.springBoot || /SnakeCase|CamelCaseToUnderscores/.test(strategy) ? snake(entity) : entity;
  }

  private entityTable(t: JType): { id: string; exact: boolean; via: string } | null {
    if (this.entityTables.has(t)) return this.entityTables.get(t)!;
    this.entityTables.set(t, null);
    const ann = (n: string) => t.annotations.find((x) => x.name === n);
    const ent = ann('Entity');
    const doc = ann('Document');
    const tbl = ann('Table');
    let out: { id: string; exact: boolean; via: string } | null = null;
    let at: Node | null = null;
    let framework = 'JPA';
    if (doc) {
      const coll = this.str(annotationArg(doc.node, ['collection', 'value']), null, t);
      out = { id: this.catalog.table(coll?.value ?? lowerFirst(t.name), 'MongoDB', 'collection'), exact: !!coll, via: coll ? `@Document("${coll.value}")` : `@Document on ${t.name}` };
      at = doc.node;
      framework = 'Spring Data MongoDB';
      this.tableHome.set(out.id, { path: t.file.path, mongo: true });
    } else if (ent || tbl) {
      const name = tbl ? this.str(annotationArg(tbl.node, ent ? ['name'] : ['name', 'value']), null, t) : null;
      const schema = tbl ? this.str(annotationArg(tbl.node, ['schema']), null, t) : null;
      const entityName = (ent ? stringValue(annotationArg(ent.node, ['name'])) : null) ?? t.name;
      if (!ent) framework = 'Spring Data JDBC';
      if (name) out = { id: this.catalog.table(schema ? `${schema.value}.${name.value}` : name.value), exact: true, via: `@Table(name = "${name.value}")` };
      else {
        // An entity without @Table under single-table inheritance (the JPA default) lives in its root's table.
        const parent = this.a.supers(t).find((s) => s.k === 'type' && s.t.annotations.some((x) => x.name === 'Entity'));
        const root = parent?.k === 'type' ? this.entityTable(parent.t) : null;
        const strategy = parent?.k === 'type' ? (parent.t.annotations.find((x) => x.name === 'Inheritance')?.node.text ?? '') : '';
        if (root && !/JOINED|TABLE_PER_CLASS/.test(strategy)) out = { id: root.id, exact: false, via: `@Entity ${t.name} shares ${parent?.k === 'type' ? parent.t.name : ''}'s table (single-table inheritance)` };
        else out = { id: this.catalog.table(this.defaultTableName(entityName)), exact: false, via: `@Entity ${t.name} (default table name)` };
      }
      at = (tbl ?? ent)!.node;
      this.entityByName.set(entityName, out.id);
      this.tableHome.set(out.id, { path: t.file.path, mongo: false });
    }
    this.entityByName.set(t.name, out?.id ?? '');
    if (!out) {
      this.entityByName.delete(t.name);
      return null;
    }
    this.entityTables.set(t, out);
    this.counts.entities++;
    this.catalog.edge(t.file.id, out.id, 'maps', this.span(t, at!), out.exact ? 'exact' : 'inferred', out.exact ? 'jpa-table' : 'jpa-default-table-name', out.via);
    this.catalog.use(framework, 'data', this.span(t, at!));
    for (const m of named(field(t.node, 'body'))) {
      if (m.type !== 'field_declaration') continue;
      for (const x of annotationsOf(m)) {
        if (x.name !== 'JoinTable' && x.name !== 'CollectionTable') continue;
        const jt = this.str(annotationArg(x.node, ['name']), null, t);
        if (!jt) continue;
        const id = this.catalog.table(jt.value);
        this.tableHome.set(id, { path: t.file.path, mongo: false });
        this.catalog.edge(t.file.id, id, 'maps', this.span(t, x.node), 'exact', 'jpa-join-table', `@${x.name}(name = "${jt.value}")`);
      }
    }
    return out;
  }

  /** The entity a Spring Data repository manages, from `extends JpaRepository<Owner, Integer>` or a generic base of it. */
  private repositoryEntity(t: JType, args: Map<string, Node> = new Map(), seen = new Set<JType>()): JType | null {
    if (seen.has(t)) return null;
    seen.add(t);
    const ctx = { file: t.file, type: t, method: null };
    for (const n of t.ifaceNodes) {
      const base = n.type === 'generic_type' ? (named(n)[0] ?? null) : n;
      const targs = n.type === 'generic_type' ? named(named(n).find((c) => c.type === 'type_arguments') ?? null) : [];
      const name = lastSegment(base?.text ?? '');
      if (REPO_BASE.test(name)) {
        const arg = targs[0];
        if (!arg) return null;
        const sub = args.get(arg.text);
        const r = sub ? this.a.resolveType(sub, ctx) : this.a.resolveType(arg, ctx);
        return r?.k === 'type' ? r.t : null;
      }
      const r = this.a.resolveType(base, ctx);
      if (r?.k === 'type' && r.t.kind === 'interface') {
        const params = named(field(r.t.node, 'type_parameters')).map((p) => named(p)[0]?.text ?? '');
        const map = new Map<string, Node>();
        params.forEach((p, i) => targs[i] && map.set(p, args.get(targs[i].text) ?? targs[i]));
        const e = this.repositoryEntity(r.t, map, seen);
        if (e) return e;
      }
    }
    return null;
  }

  private repository(t: JType) {
    if (t.kind !== 'interface') return;
    const entity = this.repositoryEntity(t);
    const table = entity ? this.entityTable(entity) : null;
    if (!entity) return;
    this.counts.repositories++;
    if (table) this.repoTable.set(t, table.id);
    this.catalog.use(table && this.tableHome.get(table.id)?.mongo ? 'Spring Data MongoDB' : 'Spring Data', 'data', this.span(t, t.node));
    for (const m of t.methods) {
      if (m.kind !== 'method') continue;
      const q = m.annotations.find((x) => x.name === 'Query');
      if (q) {
        const text = this.str(annotationArg(q.node, ['value']), m);
        if (!text) continue;
        const native = /\btrue\b/.test(annotationArg(q.node, ['nativeQuery'])?.text ?? '');
        const modifying = m.annotations.some((x) => x.name === 'Modifying');
        this.counts.sql++;
        for (const tb of analyzeSql(text.value).tables) {
          const id = native ? this.catalog.table(tb.name) : (this.entityByName.get(tb.name) || null);
          if (!id) continue;
          const write = tb.write || (modifying && /^\s*(update|delete|insert)/i.test(text.value));
          this.catalog.edge(m.id, id, write ? 'writes' : 'reads', this.span(m, q.node), text.exact ? 'exact' : 'inferred', native ? 'spring-data-native-query' : 'jpa-query', `@Query${native ? ' (native SQL)' : ' (JPQL)'}`);
        }
        continue;
      }
      if (!table) continue;
      const kind = /^(delete|remove)\w*By/.test(m.name) || WRITE_NAME.test(m.name) ? 'writes' : READ_NAME.test(m.name) ? 'reads' : null;
      if (kind) this.catalog.edge(m.id, table.id, kind, this.span(m, m.node), 'inferred', 'spring-data-derived-query', `${m.name}() on ${t.name}`);
    }
  }

  private mybatis(t: JType) {
    if (t.kind !== 'interface') return;
    const stmts = this.config.mybatis.get(t.fqn);
    const isMapper = !!stmts || t.annotations.some((x) => x.name === 'Mapper');
    if (!isMapper) return;
    for (const m of t.methods) {
      if (m.kind !== 'method') continue;
      const sqls: { sql: string; span: Span; rule: string; exact: boolean }[] = [];
      for (const s of stmts?.filter((x) => x.id === m.name) ?? []) sqls.push({ sql: s.sql, span: s.span, rule: 'mybatis-xml', exact: true });
      for (const x of m.annotations) {
        if (!/^(Select|Insert|Update|Delete)$/.test(x.name)) continue;
        const parts = this.strings(annotationArg(x.node, ['value']), t);
        if (parts.length) sqls.push({ sql: parts.map((p) => p.value).join(' '), span: this.span(m, x.node), rule: 'mybatis-annotation', exact: parts.every((p) => p.exact) });
      }
      for (const s of sqls) {
        this.counts.sql++;
        for (const tb of analyzeSql(s.sql).tables) {
          const id = this.catalog.table(tb.name);
          if (!this.tableHome.has(id)) this.tableHome.set(id, { path: t.file.path, mongo: false });
          this.catalog.edge(m.id, id, tb.write ? 'writes' : 'reads', s.span, s.exact ? 'exact' : 'inferred', s.rule, `${tb.verb} ${tb.name}`);
        }
      }
    }
    if (stmts) this.catalog.use('MyBatis', 'data', this.span(t, t.node));
  }

  // ----- declarative HTTP clients -----

  private declarativeClient(t: JType) {
    const feign = t.annotations.find((x) => x.name === 'FeignClient');
    const exchange = t.annotations.find((x) => x.name === 'HttpExchange');
    if (!feign && !exchange) return;
    let base: Str;
    if (feign) {
      const url = this.str(annotationArg(feign.node, ['url']), null, t);
      const name = this.str(annotationArg(feign.node, ['name', 'value']), null, t);
      const p = this.str(annotationArg(feign.node, ['path']), null, t);
      const host = url?.value ? (this.config.resolve(url.value) ?? { value: '{}', exact: false }) : name ? { value: `http://${this.config.resolve(name.value)?.value ?? name.value}`, exact: name.exact } : { value: '{}', exact: false };
      base = { value: joinUrl(host.value, p?.value ?? ''), exact: host.exact && (p?.exact ?? true) };
      this.catalog.use('OpenFeign', 'http-client', this.span(t, feign.node));
    } else {
      const u = this.str(annotationArg(exchange!.node, ['value', 'url']), null, t);
      base = u ? { value: this.config.resolve(u.value)?.value ?? u.value, exact: u.exact } : { value: '{}', exact: false };
      this.catalog.use('Spring HTTP interface', 'http-client', this.span(t, exchange!.node));
    }
    for (const m of t.methods) {
      for (const x of m.annotations) {
        let verb = MAPPING[x.name];
        if (!verb || (x.name === 'HttpExchange' && m.annotations.length > 1)) continue;
        if (verb === 'ANY') verb = /RequestMethod\.(\w+)/.exec(annotationArg(x.node, ['method'])?.text ?? '')?.[1] ?? (x.name === 'HttpExchange' ? (stringValue(annotationArg(x.node, ['method'])) ?? 'ANY') : 'ANY');
        const p = this.str(annotationArg(x.node, ['value', 'path', 'url']), m) ?? { value: '', exact: true };
        this.httpFact(m, x.node, verb, { value: base.value === '{}' ? `{}${joinUrl('', p.value)}` : joinUrl(base.value, p.value), exact: base.exact && p.exact }, `${feign ? '@FeignClient' : '@HttpExchange'} ${t.name}.${m.name}`);
      }
    }
  }

  private httpFact(m: JMethod, at: Node, method: string | null, url: Str | null, via: string) {
    if (!url) {
      this.counts.httpUnknown++;
      return;
    }
    this.counts.http++;
    this.catalog.link({ kind: 'http', fromId: m.id, method: method && method !== 'ANY' ? method.toUpperCase() : null, url: url.value, span: this.span(m, at), via, confidence: url.exact ? 'exact' : 'inferred', language: 'java' });
  }

  // ----- annotations on methods -----

  private methodAnnotations(t: JType, m: JMethod) {
    const anns = m.annotations;
    const has = (n: string) => anns.find((x) => x.name === n);
    for (const x of anns) {
      if (x.name === 'Cacheable' || x.name === 'CachePut' || x.name === 'CacheEvict') {
        let names = this.strings(annotationArg(x.node, ['value', 'cacheNames']), t);
        if (!names.length) {
          const cfg = t.annotations.find((y) => y.name === 'CacheConfig');
          if (cfg) names = this.strings(annotationArg(cfg.node, ['cacheNames', 'value']), t);
        }
        for (const n of names) {
          this.counts.cache++;
          const tech = this.config.get('spring.cache.type')?.value ?? (this.config.values.has('spring.data.redis.host') || this.config.values.has('spring.redis.host') ? 'Redis' : 'Spring Cache');
          this.catalog.edge(m.id, this.catalog.cache(n.value, tech), x.name === 'Cacheable' ? 'reads' : 'writes', this.span(m, x.node), n.exact ? 'exact' : 'inferred', 'spring-cache', `@${x.name}("${n.value}")`);
        }
        this.catalog.use('Spring Cache', 'cache', this.span(m, x.node));
      } else if (x.name === 'KafkaListener') {
        for (const n of this.strings(annotationArg(x.node, ['topics', 'value']), t)) this.listen(m, x.node, this.catalog.topic(n.value, 'Kafka'), n, 'kafka-listener', `@KafkaListener(topics = "${n.value}")`);
        this.catalog.use('Spring Kafka', 'messaging', this.span(m, x.node));
      } else if (x.name === 'RabbitListener') {
        const qs = this.strings(annotationArg(x.node, ['queues']), t);
        for (const q of x.node.descendantsOfType('annotation').filter((a): a is Node => !!a && /(^|\.)Queue$/.test(field(a, 'name')?.text ?? ''))) {
          const v = this.str(annotationArg(q, ['value', 'name']), null, t);
          if (v) qs.push(v);
        }
        for (const n of qs) this.listen(m, x.node, this.catalog.queue(n.value, 'RabbitMQ'), n, 'rabbit-listener', `@RabbitListener(queues = "${n.value}")`);
        this.catalog.use('Spring AMQP', 'messaging', this.span(m, x.node));
      } else if (x.name === 'JmsListener') {
        for (const n of this.strings(annotationArg(x.node, ['destination']), t)) this.listen(m, x.node, this.catalog.queue(n.value, 'JMS'), n, 'jms-listener', `@JmsListener(destination = "${n.value}")`);
        this.catalog.use('Spring JMS', 'messaging', this.span(m, x.node));
      } else if (x.name === 'SqsListener') {
        for (const n of this.strings(annotationArg(x.node, ['value', 'queueNames']), t)) this.listen(m, x.node, this.catalog.queue(n.value, 'Amazon SQS'), n, 'sqs-listener', `@SqsListener("${n.value}")`);
        this.catalog.use('Spring Cloud AWS', 'messaging', this.span(m, x.node));
      } else if (x.name === 'Scheduled') {
        const args = field(x.node, 'arguments')?.text ?? '';
        this.setRole(m.id, 'scheduled', 'Spring Scheduling', `Runs on a schedule ${args.replace(/\s+/g, ' ')}`);
        this.catalog.use('Spring Scheduling', 'scheduling', this.span(m, x.node));
      } else if (x.name === 'EventListener' || x.name === 'TransactionalEventListener') {
        this.setRole(m.id, 'event-listener', 'Spring events');
      } else if (/^(PreAuthorize|PostAuthorize|Secured|RolesAllowed|PermitAll|DenyAll)$/.test(x.name)) {
        this.methodSecurity(m.id, x, this.span(m, x.node));
      }
    }
    if (!has('PreAuthorize') && !has('Secured') && !has('RolesAllowed') && !has('PermitAll') && !has('DenyAll')) {
      for (let o: JType | null = t; o; o = o.outer) for (const x of o.annotations) if (/^(PreAuthorize|Secured|RolesAllowed|PermitAll|DenyAll)$/.test(x.name) && m.kind === 'method') this.methodSecurity(m.id, x, spanOf(o.file.path, x.node), `on class ${o.name}`);
    }
    // Spring Cloud Stream functional bindings: a Consumer/Function/Supplier bean reads and writes `<bean>-in-0` and `<bean>-out-0`.
    if (has('Bean') && m.ret) {
      const ret = m.ret.text;
      const kinds: ['in' | 'out', boolean][] = [['in', /^(Consumer|Function|BiFunction)\b/.test(ret)], ['out', /^(Supplier|Function|BiFunction)\b/.test(ret)]];
      for (const [dir, on] of kinds) {
        if (!on) continue;
        const dest = this.config.get(`spring.cloud.stream.bindings.${m.name}-${dir}-0.destination`);
        if (!dest) continue;
        const id = this.catalog.topic(this.config.resolve(dest.value)?.value ?? dest.value, this.config.values.has('spring.cloud.stream.kafka.binder.brokers') || this.config.values.has('spring.kafka.bootstrap-servers') ? 'Kafka' : 'Message broker');
        this.counts.messaging++;
        this.catalog.edge(m.id, id, dir === 'in' ? 'receives' : 'sends', { path: dest.path, startLine: dest.line, endLine: dest.line }, 'inferred', 'spring-cloud-stream-binding', `spring.cloud.stream.bindings.${m.name}-${dir}-0.destination`);
        this.catalog.use('Spring Cloud Stream', 'messaging', this.span(m, m.node));
      }
    }
  }

  private listen(m: JMethod, at: Node, resource: string, n: Str, rule: string, via: string) {
    this.counts.messaging++;
    this.catalog.edge(m.id, resource, 'receives', this.span(m, at), n.exact ? 'exact' : 'inferred', rule, via);
    this.setRole(m.id, 'message-listener');
  }

  private setRole(id: string, role: string, framework?: string, description?: string) {
    const n = this.node(id);
    if (!n) return;
    n.detail = { ...n.detail, role: n.detail?.role === 'route' ? 'route' : role, ...(framework ? { framework } : {}), ...(description && !n.detail?.description ? { description } : {}) };
  }

  private methodSecurity(id: string, x: Ann, span: Span, where = '') {
    const arg = annotationArg(x.node, ['value']);
    const vals = arg ? (arg.type === 'element_value_array_initializer' ? named(arg) : [arg]).map((v) => stringValue(v) ?? v.text) : [];
    const rule = x.name === 'PermitAll' ? 'permitAll' : x.name === 'DenyAll' ? 'denyAll' : x.name === 'PreAuthorize' || x.name === 'PostAuthorize' ? vals.join(' ') : `roles ${vals.join(', ')}`;
    this.addSecurity(id, { rule, source: `@${x.name}${where ? ` ${where}` : ''}`, span, confidence: 'exact' });
    this.catalog.use(/^(RolesAllowed|PermitAll|DenyAll)$/.test(x.name) ? 'Jakarta Security' : 'Spring Security', 'security', span);
  }

  // ----- calls -----

  private chain(call: Node): { names: string[]; root: Node | null; calls: Node[] } {
    const calls: Node[] = [];
    let cur: Node | null = call;
    while (cur?.type === 'method_invocation') {
      calls.unshift(cur);
      cur = field(cur, 'object');
    }
    let up: Node | null = call;
    while (up?.parent?.type === 'method_invocation' && field(up.parent, 'object')?.id === up.id) {
      up = up.parent;
      calls.push(up);
    }
    return { names: calls.map((c) => field(c, 'name')?.text ?? ''), root: cur, calls };
  }

  private rootClass(root: Node | null, m: JMethod): string | null {
    if (!root) return null;
    if (root.type === 'object_creation_expression') return lastSegment(field(root, 'type')?.text.replace(/<.*$/, '') ?? '');
    let v: ReturnType<JavaAnalysis['valueOf']> = null;
    try {
      v = this.a.valueOf(root, m);
    } catch {
      v = null;
    }
    if (v?.k === 'ext') return lastSegment(v.fqn.replace(/\.Builder$/, ''));
    if (v?.k === 'inst' || v?.k === 'static') return v.t.name;
    if (root.type === 'identifier' && /^[A-Z]/.test(root.text)) return root.text;
    return null;
  }

  private calls(m: JMethod, listeners: JMethod[]) {
    const body = m.kind === 'init' ? null : m.body;
    if (!body) return;
    for (const c of body.descendantsOfType(['method_invocation', 'object_creation_expression'])) {
      if (!c) continue;
      try {
        if (c.type === 'object_creation_expression') this.creation(m, c);
        else this.invocation(m, c, listeners);
      } catch {
        // A construct the catalog does not understand is not a relationship.
      }
    }
  }

  private creation(m: JMethod, c: Node) {
    const type = lastSegment(field(c, 'type')?.text.replace(/<.*$/, '') ?? '');
    const args = named(field(c, 'arguments'));
    const http = /^Http(Get|Post|Put|Delete|Patch|Head|Options)$/.exec(type);
    if (http) return this.httpFact(m, c, http[1].toUpperCase(), this.str(args[0] ?? null, m), `new ${type}(…)`);
    if (type === 'ProcessBuilder') {
      const list = args.length === 1 && args[0].type === 'method_invocation' ? named(field(args[0], 'arguments')) : args;
      const argv = list.map((a) => this.str(a, m)?.value ?? '{}');
      if (argv.some((x) => x !== '{}')) {
        this.counts.process++;
        this.catalog.link({ kind: 'process', fromId: m.id, argv, span: this.span(m, c), via: 'new ProcessBuilder(…)', language: 'java' });
      }
    }
    if (/^BCryptPasswordEncoder|Argon2PasswordEncoder|Pbkdf2PasswordEncoder|SCryptPasswordEncoder$/.test(type)) this.catalog.use('Spring Security', 'security', this.span(m, c));
  }

  private invocation(m: JMethod, c: Node, listeners: JMethod[]) {
    const name = field(c, 'name')?.text ?? '';
    const obj = field(c, 'object');
    const args = named(field(c, 'arguments'));
    if (!obj) return;
    // Inherited Spring Data CRUD methods (save, findById, deleteAll…) on a project repository.
    let recv: ReturnType<JavaAnalysis['valueOf']> = null;
    if (obj.type !== 'method_invocation') {
      try {
        recv = this.a.valueOf(obj, m);
      } catch {
        recv = null;
      }
    }
    if (recv?.k === 'inst') {
      const table = this.repoTable.get(recv.t) ?? [...this.repoTable.entries()].find(([r]) => this.a.isSubtype(recv.t, r.name))?.[1];
      if (table && !this.declares(recv.t, name)) {
        const kind = WRITE_NAME.test(name) ? 'writes' : READ_NAME.test(name) ? 'reads' : null;
        if (kind) this.catalog.edge(m.id, table, kind, this.span(m, c), 'inferred', 'spring-data-crud', `${obj.text}.${name}()`);
      }
      return;
    }
    const ch = this.chain(c);
    const cls = recv?.k === 'ext' ? lastSegment(recv.fqn) : this.rootClass(ch.root, m);
    if (!cls) return;
    if (JDBC_CLASS.test(cls) && JDBC_METHOD.test(name)) {
      const s = this.str(args[0] ?? null, m);
      if (!s || (!looksLikeSql(s.value) && !/^create(Query|SelectionQuery|MutationQuery)$/.test(name))) return;
      this.counts.sql++;
      const jpql = /^create(Query|SelectionQuery|MutationQuery)$/.test(name) && cls !== 'DSLContext';
      for (const tb of analyzeSql(s.value).tables) {
        const id = jpql ? this.entityByName.get(tb.name) || null : this.catalog.table(tb.name);
        if (!id) continue;
        if (!jpql && !this.tableHome.has(id)) this.tableHome.set(id, { path: m.type.file.path, mongo: false });
        this.catalog.edge(m.id, id, tb.write ? 'writes' : 'reads', this.span(m, c), s.exact ? 'exact' : 'inferred', jpql ? 'jpql' : 'jdbc-sql', `${cls}.${name}("${tb.verb} … ${tb.name} …")`);
      }
      this.catalog.use(cls === 'EntityManager' || cls === 'Session' ? 'JPA' : cls === 'DSLContext' ? 'jOOQ' : 'JDBC', 'data', this.span(m, c));
      return;
    }
    if (/^(KafkaTemplate|ReactiveKafkaProducerTemplate|KafkaProducer|Producer)$/.test(cls) && name === 'send') {
      const first = args[0];
      const topic = first?.type === 'object_creation_expression' ? this.str(named(field(first, 'arguments'))[0] ?? null, m) : this.str(first ?? null, m);
      if (topic) this.send(m, c, this.catalog.topic(topic.value, 'Kafka'), topic, 'kafka-template', `${cls}.send("${topic.value}", …)`);
      this.catalog.use(cls.startsWith('Kafka') && cls !== 'KafkaProducer' ? 'Spring Kafka' : 'Kafka client', 'messaging', this.span(m, c));
      return;
    }
    if (/^(RabbitTemplate|AmqpTemplate|RabbitMessagingTemplate|RabbitOperations)$/.test(cls) && /^(convertAndSend|send|convertSendAndReceive|sendAndReceive)$/.test(name)) {
      const strs = args.map((a) => (a.type === 'string_literal' || a.type === 'identifier' || a.type === 'field_access' ? this.str(a, m) : null));
      const three = args.length >= 3;
      const key = three ? strs[1] : strs[0];
      const exchange = three ? strs[0] : null;
      if (exchange && exchange.value) this.send(m, c, this.catalog.topic(exchange.value, 'RabbitMQ exchange'), exchange, 'rabbit-template', `${cls}.${name}("${exchange.value}", "${key?.value ?? '…'}", …)`);
      else if (key) this.send(m, c, this.catalog.queue(key.value, 'RabbitMQ'), key, 'rabbit-template', `${cls}.${name}("${key.value}", …)`);
      this.catalog.use('Spring AMQP', 'messaging', this.span(m, c));
      return;
    }
    if (/^(JmsTemplate|JmsMessagingTemplate)$/.test(cls) && /^(convertAndSend|send)$/.test(name)) {
      const d = args.length >= 2 ? this.str(args[0], m) : null;
      if (d) this.send(m, c, this.catalog.queue(d.value, 'JMS'), d, 'jms-template', `${cls}.${name}("${d.value}", …)`);
      this.catalog.use('Spring JMS', 'messaging', this.span(m, c));
      return;
    }
    if (cls === 'StreamBridge' && name === 'send') {
      const b = this.str(args[0] ?? null, m);
      if (!b) return;
      const dest = this.config.get(`spring.cloud.stream.bindings.${b.value}.destination`);
      const topic = dest ? (this.config.resolve(dest.value)?.value ?? dest.value) : b.value;
      this.send(m, c, this.catalog.topic(topic, 'Message broker'), { value: topic, exact: false }, 'spring-cloud-stream', `StreamBridge.send("${b.value}", …)`);
      this.catalog.use('Spring Cloud Stream', 'messaging', this.span(m, c));
      return;
    }
    if (/^(SqsTemplate|QueueMessagingTemplate)$/.test(cls) && /^(send|convertAndSend)$/.test(name)) {
      const q = this.str(args[0] ?? null, m);
      if (q) this.send(m, c, this.catalog.queue(q.value, 'Amazon SQS'), q, 'sqs-template', `${cls}.${name}("${q.value}", …)`);
      return;
    }
    if (/^(RedisTemplate|StringRedisTemplate|ReactiveRedisTemplate|Jedis|JedisPool|RedissonClient|RedisClient|StatefulRedisConnection)$/.test(cls)) {
      const verbs = ch.names.slice(ch.names.indexOf(name));
      const last = verbs[verbs.length - 1] ?? name;
      const write = /^(set|put|delete|del|expire|increment|decrement|incr|decr|leftPush|rightPush|add|remove|hset|lpush|rpush|sadd|zadd|publish|convertAndSend|getAndSet)/i.test(last);
      if (ch.calls[ch.calls.length - 1] !== c && ch.calls.indexOf(c) !== 0) return;
      this.catalog.edge(m.id, this.catalog.cache('redis', 'Redis'), write ? 'writes' : 'reads', this.span(m, c), 'exact', 'redis-client', `${cls}…${last}()`);
      this.catalog.use(cls.includes('Template') ? 'Spring Data Redis' : 'Redis client', 'cache', this.span(m, c));
      return;
    }
    if (cls === 'RestTemplate' || cls === 'RestOperations' || cls === 'TestRestTemplate') {
      if (!(name in REST_TEMPLATE)) return;
      let verb = REST_TEMPLATE[name];
      if (verb === null) verb = /HttpMethod\.(\w+)/.exec(args[1]?.text ?? '')?.[1] ?? null;
      this.httpFact(m, c, verb, this.str(args[0] ?? null, m), `RestTemplate.${name}(…)`);
      this.catalog.use('RestTemplate', 'http-client', this.span(m, c));
      return;
    }
    if (/^(WebClient|RestClient)$/.test(cls) && name === 'uri' && ch.calls.indexOf(c) >= 0) {
      const verbAt = ch.names.find((n) => VERBS.has(n));
      const methodCall = ch.calls.find((x) => field(x, 'name')?.text === 'method');
      const verb = verbAt?.toUpperCase() ?? /HttpMethod\.(\w+)/.exec(named(field(methodCall ?? c, 'arguments'))[0]?.text ?? '')?.[1] ?? null;
      const baseCall = ch.calls.find((x) => field(x, 'name')?.text === 'baseUrl');
      const base = baseCall ? this.str(named(field(baseCall, 'arguments'))[0] ?? null, m) : null;
      const u = this.str(args[0] ?? null, m);
      const url = u && /^[a-z][a-z0-9+.-]*:\/\//i.test(u.value) ? u : u ? { value: base ? joinUrl(base.value, u.value) : `{}${joinUrl('', u.value)}`, exact: !!base?.exact && u.exact } : null;
      this.httpFact(m, c, verb, url, `${cls}.${verbAt ?? 'method'}().uri(…)`);
      this.catalog.use(cls, 'http-client', this.span(m, c));
      return;
    }
    if ((cls === 'HttpRequest' && (name === 'newBuilder' || name === 'uri') && args[0]) || (cls === 'Builder' && name === 'url' && args[0])) {
      const verbAt = ch.names.find((n) => VERBS.has(n.toLowerCase()) || /^(GET|POST|PUT|DELETE|PATCH|HEAD)$/.test(n));
      this.httpFact(m, c, (verbAt ?? 'GET').toUpperCase(), this.str(args[0], m), cls === 'HttpRequest' ? 'java.net.http.HttpRequest' : 'OkHttp Request.Builder');
      this.catalog.use(cls === 'HttpRequest' ? 'java.net.http' : 'OkHttp', 'http-client', this.span(m, c));
      return;
    }
    if (cls === 'Runtime' && name === 'exec') {
      const a0 = args[0];
      const argv = a0?.type === 'array_creation_expression' ? named(a0.descendantsOfType('array_initializer')[0] ?? null).map((x) => this.str(x, m)?.value ?? '{}') : (this.str(a0 ?? null, m)?.value ?? '').split(/\s+/).filter(Boolean);
      if (argv.length) {
        this.counts.process++;
        this.catalog.link({ kind: 'process', fromId: m.id, argv, span: this.span(m, c), via: 'Runtime.exec(…)', language: 'java' });
      }
      return;
    }
    if ((cls === 'Jwts' && /^(builder|parser|parserBuilder)$/.test(name)) || (cls === 'JWT' && /^(create|require|decode)$/.test(name))) {
      this.catalog.edge(m.id, this.catalog.auth('JWT', 'JSON Web Tokens signed and verified in code', 'JWT'), 'requests', this.span(m, c), 'exact', 'jwt-library', `${cls}.${name}()`);
      this.catalog.use(cls === 'Jwts' ? 'JJWT' : 'java-jwt', 'security', this.span(m, c));
      return;
    }
    if (/^(ApplicationEventPublisher|ApplicationContext)$/.test(cls) && name === 'publishEvent') {
      const a0 = args[0];
      const evType = a0?.type === 'object_creation_expression' ? this.a.resolveType(field(a0, 'type'), this.a.ctxOf(m)) : null;
      if (evType?.k !== 'type') return;
      for (const l of listeners) {
        const p = l.params[0]?.type;
        const pt = p ? this.a.resolveType(p, this.a.ctxOf(l)) : null;
        if (pt?.k === 'type' && this.a.isSubtype(evType.t, pt.t.name)) this.a.edges.push({ fromId: m.id, toId: l.id, kind: 'calls', span: this.span(m, c), confidence: 'inferred', rule: 'spring-event', via: `publishEvent(new ${evType.t.name}(…)) → @EventListener ${l.label}` });
      }
      return;
    }
    if (/^(ChatClient|ChatModel|OpenAiChatModel|VertexAiGeminiChatModel|OllamaChatModel|AnthropicChatModel)$/.test(cls) && /^(prompt|call|stream)$/.test(name) && ch.calls[0] === c) {
      const provider = [...this.config.values.keys()].map((k) => /^spring\.ai\.(openai|azure|ollama|anthropic|vertex|bedrock|mistralai)\./.exec(k)?.[1]).find(Boolean);
      const label = provider ? ({ openai: 'OpenAI', azure: 'Azure OpenAI', ollama: 'Ollama', anthropic: 'Anthropic', vertex: 'Google Vertex AI', bedrock: 'Amazon Bedrock', mistralai: 'Mistral AI' } as Record<string, string>)[provider] : 'LLM provider';
      this.catalog.edge(m.id, this.catalog.service(label, `Large language model API (${label}) called through Spring AI`, 'Spring AI'), 'requests', this.span(m, c), provider ? 'exact' : 'inferred', 'spring-ai', `${cls}.${name}()`);
      this.catalog.use('Spring AI', 'ml', this.span(m, c));
    }
  }

  private send(m: JMethod, c: Node, resource: string, n: Str, rule: string, via: string) {
    this.counts.messaging++;
    this.catalog.edge(m.id, resource, 'sends', this.span(m, c), n.exact ? 'exact' : 'inferred', rule, via);
  }

  private declares(t: JType, name: string, seen = new Set<JType>()): boolean {
    if (seen.has(t)) return false;
    seen.add(t);
    if (t.methods.some((x) => x.name === name)) return true;
    return this.a.supers(t).some((s) => s.k === 'type' && this.declares(s.t, name, seen));
  }

  // ----- Spring Security -----

  private appRoot(p: string): string {
    const i = p.indexOf('src/main/');
    return i >= 0 ? p.slice(0, i) : '';
  }

  private security(types: JType[]) {
    const routes = this.a.nodes.filter((n) => n.kind === 'function' && n.detail?.route);
    for (const t of types) {
      for (const m of t.methods) {
        const isChain = /SecurityFilterChain|SecurityWebFilterChain/.test(m.ret?.text ?? '') || m.params.some((p) => /^(HttpSecurity|ServerHttpSecurity)$/.test(p.type?.text ?? ''));
        if (!isChain || !m.body) continue;
        const calls = m.body.descendantsOfType('method_invocation').filter((x): x is Node => !!x).sort((a, b) => (field(a, 'name')?.startIndex ?? 0) - (field(b, 'name')?.startIndex ?? 0));
        let pending: { patterns: string[]; method: string | null; at: Node }[] = [];
        const rules: { pattern: RegExp | null; text: string; method: string | null; rule: string; span: Span }[] = [];
        for (const c of calls) {
          const name = field(c, 'name')?.text ?? '';
          const args = named(field(c, 'arguments'));
          if (MATCHER.test(name)) {
            if (name === 'securityMatcher') continue;
            if (name === 'anyRequest' || name === 'anyExchange') pending.push({ patterns: ['/**'], method: null, at: c });
            else {
              const method = args.map((x) => /HttpMethod\.(\w+)/.exec(x.text)?.[1]).find(Boolean) ?? null;
              const pats = args.map((x) => this.str(x, m)?.value).filter((x): x is string => !!x && x.startsWith('/'));
              pending.push({ patterns: pats.length ? pats : ['/**'], method, at: c });
            }
          } else if (AUTHZ.test(name) && pending.length) {
            const rule = args.length ? `${name}(${args.map((x) => x.text).join(', ')})` : name;
            for (const p of pending) for (const pat of p.patterns) rules.push({ pattern: antRegex(pat), text: `${p.method ? `${p.method} ` : ''}${pat}`, method: p.method, rule, span: this.span(m, p.at) });
            pending = [];
          } else if (MECHANISMS[name]) {
            const [label, desc] = MECHANISMS[name];
            this.catalog.edge(m.id, this.catalog.auth(label, desc, 'Spring Security'), 'requests', this.span(m, c), 'exact', 'spring-security-dsl', `http.${name}(…)`);
          } else if (/^addFilter(Before|After|At)?$/.test(name) && args[0]) {
            let filter: ReturnType<JavaAnalysis['valueOf']> = null;
            try {
              filter = this.a.valueOf(args[0], m);
            } catch {
              filter = null;
            }
            const target = filter?.k === 'inst' ? filter.t.methods.find((x) => /^doFilter(Internal)?$/.test(x.name)) : null;
            if (target && filter?.k === 'inst') this.a.edges.push({ fromId: m.id, toId: target.id, kind: 'calls', span: this.span(m, c), confidence: 'inferred', rule: 'spring-security-filter', via: `http.${name}(${clipText(args[0].text)}) runs ${filter.t.name}.${target.name}` });
          }
        }
        if (rules.length) this.catalog.use('Spring Security', 'security', this.span(m, m.node));
        const root = this.appRoot(t.file.path);
        for (const r of routes) {
          if (!(r.span?.path ?? '').startsWith(root)) continue;
          const [verb, p] = (r.detail!.route ?? '').split(/\s+/, 2);
          const hit = rules.find((x) => (!x.method || x.method === verb || verb === 'ANY') && x.pattern?.test(p ?? ''));
          if (hit) this.addSecurity(r.id, { rule: hit.rule, source: `${hit.text} in ${t.name}.${m.name}`, span: hit.span, confidence: 'inferred' });
        }
      }
    }
  }

  // ----- routes -----

  private routes(types: JType[]) {
    for (const t of types) {
      const jaxrs = t.annotations.some((x) => x.name === 'Path');
      for (const m of t.methods) {
        const n = this.node(m.id);
        const r = n?.detail?.route;
        if (!n || !r) continue;
        const [verb, p] = r.split(/\s+/, 2);
        const prefix = this.config.servletPrefix(t.file.path);
        const reactive = /\b(Mono|Flux)</.test(m.ret?.text ?? '');
        n.detail = { ...n.detail, route: prefix ? `${verb} ${joinPath(prefix, p ?? '/')}` : r, framework: jaxrs ? 'JAX-RS' : reactive ? 'Spring WebFlux' : 'Spring MVC' };
        this.catalog.use(jaxrs ? 'JAX-RS' : reactive ? 'Spring WebFlux' : 'Spring MVC', 'web', n.span);
      }
    }
  }

  /** Tables of a Spring application are stored in its configured data sources, one per profile. */
  private storedIn() {
    for (const [table, home] of this.tableHome) {
      const dss = this.config.datasourcesFor(home.path).filter((d) => (d.technology === 'MongoDB') === home.mongo);
      for (const d of dss) {
        const conf: Confidence = dss.length === 1 ? 'exact' : 'inferred';
        this.catalog.edge(table, d.id, 'stored-in', d.span, conf, 'spring-datasource', `${d.via}${d.profile ? ` (profile ${d.profile})` : ''}`);
      }
    }
  }
}
