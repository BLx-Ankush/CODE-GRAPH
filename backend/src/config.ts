import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
/**
 * The folder holding sample/ and src/checks/. Normally the parent of src/. A bundled deployment (Vercel)
 * may run this module from another place, so the first candidate that has the sample wins.
 */
const backendRoot =
  [path.resolve(here, '..'), here, process.cwd(), path.join(process.cwd(), 'backend')].find((d) => fs.existsSync(path.join(d, 'sample', 'shop', 'codegraph.json'))) ??
  path.resolve(here, '..');
const envFile = path.join(backendRoot, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

// On Vercel the filesystem is read-only apart from the instance's own temporary folder, which does not persist.
const dataDir = process.env.DATA_DIR ?? (process.env.VERCEL ? path.join(os.tmpdir(), 'codegraph-data') : path.join(os.homedir(), '.codegraph-data'));

/** Browser origins allowed to call the API: the Vite dev server and `vite preview`, plus ALLOWED_ORIGINS (comma-separated). Same-origin requests are always allowed. */
const allowedOrigins = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
  ...(process.env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean),
];

export const config = {
  backendRoot,
  port: Number(process.env.PORT ?? 8787),
  host: process.env.HOST ?? '127.0.0.1',
  dataDir,
  allowedOrigins,
  sampleDir: path.join(backendRoot, 'sample', 'shop'),
  sampleChecksDir: path.join(backendRoot, 'sample', 'shop-checks'),
  reporterPath: path.join(backendRoot, 'src', 'checks', 'reporter.mjs'),
  ai: {
    mode: (process.env.AI_MODE === 'recorded' ? 'recorded' : 'live') as 'live' | 'recorded',
    baseUrl: process.env.AI_BASE_URL ?? 'https://generativelanguage.googleapis.com/v1beta',
    model: process.env.AI_MODEL ?? 'gemini-flash-latest',
    fallbackModel: process.env.AI_FALLBACK_MODEL ?? 'gemini-flash-lite-latest',
    apiKey: process.env.AI_API_KEY ?? process.env.GEMINI_API_KEY ?? '',
    timeoutMs: Number(process.env.AI_TIMEOUT_MS ?? 120000),
  },
  limits: { maxFiles: Number(process.env.MAX_FILES ?? 5000), maxBytes: Number(process.env.MAX_MIB ?? 50) * 1024 * 1024 },
  testTimeoutMs: Number(process.env.TEST_TIMEOUT_MS ?? 15000),
  /** npm installs for imported projects (project/deps.ts). DEPS_INSTALL=off analyzes without packages. */
  deps: {
    enabled: process.env.DEPS_INSTALL !== 'off',
    dir: process.env.DEPS_DIR ?? path.join(dataDir, 'deps'),
    timeoutMs: Number(process.env.DEPS_TIMEOUT_MS ?? 240000),
  },
};

export const liveConfigured = () => config.ai.mode === 'live' && config.ai.apiKey.length > 0;
