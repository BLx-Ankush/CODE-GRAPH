// Ground truth for the Java analyzer: a Spring-style project that exercises every resolution rule, with the
// exact call edges, imports, inheritance and findings it must produce. Any extra edge fails the check.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'codegraph-java-'));
process.env.DATA_DIR = dataDir;
process.env.AI_MODE = 'recorded';
process.env.DEPS_INSTALL = 'off';
const { buildApp } = await import('../src/app.js');
const { app } = await buildApp();

const J = 'src/main/java/com/acme/shop';
const FILES: Record<string, string> = {
  'pom.xml': '<project><artifactId>shop</artifactId></project>\n',
  [`${J}/ShopApplication.java`]: `package com.acme.shop;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;

/** Shop entry point. Starts the web server. */
@SpringBootApplication
public class ShopApplication {
  public static void main(String[] args) {
    SpringApplication.run(ShopApplication.class, args);
  }
}
`,
  [`${J}/order/package-info.java`]: '/** Orders. */\npackage com.acme.shop.order;\n',
  [`${J}/order/OrderController.java`]: `package com.acme.shop.order;

import com.acme.shop.payment.PaymentService;
import com.acme.shop.payment.Receipt;
import org.springframework.web.bind.annotation.*;
import java.util.List;

@RestController
@RequestMapping("/orders")
public class OrderController {
  private final OrderRepository orders;
  private final PaymentService payments;

  public OrderController(OrderRepository orders, PaymentService payments) {
    this.orders = orders;
    this.payments = payments;
  }

  /** Charges an order. Returns the receipt. */
  @PostMapping("/{id}/pay")
  public Receipt pay(@PathVariable long id) {
    Order order = orders.findByCode("A" + id);
    if (order == null) {
      throw new IllegalArgumentException("missing");
    } else if (order.isPaid()) {
      return order.receipt();
    }
    var receipt = payments.charge(order.total(), "EUR");
    order.markPaid(receipt);
    return receipt;
  }

  @GetMapping
  public List<Order> list() {
    return orders.findAll();
  }

  int count(List<Order> all) {
    int n = 0;
    for (Order o : all) {
      n += o.lines().size();
    }
    all.forEach(Order::total);
    return n;
  }
}
`,
  [`${J}/order/OrderRepository.java`]: `package com.acme.shop.order;

import org.springframework.data.jpa.repository.JpaRepository;

public interface OrderRepository extends JpaRepository<Order, Long> {
  Order findByCode(String code);
}
`,
  [`${J}/order/Order.java`]: `package com.acme.shop.order;

import com.acme.shop.common.BaseEntity;
import com.acme.shop.payment.Receipt;
import jakarta.persistence.Entity;
import java.util.ArrayList;
import java.util.List;

@Entity
public class Order extends BaseEntity {
  private final List<Line> lines = new ArrayList<>();
  private Receipt receipt;

  public long total() {
    long sum = 0;
    for (Line l : lines) sum += l.amount();
    return sum;
  }

  public boolean isPaid() { return receipt != null; }

  public Receipt receipt() { return receipt; }

  public void markPaid(Receipt r) {
    this.receipt = r;
    touch();
  }

  public List<Line> lines() { return lines; }

  protected String kind() { return "order"; }

  public record Line(String sku, long amount) {}
}
`,
  [`${J}/common/BaseEntity.java`]: `package com.acme.shop.common;

import java.time.Instant;

public abstract class BaseEntity {
  protected Instant updated;

  protected void touch() {
    updated = Instant.now();
    audit(kind());
  }

  protected abstract String kind();

  private void audit(String what) {}

  void audit(String what, int level) {}
}
`,
  [`${J}/payment/PaymentService.java`]: `package com.acme.shop.payment;

public interface PaymentService {
  Receipt charge(long cents, String currency);
}
`,
  [`${J}/payment/CardPaymentService.java`]: `package com.acme.shop.payment;

import org.springframework.stereotype.Service;

@Service
public class CardPaymentService implements PaymentService {
  private final Gateway gateway = new Gateway();

  @Override
  public Receipt charge(long cents, String currency) {
    String token = gateway.authorize(cents);
    return new Receipt(token, cents);
  }
}
`,
  [`${J}/payment/WalletPaymentService.java`]: `package com.acme.shop.payment;

class WalletPaymentService implements PaymentService {
  public Receipt charge(long cents, String currency) {
    return Receipt.of(cents);
  }
}
`,
  [`${J}/payment/Receipt.java`]: `package com.acme.shop.payment;

public class Receipt {
  private final String token;
  private final long cents;

  public Receipt(String token, long cents) {
    this.token = token;
    this.cents = cents;
  }

  public Receipt(long cents) {
    this("none", cents);
  }

  public static Receipt of(long cents) {
    return new Receipt(cents);
  }

  public String token() { return token; }
}
`,
  [`${J}/payment/Gateway.java`]: `package com.acme.shop.payment;

class Gateway {
  String authorize(long cents) {
    if (cents <= 0) return null;
    try {
      return sign(cents);
    } catch (IllegalStateException e) {
      return retry(cents);
    } finally {
      log();
    }
  }

  private String sign(long c) { return "t" + c; }

  private String retry(long c) { return refund(c); }

  private void log() {}
}
`,
  [`${J}/report/ReportJob.java`]: `package com.acme.shop.report;
import com.acme.shop.payment.Missing;
import com.acme.shop.order.Order;

public class ReportJob {
  void run(Order o) {
    o.total();
    o.cancel();
    new Runnable() { public void run() { helper(); } }.run();
  }

  static class Formatter {
    String fmt(long v) { return prefix() + v; }
  }

  static String prefix() { return "$"; }
}
`,
  [`${J}/legacy/Broken.java`]: 'package com.acme.shop.legacy;\nclass Broken { void m( { } }\n',
  'src/test/java/com/acme/shop/order/OrderTests.java': 'package com.acme.shop.order;\nclass OrderTests { void t() { new Order().total(); } }\n',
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

const f = (p: string, q: string) => `fn:${J}/${p}#${q}`;
const CALLS = new Map<string, [string, string]>([
  [`${f('order/OrderController.java', 'OrderController.pay')}>${f('order/OrderRepository.java', 'OrderRepository.findByCode')}`, ['exact', 'java-method']],
  [`${f('order/OrderController.java', 'OrderController.pay')}>${f('order/Order.java', 'Order.isPaid')}`, ['exact', 'java-method']],
  [`${f('order/OrderController.java', 'OrderController.pay')}>${f('order/Order.java', 'Order.receipt')}`, ['exact', 'java-method']],
  [`${f('order/OrderController.java', 'OrderController.pay')}>${f('payment/PaymentService.java', 'PaymentService.charge')}`, ['exact', 'java-method']],
  [`${f('order/OrderController.java', 'OrderController.pay')}>${f('payment/CardPaymentService.java', 'CardPaymentService.charge')}`, ['inferred', 'java-dynamic-dispatch']],
  [`${f('order/OrderController.java', 'OrderController.pay')}>${f('payment/WalletPaymentService.java', 'WalletPaymentService.charge')}`, ['inferred', 'java-dynamic-dispatch']],
  [`${f('order/OrderController.java', 'OrderController.pay')}>${f('order/Order.java', 'Order.total')}`, ['exact', 'java-method']],
  [`${f('order/OrderController.java', 'OrderController.pay')}>${f('order/Order.java', 'Order.markPaid')}`, ['exact', 'java-method']],
  [`${f('order/OrderController.java', 'OrderController.count')}>${f('order/Order.java', 'Order.lines')}`, ['exact', 'java-method']],
  [`${f('order/OrderController.java', 'OrderController.count')}>${f('order/Order.java', 'Order.total')}`, ['inferred', 'java-method-reference']],
  [`${f('order/Order.java', 'Order.markPaid')}>${f('common/BaseEntity.java', 'BaseEntity.touch')}`, ['exact', 'java-call']],
  [`${f('common/BaseEntity.java', 'BaseEntity.touch')}>${f('common/BaseEntity.java', 'BaseEntity.audit(String)')}`, ['exact', 'java-call']],
  [`${f('common/BaseEntity.java', 'BaseEntity.touch')}>${f('common/BaseEntity.java', 'BaseEntity.kind')}`, ['exact', 'java-call']],
  [`${f('common/BaseEntity.java', 'BaseEntity.touch')}>${f('order/Order.java', 'Order.kind')}`, ['inferred', 'java-dynamic-dispatch']],
  [`${f('payment/CardPaymentService.java', 'CardPaymentService.charge')}>${f('payment/Gateway.java', 'Gateway.authorize')}`, ['exact', 'java-method']],
  [`${f('payment/CardPaymentService.java', 'CardPaymentService.charge')}>${f('payment/Receipt.java', 'Receipt.<init>(String,long)')}`, ['exact', 'java-constructor']],
  [`${f('payment/WalletPaymentService.java', 'WalletPaymentService.charge')}>${f('payment/Receipt.java', 'Receipt.of')}`, ['exact', 'java-static-call']],
  [`${f('payment/Receipt.java', 'Receipt.of')}>${f('payment/Receipt.java', 'Receipt.<init>(long)')}`, ['exact', 'java-constructor']],
  [`${f('payment/Receipt.java', 'Receipt.<init>(long)')}>${f('payment/Receipt.java', 'Receipt.<init>(String,long)')}`, ['exact', 'java-this-constructor']],
  [`${f('payment/Gateway.java', 'Gateway.authorize')}>${f('payment/Gateway.java', 'Gateway.sign')}`, ['exact', 'java-call']],
  [`${f('payment/Gateway.java', 'Gateway.authorize')}>${f('payment/Gateway.java', 'Gateway.retry')}`, ['exact', 'java-call']],
  [`${f('payment/Gateway.java', 'Gateway.authorize')}>${f('payment/Gateway.java', 'Gateway.log')}`, ['exact', 'java-call']],
  [`${f('report/ReportJob.java', 'ReportJob.run')}>${f('order/Order.java', 'Order.total')}`, ['exact', 'java-method']],
  [`${f('report/ReportJob.java', 'ReportJob.Formatter.fmt')}>${f('report/ReportJob.java', 'ReportJob.prefix')}`, ['exact', 'java-outer-call']],
]);

let s: any;
await step('Java project imports with classes, features, Spring roles and routes', async () => {
  const res = await app.inject({ method: 'POST', url: '/api/v1/projects/import', payload: { displayName: 'shop-java', files: Object.entries(FILES).map(([p, content]) => ({ path: p, content })) } });
  assert.equal(res.statusCode, 201, res.body.slice(0, 400));
  s = JSON.parse(res.body);
  const by = new Map<string, any>(s.nodes.map((n: any) => [n.id, n]));
  const mods = s.nodes.filter((n: any) => n.kind === 'module');
  assert.equal(mods.length, 12, mods.map((m: any) => m.label).join(', '));
  assert.ok(!mods.some((m: any) => m.detail.path.endsWith('package-info.java')), 'package-info is not a module');
  assert.ok(!s.nodes.some((n: any) => n.id.includes('src/test/')), 'tests stay off the map');
  const role = (p: string) => by.get(`module:${J}/${p}`).detail.role;
  assert.deepEqual(
    ['ShopApplication.java', 'order/OrderController.java', 'order/OrderRepository.java', 'order/Order.java', 'payment/CardPaymentService.java', 'payment/PaymentService.java', 'common/BaseEntity.java'].map(role),
    ['application', 'controller', 'repository', 'entity', 'service', 'interface', 'class'],
  );
  assert.equal(by.get(`module:${J}/order/Order.java`).parentId, 'feature:order');
  assert.equal(by.get(`module:${J}/ShopApplication.java`).parentId, 'feature:shop');
  assert.deepEqual([by.get(`module:${J}/ShopApplication.java`).detail.description, by.get(`module:${J}/ShopApplication.java`).detail.descriptionSource], ['Shop entry point.', 'javadoc']);
  const pay = by.get(f('order/OrderController.java', 'OrderController.pay'));
  assert.equal(pay.detail.route, 'POST /orders/{id}/pay');
  assert.equal(pay.detail.role, 'route');
  assert.equal(pay.detail.description, 'Charges an order.');
  assert.equal(pay.detail.signature, 'public Receipt pay(@PathVariable long id)');
  assert.equal(pay.detail.exported, true);
  assert.equal(by.get(f('order/OrderController.java', 'OrderController.list')).detail.route, 'GET /orders');
  assert.equal(by.get(f('ShopApplication.java', 'ShopApplication.main')).detail.role, 'entry');
  assert.equal(by.get(f('payment/PaymentService.java', 'PaymentService.charge')).detail.role, 'interface method');
  assert.equal(by.get(f('payment/Receipt.java', 'Receipt.<init>(long)')).label, 'Receipt(long)');
  assert.equal(by.get(f('payment/Gateway.java', 'Gateway.authorize')).detail.exported, false, 'package-private');
  assert.equal(by.get(f('payment/WalletPaymentService.java', 'WalletPaymentService.charge')).detail.exported, false, 'public method of a package-private class');
  assert.ok(by.has(f('order/Order.java', 'Order.<initializers>')), 'field initializer with a constructor call');
});

await step('Call edges match the ground truth exactly, with confidence and rule', async () => {
  const got = new Map<string, [string, string]>(s.edges.filter((e: any) => e.kind === 'calls').map((e: any) => [`${e.fromId}>${e.toId}`, [e.confidence, e.rule]]));
  const extra = [...got.keys()].filter((k) => !CALLS.has(k));
  const missing = [...CALLS.keys()].filter((k) => !got.has(k));
  assert.deepEqual(extra, [], `unexpected edges: ${extra.join(', ')}`);
  assert.deepEqual(missing, [], `missing edges: ${missing.join(', ')}`);
  for (const [k, v] of CALLS) assert.deepEqual(got.get(k), v, k);
});

await step('Imports, packages and inheritance come from the source only', async () => {
  const m = (p: string) => `module:${J}/${p}`;
  const imports = new Set(s.edges.filter((e: any) => e.kind === 'imports').map((e: any) => `${e.fromId}>${e.toId}`));
  for (const k of [
    `${m('order/OrderController.java')}>${m('payment/PaymentService.java')}`,
    `${m('order/OrderController.java')}>${m('payment/Receipt.java')}`,
    `${m('order/OrderController.java')}>res:package:java/org.springframework`,
    `${m('order/Order.java')}>${m('common/BaseEntity.java')}`,
    `${m('order/Order.java')}>res:package:java/jakarta.persistence`,
    `${m('order/OrderRepository.java')}>res:package:java/org.springframework`,
    `${m('report/ReportJob.java')}>${m('order/Order.java')}`,
  ])
    assert.ok(imports.has(k), `import ${k}`);
  assert.ok(![...imports].some((k) => String(k).includes('java/java')), 'the JDK is not an external package');
  assert.deepEqual(s.nodes.filter((n: any) => n.kind === 'resource' && n.detail?.resourceType === 'package').map((n: any) => n.label).sort(), ['jakarta.persistence', 'org.springframework']);
  const maps = s.edges.filter((e: any) => e.kind === 'maps').map((e: any) => `${e.fromId}>${e.toId}|${e.confidence}|${e.rule}`);
  assert.deepEqual(maps, [`${m('order/Order.java')}>res:table:ORDER|inferred|jpa-default-table-name`], 'an @Entity without @Table maps to its default table name, as an inference');
  const inh = s.edges.filter((e: any) => e.kind === 'inherits').map((e: any) => `${e.fromId}>${e.toId}|${e.rule}`).sort();
  assert.deepEqual(inh, [
    `${m('order/Order.java')}>${m('common/BaseEntity.java')}|java-extends`,
    `${m('payment/CardPaymentService.java')}>${m('payment/PaymentService.java')}|java-implements`,
    `${m('payment/WalletPaymentService.java')}>${m('payment/PaymentService.java')}|java-implements`,
  ]);
});

await step('Findings are real problems with exact locations, and nothing else is flagged', async () => {
  const d = s.diagnostics.map((x: any) => `${x.rule}|${x.span.path.replace(`${J}/`, '')}:${x.span.startLine}|${x.severity}`);
  const nonSyntax = d.filter((x: string) => !x.startsWith('syntax-error')).sort();
  assert.deepEqual(nonSyntax, ['missing-module|report/ReportJob.java:2|error', 'unresolved-method|report/ReportJob.java:8|warning', 'unresolved-reference|payment/Gateway.java:17|error']);
  const syntax = d.filter((x: string) => x.startsWith('syntax-error'));
  assert.ok(syntax.length >= 1 && syntax.every((x: string) => x.includes('legacy/Broken.java:2')), JSON.stringify(syntax));
  const unresolved = s.diagnostics.find((x: any) => x.rule === 'unresolved-reference');
  assert.equal(unresolved.nodeId, `stmt:${J}/payment/Gateway.java#Gateway.retry/0`);
  assert.equal(s.buildStatus, 'failed');
  assert.equal(s.health[`module:${J}/payment/Gateway.java`].label, 'Error');
  assert.equal(s.health[`module:${J}/payment/CardPaymentService.java`].label, 'Potentially affected', 'calls Gateway.authorize, which reaches the error');
});

await step('Statements, branches and data flow', async () => {
  const flow = new Set(s.flowEdges.map((e: any) => `${e.fromId}>${e.toId}>${e.kind}`));
  const st = (k: string) => `stmt:${J}/order/OrderController.java#OrderController.pay/${k}`;
  for (const k of [`${st('0')}>${st('1')}>next`, `${st('1')}>${st('1.then.0')}>then`, `${st('1')}>${st('1.else.0')}>else`, `${st('1.else.0')}>${st('1.else.0.then.0')}>then`, `${st('1')}>${st('2')}>next`, `${st('3')}>${st('4')}>next`]) assert.ok(flow.has(k), k);
  const g = (k: string) => `stmt:${J}/payment/Gateway.java#Gateway.authorize/${k}`;
  for (const k of [`${g('1')}>${g('1.try.0')}>body`, `${g('1')}>${g('1.catch0')}>catch`, `${g('1.catch0')}>${g('1.catch0.0')}>body`, `${g('1')}>${g('1.finally.0')}>finally`]) assert.ok(flow.has(k), k);
  const labels = new Map(s.nodes.map((n: any) => [n.id, n.label]));
  assert.equal(labels.get(g('1.catch0')), 'catch (IllegalStateException e)');
  const df = s.dataFlows.find((x: any) => x.fromId === f('order/OrderController.java', 'OrderController.pay') && x.toId === f('payment/PaymentService.java', 'PaymentService.charge'));
  assert.deepEqual(df.bindings, [{ parameter: 'cents', argument: 'order.total()' }, { parameter: 'currency', argument: '"EUR"' }]);
  assert.equal(df.resultBinding, 'receipt');
});

await step('Language summary and build status do not claim a compile that did not happen', async () => {
  const java = s.languages.find((l: any) => l.id === 'java');
  assert.deepEqual([java.files, java.modules, java.compiled], [13, 12, false]);
  assert.equal(s.checks.find((c: any) => c.id === 'check:compile:java').status, 'skipped');
  assert.ok(s.coverage.notes.some((n: string) => n.startsWith('Java calls:')));
  assert.ok(s.coverage.notes.some((n: string) => n.includes('1 Java test file')));
  assert.ok(s.coverage.notes.some((n: string) => n.includes('package-info.java')));
  assert.ok(s.files.some((x: any) => x.path === 'pom.xml'), 'pom.xml is imported');
});

await app.close();
await fs.rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.error ? `\n      ${r.error}` : ''}`);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
