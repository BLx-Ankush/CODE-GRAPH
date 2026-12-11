// Configuration files that are not code but say what the code connects to: Spring Boot properties and YAML
// (per profile), docker-compose services, Prisma schemas and MyBatis mapper XML. They become configuration modules
// linked to the databases, brokers and services they declare, and their values resolve `${…}` placeholders and
// URLs for the language analyzers.
import path from 'node:path';
import { isMap, isScalar, isSeq, parseAllDocuments, type Document } from 'yaml';
import type { GraphNode, Span } from '../../types.js';
import { shortHash } from '../../util.js';
import type { FeatureGroups } from '../groups.js';
import { isTestPath } from '../../project/paths.js';
import { Catalog, tableKey } from './catalog.js';

export interface ConfigValue {
  key: string;
  value: string;
  path: string;
  line: number;
  profile: string | null;
}

export interface Datasource {
  id: string;
  technology: string;
  name: string | null;
  host: string | null;
  profile: string | null;
  span: Span;
  via: string;
}

export interface ComposeService {
  name: string;
  image: string | null;
  /** The build context, relative to the project root. */
  build: string | null;
  span: Span;
  resourceId: string | null;
  ports: number[];
}

export interface MyBatisStatement {
  id: string;
  kind: 'select' | 'insert' | 'update' | 'delete' | 'sql';
  sql: string;
  span: Span;
}

export const CONFIG_FEATURE = 'feature:@config';
const SPRING_FILE = /(^|\/)(application|bootstrap)(-([\w.-]+))?\.(properties|ya?ml)$/i;
const COMPOSE_FILE = /(^|\/)(docker-)?compose([.-][\w.-]+)?\.ya?ml$/i;
const PRISMA_FILE = /\.prisma$/i;
const MYBATIS_FILE = /\.xml$/i;
const TEST_PROFILE = /^(test|tests|it|integration-?test|junit|ci)$/i;

const JDBC: [RegExp, string][] = [
  [/^jdbc:postgresql:/i, 'PostgreSQL'], [/^jdbc:mysql:/i, 'MySQL'], [/^jdbc:mariadb:/i, 'MariaDB'], [/^jdbc:h2:/i, 'H2'], [/^jdbc:hsqldb:/i, 'HSQLDB'],
  [/^jdbc:sqlite:/i, 'SQLite'], [/^jdbc:oracle:/i, 'Oracle'], [/^jdbc:sqlserver:/i, 'SQL Server'], [/^jdbc:db2:/i, 'Db2'], [/^jdbc:derby:/i, 'Derby'],
  [/^r2dbc:postgresql:/i, 'PostgreSQL'], [/^r2dbc:mysql:/i, 'MySQL'], [/^r2dbc:h2:/i, 'H2'], [/^mongodb(\+srv)?:/i, 'MongoDB'],
  [/^postgres(ql)?(\+\w+)?:/i, 'PostgreSQL'], [/^mysql(\+\w+)?:/i, 'MySQL'], [/^sqlite(\+\w+)?:/i, 'SQLite'], [/^redis(s)?:/i, 'Redis'],
  [/^mssql(\+\w+)?:/i, 'SQL Server'], [/^oracle(\+\w+)?:/i, 'Oracle'],
];

/** Database product, host and database name in a JDBC, R2DBC, SQLAlchemy or driver URL. */
export function parseDbUrl(url: string): { technology: string; host: string | null; name: string | null } | null {
  const u = url.trim();
  const tech = JDBC.find(([re]) => re.test(u))?.[1];
  if (!tech) return null;
  if (/^jdbc:(h2|hsqldb):mem:/i.test(u)) return { technology: tech, host: null, name: /mem:([\w-]+)/i.exec(u)?.[1] ?? null };
  if (/^(jdbc:)?sqlite/i.test(u)) {
    const file = u.replace(/^jdbc:sqlite:|^sqlite(\+\w+)?:\/\/\/?/i, '');
    return { technology: tech, host: null, name: file || null };
  }
  if (/^jdbc:oracle:/i.test(u)) {
    const m = /@\/?\/?([^:/]+)(?::\d+)?[:/]([\w.]+)/.exec(u);
    return { technology: tech, host: m?.[1] ?? null, name: m?.[2] ?? null };
  }
  if (/^jdbc:sqlserver:/i.test(u)) return { technology: tech, host: /\/\/([^:;/]+)/.exec(u)?.[1] ?? null, name: /databaseName=([\w-]+)/i.exec(u)?.[1] ?? null };
  const m = /\/\/(?:[^@/]*@)?([^:/?,]+)(?::\d+)?(?:,[^/]*)?(?:\/([^?;]*))?/.exec(u);
  const name = m?.[2]?.split('/')[0] || null;
  return { technology: tech, host: m?.[1] ?? null, name };
}

const IMAGES: [RegExp, { type: 'database' | 'cache' | 'broker' | 'search' | 'auth' | 'storage' | 'proxy' | 'mail' | 'tool'; technology: string }][] = [
  [/(^|\/)(postgres|postgis|timescaledb|supabase\/postgres)/i, { type: 'database', technology: 'PostgreSQL' }],
  [/(^|\/)mysql/i, { type: 'database', technology: 'MySQL' }],
  [/(^|\/)mariadb/i, { type: 'database', technology: 'MariaDB' }],
  [/(^|\/)mongo(db)?(:|$|\/)/i, { type: 'database', technology: 'MongoDB' }],
  [/(^|\/)(mssql|mcr\.microsoft\.com\/mssql)/i, { type: 'database', technology: 'SQL Server' }],
  [/(^|\/)(oracle|gvenzl\/oracle)/i, { type: 'database', technology: 'Oracle' }],
  [/(^|\/)(cassandra|scylla)/i, { type: 'database', technology: 'Cassandra' }],
  [/(^|\/)(neo4j)/i, { type: 'database', technology: 'Neo4j' }],
  [/(^|\/)(redis|valkey|keydb)/i, { type: 'cache', technology: 'Redis' }],
  [/(^|\/)memcached/i, { type: 'cache', technology: 'Memcached' }],
  [/(^|\/)rabbitmq/i, { type: 'broker', technology: 'RabbitMQ' }],
  [/(^|\/)(cp-kafka|kafka|redpanda)/i, { type: 'broker', technology: 'Kafka' }],
  [/(^|\/)(activemq|artemis)/i, { type: 'broker', technology: 'ActiveMQ' }],
  [/(^|\/)nats/i, { type: 'broker', technology: 'NATS' }],
  [/(^|\/)(zookeeper|cp-zookeeper)/i, { type: 'tool', technology: 'ZooKeeper' }],
  [/(^|\/)(elasticsearch|opensearch)/i, { type: 'search', technology: 'Elasticsearch' }],
  [/(^|\/)keycloak/i, { type: 'auth', technology: 'Keycloak' }],
  [/(^|\/)(minio|localstack)/i, { type: 'storage', technology: 'Object storage' }],
  [/(^|\/)(nginx|traefik|caddy|haproxy|envoy)/i, { type: 'proxy', technology: 'Reverse proxy' }],
  [/(^|\/)(mailhog|mailpit|mailcatcher|maildev)/i, { type: 'mail', technology: 'Mail server' }],
  [/(^|\/)(adminer|pgadmin|phpmyadmin|mongo-express|kafka-ui|redis-commander|prometheus|grafana|jaeger|zipkin|openzipkin)/i, { type: 'tool', technology: 'Operations tool' }],
];

const lineOf = (text: string, offset: number) => {
  let n = 1;
  for (let i = 0; i < offset && i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
};

export class ProjectConfig {
  readonly values = new Map<string, ConfigValue[]>();
  readonly compose: ComposeService[] = [];
  readonly datasources: Datasource[] = [];
  readonly mybatis = new Map<string, MyBatisStatement[]>();
  /** Prisma model name → table id. */
  readonly prismaModels = new Map<string, string>();
  readonly catalog = new Catalog(null);
  readonly nodes: GraphNode[] = [];
  readonly notes: string[] = [];
  readonly reasons: string[] = [];
  private configFeatureUsed = false;

  constructor(
    private readonly files: Map<string, string>,
    private readonly groups: FeatureGroups,
    private readonly codePaths: string[],
  ) {}

  run(): this {
    // Compose services first: a datasource or Prisma schema pointing at one of them reuses its database node.
    const ordered = [...this.files.keys()].sort((a, b) => Number(!COMPOSE_FILE.test(a)) - Number(!COMPOSE_FILE.test(b)));
    for (const p of ordered) {
      const text = this.files.get(p)!;
      try {
        if (COMPOSE_FILE.test(p)) this.composeFile(p, text);
        else if (SPRING_FILE.test(p) && !isTestPath(p)) this.spring(p, text);
        else if (PRISMA_FILE.test(p)) this.prisma(p, text);
        else if (MYBATIS_FILE.test(p) && /<mapper\s+namespace=/.test(text)) this.mybatisFile(p, text);
      } catch (e: any) {
        this.reasons.push(`${p} could not be read as configuration: ${String(e?.message ?? e).slice(0, 160)}`);
      }
    }
    this.springResources();
    if (this.configFeatureUsed) this.nodes.unshift({ id: CONFIG_FEATURE, kind: 'feature', label: 'Configuration and schema', parentId: 'app', span: null, detail: { description: 'Configuration, deployment and database schema files that apply to the whole application.', role: 'configuration' } });
    return this;
  }

  // ----- lookups for the analyzers -----

  /** The value of a Spring property: the default profile first, else the only value. */
  get(key: string): ConfigValue | null {
    const vs = this.values.get(key);
    if (!vs?.length) return null;
    return vs.find((v) => v.profile === null) ?? (new Set(vs.map((v) => v.value)).size === 1 ? vs[0] : null);
  }

  /** `${a.b:default}` placeholders resolved against Spring properties; `exact` when every placeholder had one value. */
  resolve(text: string, depth = 0): { value: string; exact: boolean } | null {
    if (!text.includes('${')) return { value: text, exact: true };
    if (depth > 8) return null;
    let exact = true;
    let failed = false;
    const value = text.replace(/\$\{([^}:]+)(?::([^}]*))?\}/g, (_m, key: string, def: string | undefined) => {
      const v = this.get(key.trim());
      if (v) {
        if ((this.values.get(key.trim())?.length ?? 0) > 1) exact = false;
        const inner = this.resolve(v.value, depth + 1);
        if (!inner) failed = true;
        else if (!inner.exact) exact = false;
        return inner?.value ?? '';
      }
      if (def !== undefined) {
        exact = false;
        return def;
      }
      failed = true;
      return '';
    });
    return failed ? null : { value, exact };
  }

  /** The compose service a host name refers to, if the project's compose files define it. */
  composeService(host: string | null): ComposeService | null {
    if (!host) return null;
    return this.compose.find((s) => s.name === host) ?? null;
  }

  /** One database node per data store, shared by every analyzer that finds a connection to it. */
  databaseFor(technology: string, host: string | null, name: string | null, scope: string): string {
    const svc = this.composeService(host);
    if (svc?.resourceId) return svc.resourceId;
    // localhost in a URL is usually the port a compose service publishes; one service of that product is that database.
    if (!host || /^(localhost|127\.0\.0\.1)$/.test(host)) {
      const same = this.compose.filter((s) => s.resourceId?.startsWith('res:database:') && this.catalog.nodes.get(s.resourceId)?.detail?.technology === technology);
      if (same.length === 1 && host) return same[0].resourceId!;
    }
    const label = name ? `${name} (${technology})` : `${technology} database`;
    const key = `${technology.toLowerCase().replace(/\s+/g, '-')}/${host && !/^(localhost|127\.0\.0\.1)$/.test(host) ? `${host}/` : ''}${name ?? scope}`;
    return this.catalog.database(key, label, technology, `${technology} database${name ? ` ${name}` : ''}${host ? ` on ${host}` : ''}`);
  }

  /** Feature for a configuration file: the feature of the code beside it, or the application-wide group. */
  featureFor(p: string): string {
    const dir = p.split('/').slice(0, -1);
    let best = -1;
    let names = new Set<string>();
    for (const c of this.codePaths) {
      const parts = c.split('/');
      let i = 0;
      while (i < dir.length && i < parts.length - 1 && dir[i] === parts[i]) i++;
      if (i > best) {
        best = i;
        names = new Set([this.groups.nameFor(c).name]);
      } else if (i === best) names.add(this.groups.nameFor(c).name);
    }
    if (best > 0 && names.size === 1) return this.groups.featureFor(this.codePaths.find((c) => this.groups.nameFor(c).name === [...names][0])!);
    this.configFeatureUsed = true;
    return CONFIG_FEATURE;
  }

  private moduleNode(p: string, role: string, description: string, framework?: string) {
    const text = this.files.get(p) ?? '';
    const id = `module:${p}`;
    if (this.nodes.some((n) => n.id === id)) return id;
    this.nodes.push({
      id,
      kind: 'module',
      label: this.groups.moduleLabel(p) ?? path.posix.basename(p),
      parentId: this.featureFor(p),
      span: { path: p, startLine: 1, endLine: text.split('\n').length },
      detail: { path: p, role, description: this.groups.moduleDescription(p) ?? description, ...(framework ? { framework } : {}), contentHash: shortHash(text) },
    });
    return id;
  }

  // ----- Spring Boot -----

  private spring(p: string, text: string) {
    const m = SPRING_FILE.exec(p)!;
    const fileProfile = m[4] ?? null;
    if (/\.properties$/i.test(p)) {
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        let line = lines[i];
        const start = i;
        while (/\\$/.test(line) && i + 1 < lines.length) line = line.slice(0, -1) + lines[++i].trimStart();
        if (/^\s*([#!]|$)/.test(line)) continue;
        const kv = /^\s*([^=:\s]+)\s*[=:\s]\s*(.*)$/.exec(line);
        if (kv) this.put({ key: kv[1], value: kv[2].trim(), path: p, line: start + 1, profile: fileProfile });
      }
    } else {
      for (const doc of parseAllDocuments(text) as Document.Parsed[]) {
        if (doc.errors.length) throw new Error(doc.errors[0].message);
        const flat: ConfigValue[] = [];
        const walk = (node: unknown, prefix: string) => {
          if (isMap(node)) {
            for (const pair of node.items) {
              const k = isScalar(pair.key) ? String(pair.key.value) : null;
              if (k === null) continue;
              const key = prefix ? `${prefix}.${k}` : k;
              if (isScalar(pair.value)) flat.push({ key, value: pair.value.value === null ? '' : String(pair.value.value), path: p, line: lineOf(text, (pair.key as { range?: number[] }).range?.[0] ?? 0), profile: fileProfile });
              else walk(pair.value, key);
            }
          } else if (isSeq(node)) {
            node.items.forEach((item, i) => {
              if (isScalar(item)) flat.push({ key: `${prefix}[${i}]`, value: String(item.value), path: p, line: lineOf(text, item.range?.[0] ?? 0), profile: fileProfile });
              else walk(item, `${prefix}[${i}]`);
            });
          }
        };
        walk(doc.contents, '');
        const docProfile = flat.find((v) => v.key === 'spring.config.activate.on-profile' || v.key === 'spring.profiles')?.value ?? null;
        for (const v of flat) this.put({ ...v, profile: docProfile ?? v.profile });
      }
    }
    this.moduleNode(p, 'config', fileProfile ? `Spring Boot configuration for profile ${fileProfile}` : 'Spring Boot configuration', 'Spring Boot');
    this.catalog.use('Spring Boot', 'platform', { path: p, startLine: 1, endLine: 1 });
  }

  private put(v: ConfigValue) {
    (this.values.get(v.key) ?? this.values.set(v.key, []).get(v.key)!).push(v);
  }

  private springResources() {
    const spans = (v: ConfigValue): Span => ({ path: v.path, startLine: v.line, endLine: v.line });
    const scopeOf = (p: string) => {
      const i = p.indexOf('src/main/resources');
      return i >= 0 ? p.slice(0, i).replace(/\/$/, '') : path.posix.dirname(p);
    };
    for (const key of ['spring.datasource.url', 'spring.r2dbc.url', 'spring.datasource.jdbc-url', 'spring.data.mongodb.uri']) {
      for (const v of this.values.get(key) ?? []) {
        if (v.profile && TEST_PROFILE.test(v.profile)) continue;
        const resolved = this.resolve(v.value) ?? { value: v.value, exact: false };
        const db = parseDbUrl(resolved.value);
        if (!db) continue;
        const name = db.name ?? this.resolve(this.get('spring.data.mongodb.database')?.value ?? '')?.value ?? null;
        const id = this.databaseFor(db.technology, db.host, name || null, scopeOf(v.path));
        this.datasources.push({ id, technology: db.technology, name, host: db.host, profile: v.profile, span: spans(v), via: key });
        const viaCompose = id.startsWith('res:database:compose/') && !!db.host && /^(localhost|127\.0\.0\.1)$/.test(db.host);
        this.catalog.edge(`module:${v.path}`, id, 'configures', spans(v), resolved.exact && !viaCompose ? 'exact' : 'inferred', 'spring-datasource', `${key}${v.profile ? ` (profile ${v.profile})` : ''}`);
        this.catalog.use(db.technology, 'data', spans(v));
      }
    }
    // Spring Boot starts an embedded database when none is configured and one is on the classpath.
    const defaults = [...new Set([...this.values.values()].flat().filter((v) => v.profile === null).map((v) => v.path))];
    for (const cfg of defaults) {
      const scope = scopeOf(cfg);
      if (this.datasources.some((d) => d.profile === null && this.sameApp(d.span.path, `${scope}/x`))) continue;
      const build = [...this.files.entries()].find(([bp]) => /(^|\/)(pom\.xml|build\.gradle(\.kts)?)$/.test(bp) && path.posix.dirname(bp) === (scope || '.'));
      const embedded = build && ([['com.h2database', 'H2'], ['org.hsqldb', 'HSQLDB'], ['org.apache.derby', 'Derby']] as const).find(([g]) => build[1].includes(g));
      if (!embedded || !/spring-boot-starter-(data-jpa|jdbc|data-jdbc)/.test(build[1])) continue;
      const id = this.catalog.database(`embedded/${scope || 'app'}`, `Embedded ${embedded[1]}`, embedded[1], `In-memory ${embedded[1]} database Spring Boot starts when no spring.datasource.url is set`);
      const span: Span = { path: cfg, startLine: 1, endLine: 1 };
      this.datasources.push({ id, technology: embedded[1], name: null, host: null, profile: null, span, via: `${embedded[0]} in ${build[0]}` });
      this.catalog.edge(`module:${cfg}`, id, 'configures', span, 'inferred', 'spring-boot-embedded-database', `no spring.datasource.url; ${embedded[0]} on the classpath (${build[0]})`);
      this.catalog.use(embedded[1], 'data', span);
    }
    const simple: [string[], (v: ConfigValue) => string | null][] = [
      [['spring.data.redis.host', 'spring.redis.host', 'spring.data.redis.url', 'spring.redis.url'], () => this.catalog.cache('redis', 'Redis')],
      [['spring.kafka.bootstrap-servers', 'spring.cloud.stream.kafka.binder.brokers'], () => this.catalog.service('Kafka', 'Kafka message broker', 'Kafka')],
      [['spring.rabbitmq.host', 'spring.rabbitmq.addresses'], () => this.catalog.service('RabbitMQ', 'RabbitMQ message broker', 'RabbitMQ')],
      [['spring.elasticsearch.uris', 'spring.data.elasticsearch.cluster-nodes'], () => this.catalog.service('Elasticsearch', 'Search cluster', 'Elasticsearch')],
      [['eureka.client.service-url.defaultZone', 'eureka.client.serviceUrl.defaultZone'], () => this.catalog.service('Eureka', 'Service registry (Spring Cloud Netflix Eureka)', 'Eureka')],
      [['spring.cloud.config.uri', 'spring.config.import'], (v) => (/configserver/.test(v.value) || v.key === 'spring.cloud.config.uri' ? this.catalog.service('Config server', 'Spring Cloud Config server', 'Spring Cloud Config') : null)],
      [['spring.mail.host'], () => this.catalog.service('Mail server', 'SMTP mail server', 'SMTP')],
    ];
    for (const [keys, make] of simple) {
      for (const k of keys) for (const v of this.values.get(k) ?? []) {
        const id = make(v);
        if (id) this.catalog.edge(`module:${v.path}`, id, 'configures', spans(v), 'exact', 'spring-property', `${k}${v.profile ? ` (profile ${v.profile})` : ''}`);
      }
    }
    for (const [k, vs] of this.values) {
      const reg = /^spring\.security\.oauth2\.client\.registration\.([\w-]+)\.(client-id|provider)$/.exec(k);
      if (reg) for (const v of vs) this.catalog.edge(`module:${v.path}`, this.catalog.auth(`OAuth2 ${reg[1]}`, `OAuth 2.0 login provider ${reg[1]}`, 'OAuth 2.0'), 'configures', spans(v), 'exact', 'spring-oauth2-client', k);
      if (/^spring\.security\.oauth2\.resourceserver\.jwt\.(issuer-uri|jwk-set-uri)$/.test(k)) for (const v of vs) this.catalog.edge(`module:${v.path}`, this.catalog.auth('JWT issuer', `JWT bearer tokens issued by ${this.resolve(v.value)?.value ?? v.value}`, 'OAuth 2.0'), 'configures', spans(v), 'exact', 'spring-resource-server', k);
    }
  }

  /** `server.servlet.context-path` (plus `spring.mvc.servlet.path`) for the Spring application whose code is under `scope`. */
  servletPrefix(codePath: string): string {
    const parts: string[] = [];
    for (const key of ['server.servlet.context-path', 'spring.mvc.servlet.path', 'server.servlet.contextPath', 'spring.webflux.base-path']) {
      const vs = (this.values.get(key) ?? []).filter((v) => v.profile === null && this.sameApp(v.path, codePath));
      if (vs[0]) parts.push(this.resolve(vs[0].value)?.value ?? '');
    }
    return parts.filter((x) => x && x !== '/').join('');
  }

  /** The data sources of the Spring application whose code is at `codePath`, one per configured profile. */
  datasourcesFor(codePath: string): Datasource[] {
    return this.datasources.filter((d) => this.sameApp(d.span.path, codePath));
  }

  private sameApp(configPath: string, codePath: string): boolean {
    const i = configPath.indexOf('src/main/resources');
    const root = i >= 0 ? configPath.slice(0, i) : path.posix.dirname(configPath) + '/';
    return root === '/' || root === './' || codePath.startsWith(root) || root === '';
  }

  // ----- docker-compose -----

  private composeFile(p: string, text: string) {
    const docs = parseAllDocuments(text) as Document.Parsed[];
    const doc = docs[0];
    if (!doc || doc.errors.length) throw new Error(doc?.errors[0]?.message ?? 'empty');
    const root = doc.contents;
    if (!isMap(root)) return;
    const services = root.items.find((i) => isScalar(i.key) && i.key.value === 'services')?.value;
    if (!isMap(services)) return;
    const mod = this.moduleNode(p, 'deployment', 'Docker Compose services', 'Docker Compose');
    this.catalog.use('Docker Compose', 'platform', { path: p, startLine: 1, endLine: 1 });
    const dir = path.posix.dirname(p) === '.' ? '' : path.posix.dirname(p);
    for (const item of services.items) {
      if (!isScalar(item.key) || !isMap(item.value)) continue;
      const name = String(item.key.value);
      const get = (k: string) => (item.value as typeof services).items.find((i) => isScalar(i.key) && i.key.value === k)?.value;
      const image = get('image');
      const build = get('build');
      const imageName = isScalar(image) ? String(image.value) : null;
      const ctx = isScalar(build) ? String(build.value) : isMap(build) ? (() => { const c = build.items.find((i) => isScalar(i.key) && i.key.value === 'context')?.value; return isScalar(c) ? String(c.value) : null; })() : null;
      const ports: number[] = [];
      const portsNode = get('ports');
      if (isSeq(portsNode)) for (const x of portsNode.items) if (isScalar(x)) { const m = /(\d+)(?:\/\w+)?["']?$/.exec(String(x.value)); if (m) ports.push(Number(m[1])); }
      const span: Span = { path: p, startLine: lineOf(text, (item.key as { range?: number[] }).range?.[0] ?? 0), endLine: lineOf(text, (item.key as { range?: number[] }).range?.[0] ?? 0) };
      const known = imageName ? IMAGES.find(([re]) => re.test(imageName))?.[1] : undefined;
      let resourceId: string | null = null;
      if (ctx) resourceId = this.catalog.service(name, `Service built from ${path.posix.normalize(path.posix.join(dir || '.', ctx))}`, 'Docker');
      else if (known?.type === 'database') {
        const env = get('environment');
        const envVal = (k: string): string | null => {
          if (isMap(env)) { const v = env.items.find((i) => isScalar(i.key) && i.key.value === k)?.value; return isScalar(v) ? String(v.value) : null; }
          if (isSeq(env)) for (const x of env.items) if (isScalar(x)) { const m = new RegExp(`^${k}=(.*)$`).exec(String(x.value)); if (m) return m[1]; }
          return null;
        };
        const db = envVal('POSTGRES_DB') ?? envVal('MYSQL_DATABASE') ?? envVal('MARIADB_DATABASE') ?? envVal('MONGO_INITDB_DATABASE');
        resourceId = this.catalog.database(`compose/${name}`, `${db ?? name} (${known.technology})`, known.technology, `${known.technology} database${db ? ` ${db}` : ''} (compose service ${name})`);
      } else if (known?.type === 'cache') resourceId = this.catalog.cache(name, known.technology);
      else if (known?.type === 'auth') resourceId = this.catalog.auth(name, `${known.technology} identity provider (compose service ${name})`, known.technology);
      else if (known) resourceId = this.catalog.service(name, `${known.technology} (compose service ${name}${imageName ? `, image ${imageName}` : ''})`, known.technology);
      else if (imageName) resourceId = this.catalog.service(name, `Container image ${imageName}`, 'Docker');
      this.compose.push({ name, image: imageName, build: ctx ? path.posix.normalize(path.posix.join(dir || '.', ctx)).replace(/^\.\/?/, '') : null, span, resourceId, ports });
      if (resourceId) this.catalog.edge(mod, resourceId, 'configures', span, 'exact', 'compose-service', `services.${name}${imageName ? ` (image ${imageName})` : ''}`);
      if (known) this.catalog.use(known.technology, known.type === 'database' ? 'data' : known.type === 'broker' ? 'messaging' : known.type === 'cache' ? 'cache' : known.type === 'auth' ? 'security' : 'platform', span);
    }
  }

  // ----- Prisma -----

  private prisma(p: string, text: string) {
    const mod = this.moduleNode(p, 'schema', 'Prisma schema: data models and their tables', 'Prisma');
    this.catalog.use('Prisma', 'data', { path: p, startLine: 1, endLine: 1 });
    const provider = /datasource\s+\w+\s*\{[^}]*provider\s*=\s*"(\w+)"/.exec(text)?.[1];
    const tech = provider ? ({ postgresql: 'PostgreSQL', mysql: 'MySQL', sqlite: 'SQLite', sqlserver: 'SQL Server', mongodb: 'MongoDB', cockroachdb: 'CockroachDB' } as Record<string, string>)[provider] : undefined;
    for (const m of text.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
      const name = m[1];
      const mapped = /@@map\(\s*"([^"]+)"\s*\)/.exec(m[2])?.[1];
      const line = lineOf(text, m.index ?? 0);
      const table = this.catalog.table(mapped ?? name, tech, tech === 'MongoDB' ? 'collection' : 'table');
      this.prismaModels.set(name, table);
      this.catalog.edge(mod, table, 'maps', { path: p, startLine: line, endLine: line }, 'exact', 'prisma-model', mapped ? `model ${name} @@map("${mapped}")` : `model ${name}`);
    }
    if (tech) {
      const ds = /datasource\s+\w+\s*\{[^}]*\}/.exec(text);
      const line = ds ? lineOf(text, ds.index) : 1;
      const literal = /url\s*=\s*"([^"]+)"/.exec(ds?.[0] ?? '')?.[1];
      const parsed = literal ? parseDbUrl(literal) : null;
      const only = this.compose.filter((s) => s.resourceId?.startsWith('res:database:') && this.catalog.nodes.get(s.resourceId)?.detail?.technology === tech);
      let db: string;
      let conf: 'exact' | 'inferred' = 'exact';
      let via = `datasource provider = "${provider}"`;
      if (parsed) db = this.databaseFor(parsed.technology, parsed.host, parsed.name, path.posix.dirname(p));
      else if (only.length === 1) {
        db = only[0].resourceId!;
        conf = 'inferred';
        via = `${via}; the URL comes from the environment, and ${only[0].span.path} has one ${tech} service (${only[0].name})`;
      } else db = this.databaseFor(tech, null, null, path.posix.dirname(p));
      this.catalog.edge(mod, db, 'configures', { path: p, startLine: line, endLine: line }, conf, 'prisma-datasource', via);
      for (const t of this.prismaModels.values()) this.catalog.edge(t, db, 'stored-in', { path: p, startLine: line, endLine: line }, conf, 'prisma-datasource');
    }
  }

  // ----- MyBatis -----

  private mybatisFile(p: string, text: string) {
    const ns = /<mapper\s+namespace="([^"]+)"/.exec(text)?.[1];
    if (!ns) return;
    const list: MyBatisStatement[] = [];
    const fragments = new Map<string, string>();
    for (const m of text.matchAll(/<sql\s+id="([^"]+)"[^>]*>([\s\S]*?)<\/sql>/g)) fragments.set(m[1], m[2]);
    for (const m of text.matchAll(/<(select|insert|update|delete)\s+[^>]*?id="([^"]+)"[^>]*>([\s\S]*?)<\/\1>/g)) {
      const line = lineOf(text, m.index ?? 0);
      const sql = m[3].replace(/<include\s+refid="([^"]+)"\s*\/>/g, (_x, ref: string) => fragments.get(ref) ?? ' ');
      list.push({ id: m[2], kind: m[1] as MyBatisStatement['kind'], sql, span: { path: p, startLine: line, endLine: lineOf(text, (m.index ?? 0) + m[0].length) } });
    }
    this.mybatis.set(ns, list);
    this.catalog.use('MyBatis', 'data', { path: p, startLine: 1, endLine: 1 }, 'java');
  }
}

export { tableKey };
