// Ground truth for the COBOL, JCL, BMS and CSD analyzer: a small mainframe application with batch and CICS
// programs, copybooks, a mapset, CICS definitions, a job, a cataloged procedure and deliberate mistakes.
// Every relationship the source states is listed with its rule; any extra or missing edge fails the check.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'codegraph-mainframe-'));
process.env.DATA_DIR = dataDir;
process.env.AI_MODE = 'recorded';
process.env.DEPS_INSTALL = 'off';
const { buildApp } = await import('../src/app.js');
const { app } = await buildApp();

/** Fixed-format line: sequence area, indicator, code from column 8. */
const fx = (lines: string[]) => lines.map((l) => (l.startsWith('*') ? `000000${l}` : `       ${l}`)).join('\n') + '\n';

const FILES: Record<string, string> = {
  'billing/cbl/ACCTUPDT.cbl': fx([
    '*****************************************************************',
    '* Function    : Applies the nightly account updates.',
    '*****************************************************************',
    'IDENTIFICATION DIVISION.',
    'PROGRAM-ID. ACCTUPDT.',
    'ENVIRONMENT DIVISION.',
    'INPUT-OUTPUT SECTION.',
    'FILE-CONTROL.',
    '    SELECT ACCT-FILE ASSIGN TO ACCTDD',
    '           ORGANIZATION IS INDEXED.',
    'DATA DIVISION.',
    'FILE SECTION.',
    'FD  ACCT-FILE.',
    '01  ACCT-REC.',
    '    05 ACCT-ID      PIC 9(9).',
    '    05 ACCT-BAL     PIC S9(7)V99 COMP-3.',
    'WORKING-STORAGE SECTION.',
    '01  WS-EOF          PIC X VALUE "N".',
    '01  WS-DATE         PIC X(10).',
    '    COPY ACCTREC.',
    '    COPY MISSINGC.',
    'PROCEDURE DIVISION.',
    '    PERFORM 1000-INIT',
    '    PERFORM 2000-PROCESS THRU 2000-EXIT',
    '        UNTIL WS-EOF = "Y"',
    "    CALL 'DATEUTIL' USING WS-DATE",
    '    PERFORM 9999-NOPE',
    '    STOP RUN.',
    '*  Opens the account file for update.',
    '1000-INIT.',
    '    OPEN I-O ACCT-FILE.',
    '2000-PROCESS.',
    '    READ ACCT-FILE',
    '        AT END',
    '            MOVE "Y" TO WS-EOF',
    '        NOT AT END',
    '            PERFORM 2100-UPDATE',
    '    END-READ',
    '    IF WS-EOF = "Y"',
    '        GO TO 2000-EXIT',
    '    END-IF.',
    '2100-UPDATE.',
    '    REWRITE ACCT-REC',
    '    EXEC SQL',
    '        UPDATE BILLING.ACCOUNTS SET BAL = :ACCT-BAL',
    '         WHERE ID = :ACCT-ID',
    '    END-EXEC',
    '    EXEC SQL',
    '        SELECT C.NAME INTO :WS-DATE FROM BILLING.CUSTOMERS C',
    '          JOIN BILLING.CARDS K ON K.CUST = C.ID',
    '    END-EXEC.',
    '2000-EXIT.',
    '    EXIT.',
  ]),
  'billing/cbl/DATEUTIL.cbl': fx([
    'IDENTIFICATION DIVISION.',
    'PROGRAM-ID. DATEUTIL.',
    'DATA DIVISION.',
    'LINKAGE SECTION.',
    '01  LK-DATE PIC X(10).',
    'PROCEDURE DIVISION USING LK-DATE.',
    'MAIN-PARA.',
    '    MOVE FUNCTION CURRENT-DATE(1:10) TO LK-DATE',
    '    GOBACK.',
  ]),
  'billing/cpy/ACCTREC.cpy': fx(['01  ACCT-AUDIT.', '    05 AUDIT-USER   PIC X(8).', '    05 AUDIT-TS     PIC X(26).']),
  'online/cbl/ONLINE1.cbl': fx([
    'IDENTIFICATION DIVISION.',
    'PROGRAM-ID. ONLINE1.',
    'DATA DIVISION.',
    'WORKING-STORAGE SECTION.',
    "01  WS-NEXT       PIC X(8) VALUE 'ONLINE2'.",
    "01  WS-FILE       PIC X(8) VALUE 'ACCTF'.",
    '01  WS-OPT        PIC 9.',
    '01  MENU-DATA.',
    "    05 FILLER     PIC X(8) VALUE 'MENU2'.",
    "    05 FILLER     PIC X(2) VALUE 'AA'.",
    "    05 FILLER     PIC X(8) VALUE 'MENU3'.",
    "    05 FILLER     PIC X(2) VALUE 'BB'.",
    '01  MENU-TABLE REDEFINES MENU-DATA.',
    '    05 MENU-ENTRY OCCURS 2 TIMES.',
    '       10 MENU-PGM    PIC X(8).',
    '       10 MENU-CODE   PIC X(2).',
    '01  WS-REC        PIC X(80).',
    'PROCEDURE DIVISION.',
    'MAIN-PARA.',
    '    EVALUATE TRUE',
    '        WHEN WS-OPT = 1',
    '            PERFORM SHOW-MENU',
    '        WHEN WS-OPT = 2',
    "            EXEC CICS XCTL PROGRAM(WS-NEXT) END-EXEC",
    '        WHEN OTHER',
    '            EXEC CICS XCTL PROGRAM(MENU-PGM(WS-OPT)) END-EXEC',
    '    END-EVALUATE',
    "    EXEC CICS RETURN TRANSID('ON01') END-EXEC.",
    'SHOW-MENU.',
    "    EXEC CICS READ FILE(WS-FILE) INTO(WS-REC) END-EXEC",
    "    EXEC CICS SEND MAP('MAP1') MAPSET('MENUSET') END-EXEC",
    "    EXEC CICS RECEIVE MAP('MAP1') MAPSET('MENUSET') END-EXEC.",
  ]),
  'online/cbl/ONLINE2.cbl': fx(['IDENTIFICATION DIVISION.', 'PROGRAM-ID. ONLINE2.', 'PROCEDURE DIVISION.', '    EXEC CICS RETURN END-EXEC.']),
  'online/cbl/MENU2.cbl': fx(['IDENTIFICATION DIVISION.', 'PROGRAM-ID. MENU2.', 'PROCEDURE DIVISION.', 'START-PARA.', '    EXEC CICS RETURN END-EXEC.']),
  'online/cbl/MENU3.cbl': fx(['IDENTIFICATION DIVISION.', 'PROGRAM-ID. MENU3.', 'PROCEDURE DIVISION.', 'START-PARA.', '    EXEC CICS RETURN END-EXEC.']),
  'online/bms/MENUSET.bms': [
    'MENUSET DFHMSD TYPE=&&SYSPARM,MODE=INOUT,LANG=COBOL,                   -',
    '               STORAGE=AUTO',
    "MAP1    DFHMDI SIZE=(24,80),LINE=1,COLUMN=1",
    "        DFHMDF POS=(1,1),LENGTH=10,INITIAL='MAIN MENU'",
    'OPTION  DFHMDF POS=(5,1),LENGTH=1,ATTRB=(UNPROT,IC)',
    '        DFHMSD TYPE=FINAL',
    '        END',
    '',
  ].join('\n'),
  'online/csd/APP.csd': [
    'DEFINE TRANSACTION(ON01) GROUP(APP)',
    '       PROGRAM(ONLINE1)',
    'DEFINE FILE(ACCTF) GROUP(APP)',
    '       DSNAME(PROD.ACCT.KSDS)',
    '',
  ].join('\n'),
  'billing/jcl/NIGHTLY.jcl': [
    "//NIGHTLY  JOB 'NIGHTLY',CLASS=A",
    '//* Nightly account update and report.',
    '//         SET HLQ=PROD',
    '//STEP1    EXEC PGM=ACCTUPDT',
    '//ACCTDD   DD DISP=OLD,',
    '//            DSN=&HLQ..ACCT.KSDS',
    '//SYSOUT   DD SYSOUT=*',
    '//         IF (STEP1.RC = 0) THEN',
    '//STEP2    EXEC RPTPROC',
    '//         ENDIF',
    '//STEP3    EXEC PGM=IDCAMS',
    '//SYSPRINT DD SYSOUT=*',
    '//SYSIN    DD *',
    '  REPRO INDATASET(PROD.ACCT.KSDS) -',
    '        OUTDATASET(PROD.ACCT.BKUP)',
    '/*',
    '',
  ].join('\n'),
  'billing/proc/RPTPROC.prc': [
    '//RPTPROC  PROC',
    '//SORTSTEP EXEC PGM=SORT',
    '//SORTIN   DD DISP=SHR,DSN=PROD.ACCT.KSDS',
    '//SORTOUT  DD DISP=(NEW,CATLG,DELETE),DSN=PROD.RPT(+1)',
    '//SYSIN    DD *',
    ' SORT FIELDS=(1,9,CH,A)',
    '/*',
    '//         PEND',
    '',
  ].join('\n'),
  'billing/jcl/BROKEN.jcl': ['//BROKEN   JOB CLASS=A', '//         IF (RC = 0) THEN', '//S1       EXEC PGM=IEFBR14', ''].join('\n'),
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

const U = 'billing/cbl/ACCTUPDT.cbl';
const O = 'online/cbl/ONLINE1.cbl';
const J = 'billing/jcl/NIGHTLY.jcl';
const P = 'billing/proc/RPTPROC.prc';
const fn = (p: string, q: string) => `fn:${p}#${q}`;
const EDGES = new Map<string, [string, string]>([
  [`${fn(U, 'PROCEDURE DIVISION')}>calls>${fn(U, '1000-INIT')}`, ['exact', 'cobol-perform']],
  [`${fn(U, 'PROCEDURE DIVISION')}>calls>${fn(U, '2000-PROCESS')}`, ['exact', 'cobol-perform-thru']],
  [`${fn(U, 'PROCEDURE DIVISION')}>calls>${fn(U, '2100-UPDATE')}`, ['exact', 'cobol-perform-thru']],
  [`${fn(U, 'PROCEDURE DIVISION')}>calls>${fn(U, '2000-EXIT')}`, ['exact', 'cobol-perform-thru']],
  [`${fn(U, 'PROCEDURE DIVISION')}>calls>${fn('billing/cbl/DATEUTIL.cbl', 'MAIN-PARA')}`, ['exact', 'cobol-call']],
  [`${fn(U, '2000-PROCESS')}>calls>${fn(U, '2100-UPDATE')}`, ['exact', 'cobol-perform']],
  [`${fn(U, '2000-PROCESS')}>calls>${fn(U, '2000-EXIT')}`, ['exact', 'cobol-go-to']],
  [`${fn(U, '1000-INIT')}>writes>res:dataset:PROD.ACCT.KSDS`, ['exact', 'jcl-dd-binding']],
  [`${fn(U, '2000-PROCESS')}>reads>res:dataset:PROD.ACCT.KSDS`, ['exact', 'jcl-dd-binding']],
  [`${fn(U, '2100-UPDATE')}>writes>res:dataset:PROD.ACCT.KSDS`, ['exact', 'jcl-dd-binding']],
  [`${fn(U, '2100-UPDATE')}>writes>res:table:BILLING.ACCOUNTS`, ['exact', 'sql-table']],
  [`${fn(U, '2100-UPDATE')}>reads>res:table:BILLING.CUSTOMERS`, ['exact', 'sql-table']],
  [`${fn(U, '2100-UPDATE')}>reads>res:table:BILLING.CARDS`, ['exact', 'sql-table']],
  [`module:${U}>includes>module:billing/cpy/ACCTREC.cpy`, ['exact', 'cobol-copy']],
  [`${fn(O, 'MAIN-PARA')}>calls>${fn(O, 'SHOW-MENU')}`, ['exact', 'cobol-perform']],
  [`${fn(O, 'MAIN-PARA')}>calls>${fn('online/cbl/ONLINE2.cbl', 'PROCEDURE DIVISION')}`, ['inferred', 'cobol-data-value']],
  [`${fn(O, 'MAIN-PARA')}>calls>${fn('online/cbl/MENU2.cbl', 'START-PARA')}`, ['inferred', 'cobol-redefines-table']],
  [`${fn(O, 'MAIN-PARA')}>calls>${fn('online/cbl/MENU3.cbl', 'START-PARA')}`, ['inferred', 'cobol-redefines-table']],
  [`${fn(O, 'MAIN-PARA')}>requests>res:transaction:ON01`, ['exact', 'cics-return-transid']],
  [`${fn(O, 'SHOW-MENU')}>reads>res:dataset:PROD.ACCT.KSDS`, ['inferred', 'cics-csd-file']],
  [`${fn(O, 'SHOW-MENU')}>sends>${fn('online/bms/MENUSET.bms', 'MAP1')}`, ['exact', 'cics-bms-map']],
  [`${fn(O, 'SHOW-MENU')}>receives>${fn('online/bms/MENUSET.bms', 'MAP1')}`, ['exact', 'cics-bms-map']],
  [`res:transaction:ON01>executes>${fn(O, 'MAIN-PARA')}`, ['exact', 'cics-csd-transaction']],
  [`${fn(J, 'NIGHTLY')}>executes>${fn(J, 'NIGHTLY.STEP1')}`, ['exact', 'jcl-job-step']],
  [`${fn(J, 'NIGHTLY')}>executes>${fn(J, 'NIGHTLY.STEP2')}`, ['exact', 'jcl-job-step']],
  [`${fn(J, 'NIGHTLY')}>executes>${fn(J, 'NIGHTLY.STEP3')}`, ['exact', 'jcl-job-step']],
  [`${fn(J, 'NIGHTLY.STEP1')}>executes>${fn(U, 'PROCEDURE DIVISION')}`, ['exact', 'jcl-exec-pgm']],
  [`${fn(J, 'NIGHTLY.STEP1')}>writes>res:dataset:PROD.ACCT.KSDS`, ['exact', 'jcl-dd-disp']],
  [`${fn(J, 'NIGHTLY.STEP2')}>executes>${fn(P, 'RPTPROC')}`, ['exact', 'jcl-exec-proc']],
  [`${fn(J, 'NIGHTLY.STEP3')}>executes>res:program:IDCAMS`, ['exact', 'jcl-exec-pgm']],
  [`${fn(J, 'NIGHTLY.STEP3')}>reads>res:dataset:PROD.ACCT.KSDS`, ['exact', 'idcams-control']],
  [`${fn(J, 'NIGHTLY.STEP3')}>writes>res:dataset:PROD.ACCT.BKUP`, ['exact', 'idcams-control']],
  [`${fn(P, 'RPTPROC')}>executes>${fn(P, 'RPTPROC.SORTSTEP')}`, ['exact', 'jcl-job-step']],
  [`${fn(P, 'RPTPROC.SORTSTEP')}>executes>res:program:SORT`, ['exact', 'jcl-exec-pgm']],
  [`${fn(P, 'RPTPROC.SORTSTEP')}>reads>res:dataset:PROD.ACCT.KSDS`, ['exact', 'jcl-dd-disp']],
  [`${fn(P, 'RPTPROC.SORTSTEP')}>writes>res:dataset:PROD.RPT`, ['exact', 'jcl-dd-disp']],
  [`fn:billing/jcl/BROKEN.jcl#BROKEN>executes>fn:billing/jcl/BROKEN.jcl#BROKEN.S1`, ['exact', 'jcl-job-step']],
  [`fn:billing/jcl/BROKEN.jcl#BROKEN.S1>executes>res:program:IEFBR14`, ['exact', 'jcl-exec-pgm']],
]);

let s: any;
await step('COBOL, JCL, BMS and CSD import as programs, paragraphs, jobs, steps and maps', async () => {
  const res = await app.inject({ method: 'POST', url: '/api/v1/projects/import', payload: { displayName: 'mainframe', files: Object.entries(FILES).map(([p, content]) => ({ path: p, content })) } });
  assert.equal(res.statusCode, 201, res.body.slice(0, 400));
  s = JSON.parse(res.body);
  const by = new Map<string, any>(s.nodes.map((n: any) => [n.id, n]));
  const mod = (p: string) => by.get(`module:${p}`);
  assert.deepEqual([mod(U).label, mod(U).detail.role, mod(U).detail.description], ['ACCTUPDT', 'batch-program', 'Applies the nightly account updates.']);
  assert.deepEqual([mod(O).label, mod(O).detail.role], ['ONLINE1', 'cics-program']);
  assert.deepEqual([mod('billing/cpy/ACCTREC.cpy').detail.role, mod('online/bms/MENUSET.bms').detail.role, mod(J).detail.role, mod(P).detail.role], ['copybook', 'mapset', 'job', 'proc']);
  assert.equal(mod(U).parentId, 'feature:billing', 'type folders (cbl, cpy, jcl) do not become features');
  assert.equal(mod(O).parentId, 'feature:online');
  assert.deepEqual(s.nodes.filter((n: any) => n.parentId === `module:${U}`).map((n: any) => n.label), ['PROCEDURE DIVISION', '1000-INIT', '2000-PROCESS', '2100-UPDATE', '2000-EXIT']);
  assert.equal(by.get(fn(U, '1000-INIT')).detail.description, 'Opens the account file for update.');
  assert.equal(by.get(fn('billing/cbl/DATEUTIL.cbl', 'MAIN-PARA')).detail.exported, true, 'the entry paragraph is the program interface');
  assert.equal(by.get(fn(J, 'NIGHTLY.STEP1')).label, 'STEP1 · ACCTUPDT');
  assert.match(by.get(fn(J, 'NIGHTLY.STEP2')).detail.description, /runs when \(STEP1\.RC = 0\)/);
  assert.equal(by.get(fn('online/bms/MENUSET.bms', 'MAP1')).detail.role, 'map');
  assert.ok(s.languages.find((l: any) => l.id === 'cobol' && l.modules === 7), JSON.stringify(s.languages));
});

await step('Every relationship matches the ground truth exactly, with confidence and rule', async () => {
  const got = new Map<string, [string, string]>(s.edges.filter((e: any) => !(e.kind === 'includes' && e.toId.includes('MISSING'))).map((e: any) => [`${e.fromId}>${e.kind}>${e.toId}`, [e.confidence, e.rule]]));
  const extra = [...got.keys()].filter((k) => !EDGES.has(k));
  const missing = [...EDGES.keys()].filter((k) => !got.has(k));
  assert.deepEqual(extra, [], `unexpected: ${extra.join('\n')}`);
  assert.deepEqual(missing, [], `missing: ${missing.join('\n')}`);
  for (const [k, v] of EDGES) assert.deepEqual(got.get(k), v, k);
});

await step('Statements and branches: EVALUATE, READ phrases, IF and GO TO', async () => {
  const flow = new Set(s.flowEdges.map((e: any) => `${e.fromId}>${e.toId}>${e.kind}`));
  const st = (k: string) => `stmt:${U}#2000-PROCESS/${k}`;
  assert.ok(flow.has(`${st('0')}>${st('0.catch0')}>catch`), 'AT END is a branch of READ');
  assert.ok(flow.has(`${st('0')}>${st('0.then1')}>then`), 'NOT AT END is a branch of READ');
  assert.ok(flow.has(`${st('0.then1')}>${st('0.then1.0')}>body`));
  assert.ok(flow.has(`${st('0')}>${st('1')}>next`));
  assert.ok(flow.has(`${st('1')}>${st('1.then0.0')}>then`));
  const labels = new Map(s.nodes.map((n: any) => [n.id, n.label]));
  assert.equal(labels.get(st('0.catch0')), 'AT END');
  assert.equal(labels.get(st('1.then0.0')), 'GO TO 2000-EXIT');
  const m = (k: string) => `stmt:${O}#MAIN-PARA/${k}`;
  assert.ok(flow.has(`${m('0')}>${m('0.case0')}>case`) && flow.has(`${m('0')}>${m('0.case2')}>case`), 'EVALUATE has three WHEN branches');
  assert.equal(labels.get(m('0.case2')), 'WHEN OTHER');
  const j = (k: string) => `stmt:${J}#NIGHTLY/${k}`;
  assert.ok(flow.has(`${j('0')}>${j('1')}>next`) && flow.has(`${j('1')}>${j('1.then.0')}>then`) && flow.has(`${j('1')}>${j('2')}>next`), 'job flow with IF/THEN');
  assert.equal(labels.get(j('1')), 'IF (STEP1.RC = 0) THEN');
  const df = s.dataFlows.find((d: any) => d.toId === fn('billing/cbl/DATEUTIL.cbl', 'MAIN-PARA'));
  assert.deepEqual(df.bindings, [{ parameter: 'LK-DATE', argument: 'WS-DATE' }], 'CALL USING binds to PROCEDURE DIVISION USING');
});

await step('Findings are real mistakes with exact locations, and nothing else is flagged', async () => {
  const d = s.diagnostics.map((x: any) => `${x.rule}|${x.span.path}:${x.span.startLine}|${x.severity}`).sort();
  assert.deepEqual(d, ['missing-module|billing/cbl/ACCTUPDT.cbl:21|error', 'syntax-error|billing/jcl/BROKEN.jcl:2|error', 'unresolved-reference|billing/cbl/ACCTUPDT.cbl:27|error']);
  const nope = s.diagnostics.find((x: any) => x.rule === 'unresolved-reference');
  assert.match(nope.message, /9999-NOPE/);
  assert.equal(nope.nodeId, `stmt:${U}#PROCEDURE DIVISION/3`);
  assert.equal(s.buildStatus, 'failed');
  assert.equal(s.health[`fn:${J}#NIGHTLY.STEP1`]?.label, 'Potentially affected', 'the job step runs the program with the error');
});

await step('Resources: data sets, tables, transactions and programs outside the folder', async () => {
  const res = s.nodes.filter((n: any) => n.kind === 'resource').map((n: any) => `${n.detail.resourceType}:${n.label}`).sort();
  assert.deepEqual(res, ['dataset:PROD.ACCT.BKUP', 'dataset:PROD.ACCT.KSDS', 'dataset:PROD.RPT', 'program:IDCAMS', 'program:IEFBR14', 'program:SORT', 'table:BILLING.ACCOUNTS', 'table:BILLING.CARDS', 'table:BILLING.CUSTOMERS', 'transaction:ON01']);
  const ksds = s.nodes.find((n: any) => n.id === 'res:dataset:PROD.ACCT.KSDS');
  assert.equal(ksds.detail.description, 'Data set; CICS file ACCTF');
  assert.equal(s.nodes.find((n: any) => n.id === 'res:transaction:ON01').detail.description, 'CICS transaction running ONLINE1');
  assert.ok(s.files.some((x: any) => x.path === 'online/csd/APP.csd'), 'CSD files are imported');
});

const L = 'legacy/cbl/LEGACY1.cbl';
const L2 = 'legacy/cbl/LEGACY2.cbl';
const LJ = 'legacy/jcl/LEGJOB.jcl';
const ADVANCED: Record<string, string> = {
  [L]: fx([
    'IDENTIFICATION DIVISION.',
    'PROGRAM-ID. LEGACY1.',
    'DATA DIVISION.',
    'WORKING-STORAGE SECTION.',
    "01  WS-QNAME      PIC X(48) VALUE 'ACCT.EVENTS'.",
    "01  WS-FUNC       PIC X(4) VALUE 'GU'.",
    '01  WS-SSA.',
    "    05 FILLER     PIC X(9) VALUE 'ACCTSEG '.",
    '01  WS-IO         PIC X(100).',
    '01  WS-COMM       PIC X(20).',
    '01  WS-HCONN      PIC S9(9) BINARY.',
    'LINKAGE SECTION.',
    '01  PCB-MASK      PIC X(10).',
    'PROCEDURE DIVISION.',
    '0000-START.',
    '    ALTER 1000-SWITCH TO PROCEED TO 3000-ALT',
    '    MOVE SPACES TO WS-IO.',
    '2000-STEP.',
    "    EXEC CICS LINK PROGRAM('LEGACY2') COMMAREA(WS-COMM) END-EXEC",
    "    CALL 'MQPUT' USING WS-HCONN WS-IO",
    "    CALL 'CBLTDLI' USING WS-FUNC PCB-MASK WS-IO WS-SSA",
    '    GOBACK.',
    '1000-SWITCH.',
    '    GO TO 2500-NORMAL.',
    '2500-NORMAL.',
    '    EXIT.',
    '3000-ALT.',
    '    EXIT.',
  ]),
  [L2]: fx(['IDENTIFICATION DIVISION.', 'PROGRAM-ID. LEGACY2.', 'PROCEDURE DIVISION.', '    EXEC CICS RETURN END-EXEC.']),
  [LJ]: [
    '//LEGJOB   JOB CLASS=A',
    '//TSOSTEP  EXEC PGM=IKJEFT01',
    '//SYSTSIN  DD *',
    '  DSN SYSTEM(DB2P)',
    '  RUN PROGRAM(LEGACY1) PLAN(LEGPLAN)',
    '  END',
    '/*',
    "//IMSSTEP  EXEC PGM=DFSRRC00,PARM='DLI,LEGACY1,LEGPSB'",
    '//NOPGM    EXEC REGION=0M',
    '',
  ].join('\n'),
};
const ADVANCED_EDGES = new Map<string, [string, string]>([
  [`${fn(L, '0000-START')}>calls>${fn(L, '2000-STEP')}`, ['exact', 'cobol-fall-through']],
  [`${fn(L, '1000-SWITCH')}>calls>${fn(L, '2500-NORMAL')}`, ['exact', 'cobol-go-to']],
  [`${fn(L, '1000-SWITCH')}>calls>${fn(L, '3000-ALT')}`, ['inferred', 'cobol-alter']],
  [`${fn(L, '2000-STEP')}>calls>${fn(L2, 'PROCEDURE DIVISION')}`, ['exact', 'cics-link']],
  [`${fn(L, '2000-STEP')}>sends>res:queue:mq/ACCT.EVENTS`, ['exact', 'cobol-mq-object-name']],
  [`${fn(L, '2000-STEP')}>reads>res:table:ims/ACCTSEG`, ['inferred', 'ims-dli-call-ssa']],
  [`${fn(LJ, 'LEGJOB')}>executes>${fn(LJ, 'LEGJOB.TSOSTEP')}`, ['exact', 'jcl-job-step']],
  [`${fn(LJ, 'LEGJOB')}>executes>${fn(LJ, 'LEGJOB.IMSSTEP')}`, ['exact', 'jcl-job-step']],
  [`${fn(LJ, 'LEGJOB')}>executes>${fn(LJ, 'LEGJOB.NOPGM')}`, ['exact', 'jcl-job-step']],
  [`${fn(LJ, 'LEGJOB.TSOSTEP')}>executes>res:program:IKJEFT01`, ['exact', 'jcl-exec-pgm']],
  [`${fn(LJ, 'LEGJOB.TSOSTEP')}>executes>${fn(L, '0000-START')}`, ['inferred', 'jcl-tso-run-program']],
  [`${fn(LJ, 'LEGJOB.IMSSTEP')}>executes>res:program:DFSRRC00`, ['exact', 'jcl-exec-pgm']],
  [`${fn(LJ, 'LEGJOB.IMSSTEP')}>executes>${fn(L, '0000-START')}`, ['inferred', 'jcl-ims-region']],
]);

await step('ALTER, fall-through, CICS LINK, MQ, IMS DL/I, TSO and IMS regions match the ground truth', async () => {
  const res = await app.inject({ method: 'POST', url: '/api/v1/projects/import', payload: { displayName: 'mainframe-advanced', files: Object.entries(ADVANCED).map(([p, content]) => ({ path: p, content })) } });
  assert.equal(res.statusCode, 201, res.body.slice(0, 400));
  const a = JSON.parse(res.body);
  const got = new Map<string, [string, string]>(a.edges.map((e: any) => [`${e.fromId}>${e.kind}>${e.toId}`, [e.confidence, e.rule]]));
  const extra = [...got.keys()].filter((k) => !ADVANCED_EDGES.has(k));
  const missing = [...ADVANCED_EDGES.keys()].filter((k) => !got.has(k));
  assert.deepEqual(extra, [], `unexpected: ${extra.join('\n')}`);
  assert.deepEqual(missing, [], `missing: ${missing.join('\n')}`);
  for (const [k, v] of ADVANCED_EDGES) assert.deepEqual(got.get(k), v, k);
  const link = a.dataFlows.find((d: any) => d.toId === fn(L2, 'PROCEDURE DIVISION'));
  assert.deepEqual(link.bindings, [{ parameter: 'DFHCOMMAREA', argument: 'WS-COMM' }], 'LINK COMMAREA is the data passed');
  const d = a.diagnostics.map((x: any) => `${x.rule}|${x.span.path}:${x.span.startLine}|${x.severity}`);
  assert.deepEqual(d, [`syntax-error|${LJ}:9|error`], 'only the step without a program is flagged');
  assert.match(a.diagnostics[0].message, /NOPGM names no program/);
  const kinds = a.nodes.filter((n: any) => n.kind === 'resource').map((n: any) => `${n.detail.resourceType}:${n.label}`).sort();
  assert.deepEqual(kinds, ['program:DFSRRC00', 'program:IKJEFT01', 'queue:ACCT.EVENTS', 'table:ACCTSEG']);
});

await app.close();
await fs.rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.error ? `\n      ${r.error}` : ''}`);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
