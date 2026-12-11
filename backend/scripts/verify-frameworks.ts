// Ground truth for the framework catalog and the links between languages: a polyglot shop with a Spring Boot
// orders service, a FastAPI billing service with ML scripts, an Express/TypeScript web app with Prisma, a SQL schema
// and docker-compose. Every framework relationship and every cross-language link is listed with its rule and
// confidence; anything extra or missing fails. Run with --dump to print what the analysis found.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'codegraph-frameworks-'));
process.env.DATA_DIR = dataDir;
process.env.AI_MODE = 'recorded';
process.env.DEPS_INSTALL = 'off';
process.env.PYTHON_COMPILE = 'off';
const { buildApp } = await import('../src/app.js');
const { app } = await buildApp();
const DUMP = process.argv.includes('--dump');

const J = (p: string) => `orders-service/src/main/java/com/acme/orders/${p}`;
const FILES: Record<string, string> = {
  'docker-compose.yml': [
    'services:',
    '  db:',
    '    image: postgres:16',
    '    environment:',
    '      POSTGRES_DB: orders',
    '      POSTGRES_PASSWORD: compose-secret',
    '  kafka:',
    '    image: bitnami/kafka:3.7',
    '  billing:',
    '    build: ./billing',
    '    ports:',
    '      - "8000:8000"',
    '  orders-service:',
    '    build: ./orders-service',
    '  web:',
    '    build: ./web',
    '',
  ].join('\n'),
  'db/schema.sql': ['-- Orders placed by customers.', 'CREATE TABLE orders (', '  id BIGINT PRIMARY KEY,', '  total DECIMAL(10, 2)', ');', '', 'CREATE TABLE customers (id INT PRIMARY KEY, name TEXT);', ''].join('\n'),
  'orders-service/pom.xml': '<project><dependencies><dependency><artifactId>spring-boot-starter-data-jpa</artifactId></dependency></dependencies></project>\n',
  'orders-service/src/main/resources/application.yml': [
    'spring:',
    '  application:',
    '    name: orders-service',
    '  datasource:',
    '    url: jdbc:postgresql://db:5432/orders',
    '    username: app',
    '    password: s3cr3t-pass',
    '  kafka:',
    '    bootstrap-servers: kafka:9092',
    'app:',
    '  topic: order-events',
    '  billing-url: http://billing:8000',
    '---',
    'spring:',
    '  config:',
    '    activate:',
    '      on-profile: local',
    '  datasource:',
    '    url: jdbc:h2:mem:orders',
    '',
  ].join('\n'),
  [J('OrdersApplication.java')]: ['package com.acme.orders;', '', 'import org.springframework.boot.autoconfigure.SpringBootApplication;', '', '@SpringBootApplication', 'public class OrdersApplication {}', ''].join('\n'),
  [J('Order.java')]: [
    'package com.acme.orders;',
    '',
    'import jakarta.persistence.*;',
    'import java.util.Set;',
    '',
    '@Entity',
    '@Table(name = "orders")',
    'public class Order {',
    '  @Id private Long id;',
    '  private double total;',
    '  @ManyToMany',
    '  @JoinTable(name = "order_tags")',
    '  private Set<String> tags;',
    '  public Long getId() { return id; }',
    '}',
    '',
  ].join('\n'),
  [J('LineItem.java')]: ['package com.acme.orders;', '', 'import jakarta.persistence.*;', '', '@Entity', 'public class LineItem {', '  @Id private Long id;', '}', ''].join('\n'),
  [J('OrderRepository.java')]: [
    'package com.acme.orders;',
    '',
    'import java.util.List;',
    'import org.springframework.data.jpa.repository.JpaRepository;',
    'import org.springframework.data.jpa.repository.Query;',
    '',
    'public interface OrderRepository extends JpaRepository<Order, Long> {',
    '  List<Order> findByTotalGreaterThan(double min);',
    '  @Query("SELECT o FROM Order o WHERE o.total > :min")',
    '  List<Order> big(double min);',
    '}',
    '',
  ].join('\n'),
  [J('OrderService.java')]: [
    'package com.acme.orders;',
    '',
    'import org.springframework.beans.factory.annotation.Value;',
    'import org.springframework.cache.annotation.Cacheable;',
    'import org.springframework.jdbc.core.JdbcTemplate;',
    'import org.springframework.kafka.core.KafkaTemplate;',
    'import org.springframework.stereotype.Service;',
    'import org.springframework.web.client.RestTemplate;',
    '',
    '@Service',
    'public class OrderService {',
    '  private final OrderRepository repo;',
    '  private final KafkaTemplate<String, String> kafka;',
    '  private final JdbcTemplate jdbc;',
    '  private final RestTemplate rest;',
    '  @Value("${app.topic}") private String topic;',
    '  @Value("${app.billing-url}") private String billingUrl;',
    '',
    '  public OrderService(OrderRepository repo, KafkaTemplate<String, String> kafka, JdbcTemplate jdbc, RestTemplate rest) {',
    '    this.repo = repo;',
    '    this.kafka = kafka;',
    '    this.jdbc = jdbc;',
    '    this.rest = rest;',
    '  }',
    '',
    '  public Order place(Order o) {',
    '    Order saved = repo.save(o);',
    '    kafka.send(topic, "placed");',
    '    rest.postForObject(billingUrl + "/invoices/{id}", null, String.class, saved.getId());',
    '    return saved;',
    '  }',
    '',
    '  @Cacheable("orders")',
    '  public Order find(Long id) {',
    '    return repo.findById(id).orElse(null);',
    '  }',
    '',
    '  public int purge() {',
    '    return jdbc.update("DELETE FROM audit_log WHERE created < now()");',
    '  }',
    '',
    '  public void report() throws Exception {',
    '    new ProcessBuilder("python", "scripts/report.py").start();',
    '  }',
    '}',
    '',
  ].join('\n'),
  [J('OrderController.java')]: [
    'package com.acme.orders;',
    '',
    'import org.springframework.security.access.prepost.PreAuthorize;',
    'import org.springframework.web.bind.annotation.*;',
    '',
    '@RestController',
    '@RequestMapping("/api/orders")',
    'public class OrderController {',
    '  private final OrderService service;',
    '  public OrderController(OrderService service) { this.service = service; }',
    '',
    '  @GetMapping("/{id}")',
    '  public Order get(@PathVariable Long id) { return service.find(id); }',
    '',
    '  @PostMapping',
    '  public Order create(@RequestBody Order o) { return service.place(o); }',
    '',
    '  @PreAuthorize("hasRole(\'ADMIN\')")',
    '  @DeleteMapping("/{id}")',
    '  public void delete(@PathVariable Long id) { service.purge(); }',
    '}',
    '',
  ].join('\n'),
  [J('SecurityConfig.java')]: [
    'package com.acme.orders;',
    '',
    'import org.springframework.context.annotation.Bean;',
    'import org.springframework.context.annotation.Configuration;',
    'import org.springframework.http.HttpMethod;',
    'import org.springframework.security.config.annotation.web.builders.HttpSecurity;',
    'import org.springframework.security.config.annotation.web.configuration.EnableWebSecurity;',
    'import org.springframework.security.web.SecurityFilterChain;',
    '',
    '@Configuration',
    '@EnableWebSecurity',
    'public class SecurityConfig {',
    '  @Bean',
    '  public SecurityFilterChain chain(HttpSecurity http) throws Exception {',
    '    http.authorizeHttpRequests(a -> a.requestMatchers(HttpMethod.GET, "/api/orders/**").permitAll().anyRequest().authenticated())',
    '        .oauth2ResourceServer(o -> o.jwt(j -> {}));',
    '    return http.build();',
    '  }',
    '}',
    '',
  ].join('\n'),
  [J('BillingClient.java')]: [
    'package com.acme.orders;',
    '',
    'import org.springframework.cloud.openfeign.FeignClient;',
    'import org.springframework.web.bind.annotation.GetMapping;',
    'import org.springframework.web.bind.annotation.PathVariable;',
    '',
    '@FeignClient(name = "billing", url = "http://billing:8000")',
    'public interface BillingClient {',
    '  @GetMapping("/invoices/{id}")',
    '  String invoice(@PathVariable("id") Long id);',
    '}',
    '',
  ].join('\n'),
  'billing/app/__init__.py': '',
  'billing/app/main.py': ['from fastapi import FastAPI', 'from .api import router', '', 'app = FastAPI()', 'app.include_router(router)', ''].join('\n'),
  'billing/app/api.py': [
    'from fastapi import APIRouter, Depends',
    'from sqlmodel import Session, select',
    'from .models import Invoice',
    'from .deps import get_current_user, get_session',
    '',
    'router = APIRouter(prefix="/invoices")',
    '',
    '',
    '@router.post("/{order_id}")',
    'def create_invoice(order_id: int, session: Session = Depends(get_session), user=Depends(get_current_user)):',
    '    inv = Invoice(order_id=order_id)',
    '    session.add(inv)',
    '    return inv',
    '',
    '',
    '@router.get("/{order_id}")',
    'def read_invoice(order_id: int, session: Session = Depends(get_session)):',
    '    return session.exec(select(Invoice).where(Invoice.order_id == order_id)).first()',
    '',
  ].join('\n'),
  'billing/app/deps.py': [
    'from fastapi import Depends',
    'from fastapi.security import OAuth2PasswordBearer',
    '',
    'oauth2 = OAuth2PasswordBearer(tokenUrl="/token")',
    'API_KEY = "sk-test-1234567890abcdefghij"',
    '',
    '',
    'def get_session():',
    '    return None',
    '',
    '',
    'def get_current_user(token: str = Depends(oauth2)):',
    '    return token',
    '',
  ].join('\n'),
  'billing/app/models.py': ['from sqlmodel import SQLModel, Field', '', '', 'class Invoice(SQLModel, table=True):', '    id: int | None = Field(default=None, primary_key=True)', '    order_id: int', ''].join('\n'),
  'billing/app/events.py': ['from kafka import KafkaConsumer', '', '', 'def listen():', '    consumer = KafkaConsumer("order-events", bootstrap_servers="kafka:9092")', '    for message in consumer:', '        print(message)', ''].join('\n'),
  'billing/app/sync.py': ['import requests', '', '', 'def fetch_order(order_id):', '    return requests.get(f"http://orders-service/api/orders/{order_id}").json()', ''].join('\n'),
  'billing/ml/train.py': ['import pandas as pd', 'import torch', '', 'df = pd.read_csv("data/invoices.csv")', 'df.to_parquet("data/clean.parquet")', 'torch.save({}, "models/risk.pt")', ''].join('\n'),
  'billing/ml/score.py': ['import torch', '', 'model = torch.load("models/risk.pt")', ''].join('\n'),
  'scripts/report.py': ['import pandas as pd', '', 'frame = pd.read_parquet("data/clean.parquet")', 'print(frame)', ''].join('\n'),
  'web/package.json': JSON.stringify({ name: 'web', dependencies: { express: '4.0.0', axios: '1.0.0', '@prisma/client': '5.0.0' } }),
  'web/prisma/schema.prisma': ['datasource db {', '  provider = "postgresql"', '  url      = env("DATABASE_URL")', '}', '', 'model Customer {', '  id   Int    @id', '  name String', '  @@map("customers")', '}', ''].join('\n'),
  'web/src/api.ts': [
    "import axios from 'axios';",
    '',
    "const api = axios.create({ baseURL: '/api' });",
    '',
    'export async function getOrder(id: string) {',
    '  return api.get(`/orders/${id}`);',
    '}',
    '',
    'export async function invoice(id: number) {',
    "  return fetch(`/invoices/${id}`, { method: 'POST' });",
    '}',
    '',
  ].join('\n'),
  'web/src/auth.ts': ['export function requireAuth(req: unknown, res: unknown, next: () => void) {', '  next();', '}', ''].join('\n'),
  'web/src/server.ts': [
    "import express from 'express';",
    "import { PrismaClient } from '@prisma/client';",
    "import { requireAuth } from './auth';",
    '',
    'const prisma = new PrismaClient();',
    'const app = express();',
    'const admin = express.Router();',
    '',
    "admin.get('/customers', requireAuth, async (req: any, res: any) => {",
    '  res.json(await prisma.customer.findMany());',
    '});',
    '',
    "app.use('/admin', admin);",
    'app.listen(3000);',
    '',
  ].join('\n'),
  'web/src/jobs.ts': ["import { spawn } from 'child_process';", '', 'export function retrain() {', "  spawn('python', ['billing/ml/train.py']);", '}', ''].join('\n'),
};

const results: { name: string; ok: boolean; error?: string }[] = [];
async function step(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (e: any) {
    results.push({ name, ok: false, error: e.message });
  }
}

const res = await app.inject({ method: 'POST', url: '/api/v1/projects/import', payload: { displayName: 'polyglot-shop', files: Object.entries(FILES).map(([p, content]) => ({ path: p, content })) } });
if (res.statusCode !== 201) {
  console.error(res.statusCode, res.body.slice(0, 600));
  process.exit(1);
}
const s = JSON.parse(res.body);
const byId = new Map<string, any>(s.nodes.map((n: any) => [n.id, n]));
const LANGUAGE_RULE = /^(java|python|cobol|jcl|cics|sql-dml|sql-ddl)-|^(java|python)$|^(cobol|jcl|cics)/;
const fw = s.edges.filter((e: any) => e.rule && !LANGUAGE_RULE.test(e.rule) && !['sql-ddl', 'sql-dml'].includes(e.rule));
const key = (e: any) => `${e.fromId} >${e.kind}> ${e.toId} | ${e.confidence ?? 'exact'} | ${e.rule}`;

if (DUMP) {
  for (const e of fw.map(key).sort()) console.log(e);
  for (const l of s.links) console.log(`LINK ${l.kind} ${l.fromLanguage}>${l.toLanguage} ${l.fromId} -> ${l.toId} via ${l.viaId} | ${l.confidence} | ${l.rule}`);
  for (const n of s.nodes.filter((x: any) => x.detail?.route || x.detail?.security)) console.log(`ROUTE ${n.id} | ${n.detail.route ?? ''} | ${n.detail.framework ?? ''} | ${(n.detail.security ?? []).map((r: any) => `${r.rule} [${r.confidence}]`).join('; ')}`);
  console.log(s.coverage.notes.join('\n'));
}

const sec = (id: string) => (byId.get(id)?.detail?.security ?? []).map((r: any) => `${r.rule}|${r.confidence}`).sort();
const route = (id: string) => byId.get(id)?.detail?.route;
const file = (p: string) => s.files.find((f: any) => f.path === p)?.content as string;

await step('Secrets are masked before storage; keys, placeholders and plain values stay', async () => {
  assert.match(file('orders-service/src/main/resources/application.yml'), /password: \*{8}\n/);
  assert.doesNotMatch(JSON.stringify(s), /s3cr3t-pass|compose-secret|sk-test-1234567890abcdefghij/);
  assert.match(file('docker-compose.yml'), /POSTGRES_PASSWORD: \*{8}/);
  assert.match(file('billing/app/deps.py'), /API_KEY = "\*{8}"/);
  assert.match(file('billing/app/deps.py'), /tokenUrl="\/token"/, 'a URL is not a secret');
  assert.match(file('orders-service/src/main/resources/application.yml'), /bootstrap-servers: kafka:9092/);
  assert.ok(s.coverage.notes.some((n: string) => /^Secrets masked before analysis: 3 value\(s\) in 3 file\(s\)/.test(n)), s.coverage.notes.join('\n'));
});

await step('Routes carry their full path, framework and access rules', async () => {
  assert.equal(route(`fn:${J('OrderController.java')}#OrderController.get`), 'GET /api/orders/{id}');
  assert.equal(route(`fn:${J('OrderController.java')}#OrderController.create`), 'POST /api/orders');
  assert.equal(route(`fn:${J('BillingClient.java')}#BillingClient.invoice`), undefined, 'a Feign method is a client, not a route');
  assert.equal(byId.get(`fn:${J('OrderController.java')}#OrderController.get`).detail.framework, 'Spring MVC');
  assert.deepEqual(sec(`fn:${J('OrderController.java')}#OrderController.get`), ['permitAll|inferred']);
  assert.deepEqual(sec(`fn:${J('OrderController.java')}#OrderController.create`), ['authenticated|inferred']);
  assert.deepEqual(sec(`fn:${J('OrderController.java')}#OrderController.delete`), ["authenticated|inferred", "hasRole('ADMIN')|exact"]);
  assert.equal(route('fn:billing/app/api.py#create_invoice'), 'POST /invoices/{order_id}');
  assert.equal(route('fn:billing/app/api.py#read_invoice'), 'GET /invoices/{order_id}');
  assert.deepEqual(sec('fn:billing/app/api.py#create_invoice'), ['requires get_current_user (OAuth2PasswordBearer)|exact']);
  assert.deepEqual(sec('fn:billing/app/api.py#read_invoice'), []);
  const customers = s.nodes.find((n: any) => n.detail?.route === 'GET /admin/customers');
  assert.ok(customers, 'Express route under its mount prefix');
  assert.equal(customers.detail.framework, 'Express');
  assert.deepEqual(sec(customers.id), ['middleware requireAuth|inferred']);
});

const EXPECTED = new Set([
  // configuration
  'module:docker-compose.yml >configures> res:database:compose/db | exact | compose-service',
  'module:docker-compose.yml >configures> res:service:kafka | exact | compose-service',
  'module:docker-compose.yml >configures> res:service:billing | exact | compose-service',
  'module:docker-compose.yml >configures> res:service:orders-service | exact | compose-service',
  'module:docker-compose.yml >configures> res:service:web | exact | compose-service',
  'module:orders-service/src/main/resources/application.yml >configures> res:database:compose/db | exact | spring-datasource',
  'module:orders-service/src/main/resources/application.yml >configures> res:database:h2/orders | exact | spring-datasource',
  'module:orders-service/src/main/resources/application.yml >configures> res:service:kafka | exact | spring-property',
  'module:web/prisma/schema.prisma >configures> res:database:compose/db | inferred | prisma-datasource',
  'module:web/prisma/schema.prisma >maps> res:table:CUSTOMERS | exact | prisma-model',
  'res:table:CUSTOMERS >stored-in> res:database:compose/db | inferred | prisma-datasource',
  // JPA, Spring Data, JDBC, cache, Kafka, security
  `module:${J('Order.java')} >maps> res:table:ORDERS | exact | jpa-table`,
  `module:${J('Order.java')} >maps> res:table:ORDER_TAGS | exact | jpa-join-table`,
  `module:${J('LineItem.java')} >maps> res:table:LINE_ITEM | inferred | jpa-default-table-name`,
  `fn:${J('OrderRepository.java')}#OrderRepository.findByTotalGreaterThan >reads> res:table:ORDERS | inferred | spring-data-derived-query`,
  `fn:${J('OrderRepository.java')}#OrderRepository.big >reads> res:table:ORDERS | exact | jpa-query`,
  `fn:${J('OrderService.java')}#OrderService.place >writes> res:table:ORDERS | inferred | spring-data-crud`,
  `fn:${J('OrderService.java')}#OrderService.find >reads> res:table:ORDERS | inferred | spring-data-crud`,
  `fn:${J('OrderService.java')}#OrderService.find >reads> res:cache:orders | exact | spring-cache`,
  `fn:${J('OrderService.java')}#OrderService.place >sends> res:topic:kafka/order-events | exact | kafka-template`,
  `fn:${J('OrderService.java')}#OrderService.purge >writes> res:table:AUDIT_LOG | exact | jdbc-sql`,
  `fn:${J('SecurityConfig.java')}#SecurityConfig.chain >requests> res:auth-provider:jwt-resource-server | exact | spring-security-dsl`,
  ...['ORDERS', 'ORDER_TAGS', 'LINE_ITEM', 'AUDIT_LOG'].flatMap((t) => [`res:table:${t} >stored-in> res:database:compose/db | inferred | spring-datasource`, `res:table:${t} >stored-in> res:database:h2/orders | inferred | spring-datasource`]),
  // Python: FastAPI, SQLModel, Kafka, files and models
  'module:billing/app/models.py >maps> res:table:INVOICE | inferred | sqlalchemy-model',
  'fn:billing/app/api.py#create_invoice >writes> res:table:INVOICE | inferred | sqlalchemy-session',
  'fn:billing/app/api.py#read_invoice >reads> res:table:INVOICE | inferred | sqlalchemy-query',
  'fn:billing/app/api.py#create_invoice >calls> fn:billing/app/deps.py#get_session | inferred | fastapi-depends',
  'fn:billing/app/api.py#create_invoice >calls> fn:billing/app/deps.py#get_current_user | inferred | fastapi-depends',
  'fn:billing/app/api.py#read_invoice >calls> fn:billing/app/deps.py#get_session | inferred | fastapi-depends',
  'fn:billing/app/events.py#listen >receives> res:topic:kafka/order-events | exact | kafka-consumer',
  'fn:billing/ml/train.py#<module> >reads> res:file:data/invoices.csv | exact | file-read',
  'fn:billing/ml/train.py#<module> >writes> res:file:data/clean.parquet | exact | file-write',
  'fn:billing/ml/train.py#<module> >writes> res:model:file/models/risk.pt | exact | file-write',
  'fn:billing/ml/score.py#<module> >reads> res:model:file/models/risk.pt | exact | file-read',
  'fn:scripts/report.py#<module> >reads> res:file:data/clean.parquet | exact | file-read',
  // TypeScript: Prisma
  'fn:web/src/server.ts#GET /customers >reads> res:table:CUSTOMERS | exact | prisma-client',
  // resolved across the project
  `fn:${J('OrderService.java')}#OrderService.place >requests> fn:billing/app/api.py#create_invoice | inferred | http-route-match`,
  `fn:${J('BillingClient.java')}#BillingClient.invoice >requests> fn:billing/app/api.py#read_invoice | inferred | http-route-match`,
  `fn:billing/app/sync.py#fetch_order >requests> fn:${J('OrderController.java')}#OrderController.get | inferred | http-route-match`,
  `fn:web/src/api.ts#getOrder >requests> fn:${J('OrderController.java')}#OrderController.get | inferred | http-route-match`,
  'fn:web/src/api.ts#invoice >requests> fn:billing/app/api.py#create_invoice | inferred | http-route-match',
  `fn:${J('OrderService.java')}#OrderService.report >executes> module:scripts/report.py | inferred | process-start`,
  'fn:web/src/jobs.ts#retrain >executes> module:billing/ml/train.py | inferred | process-start',
]);

await step('Every framework relationship matches the ground truth, with confidence and rule', async () => {
  const got = new Set<string>(fw.map(key));
  const extra = [...got].filter((k) => !EXPECTED.has(k)).sort();
  const missing = [...EXPECTED].filter((k) => !got.has(k)).sort();
  assert.deepEqual(extra, [], `unexpected:\n${extra.join('\n')}`);
  assert.deepEqual(missing, [], `missing:\n${missing.join('\n')}`);
});

await step('Every connection between languages is reported with its two ends and rule', async () => {
  const got = new Set<string>(s.links.map((l: any) => `${l.kind} ${l.fromLanguage}>${l.toLanguage} ${l.fromId} -> ${l.toId}${l.viaId ? ` via ${l.viaId}` : ''} | ${l.rule}`));
  const want = new Set([
    `http java>python fn:${J('OrderService.java')}#OrderService.place -> fn:billing/app/api.py#create_invoice | http-route-match`,
    `http java>python fn:${J('BillingClient.java')}#BillingClient.invoice -> fn:billing/app/api.py#read_invoice | http-route-match`,
    `http python>java fn:billing/app/sync.py#fetch_order -> fn:${J('OrderController.java')}#OrderController.get | http-route-match`,
    `http typescript>java fn:web/src/api.ts#getOrder -> fn:${J('OrderController.java')}#OrderController.get | http-route-match`,
    'http typescript>python fn:web/src/api.ts#invoice -> fn:billing/app/api.py#create_invoice | http-route-match',
    `process java>python fn:${J('OrderService.java')}#OrderService.report -> module:scripts/report.py | process-start`,
    'process typescript>python fn:web/src/jobs.ts#retrain -> module:billing/ml/train.py | process-start',
    `topic java>python fn:${J('OrderService.java')}#OrderService.place -> fn:billing/app/events.py#listen via res:topic:kafka/order-events | shared-resource`,
    `table java>sql fn:${J('OrderService.java')}#OrderService.place -> fn:db/schema.sql#CREATE TABLE orders via res:table:ORDERS | shared-resource`,
    'table typescript>sql fn:web/src/server.ts#GET /customers -> fn:db/schema.sql#CREATE TABLE customers via res:table:CUSTOMERS | shared-resource',
  ]);
  const extra = [...got].filter((k) => !want.has(k)).sort();
  const missing = [...want].filter((k) => !got.has(k)).sort();
  assert.deepEqual(extra, [], `unexpected:\n${extra.join('\n')}`);
  assert.deepEqual(missing, [], `missing:\n${missing.join('\n')}`);
});

await step('Resources say what they are; nothing the source does not state is invented', async () => {
  assert.equal(byId.get('res:database:compose/db').detail.technology, 'PostgreSQL');
  assert.equal(byId.get('res:database:compose/db').label, 'orders (PostgreSQL)');
  assert.equal(byId.get('res:model:file/models/risk.pt').detail.resourceType, 'model');
  assert.equal(byId.get('res:topic:kafka/order-events').detail.technology, 'Kafka');
  assert.ok(!s.nodes.some((n: any) => n.id.startsWith('res:api:')), 'every HTTP call reached a route in the project, none went to an outside host');
  assert.ok(s.coverage.notes.some((n: string) => /^HTTP calls: 5 matched to routes in this project, 0 to external hosts, 0 with a path no route here serves/.test(n)), s.coverage.notes.join('\n'));
  const names = new Set(s.frameworks.map((f: any) => f.name));
  for (const n of ['Spring Boot', 'Spring MVC', 'Spring Data', 'JPA', 'Spring Kafka', 'Spring Cache', 'RestTemplate', 'OpenFeign', 'FastAPI', 'SQLModel', 'Kafka client', 'Express', 'Prisma', 'Docker Compose', 'PostgreSQL', 'H2']) assert.ok(names.has(n), `framework ${n}: ${[...names].join(', ')}`);
  assert.equal(s.diagnostics.filter((d: any) => !d.coverageLimit && d.severity === 'error').length, 0, JSON.stringify(s.diagnostics.filter((d: any) => !d.coverageLimit).map((d: any) => d.message)));
});

await app.close();
await fs.rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.error ? `\n      ${r.error.split('\n').join('\n      ')}` : ''}`);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
