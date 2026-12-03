import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envFile = path.join(backendRoot, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const dataDir = process.env.DATA_DIR ?? path.join(os.homedir(), '.codegraph-data');

export const config = {
  backendRoot,
  port: Number(process.env.PORT ?? 8787),
  host: process.env.HOST ?? '127.0.0.1',
  dataDir,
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
  limits: { maxFiles: 500, maxBytes: 10 * 1024 * 1024 },
  testTimeoutMs: Number(process.env.TEST_TIMEOUT_MS ?? 15000),
  /** npm installs for imported projects (project/deps.ts). DEPS_INSTALL=off analyzes without packages. */
  deps: {
    enabled: process.env.DEPS_INSTALL !== 'off',
    dir: process.env.DEPS_DIR ?? path.join(dataDir, 'deps'),
    timeoutMs: Number(process.env.DEPS_TIMEOUT_MS ?? 240000),
  },
};

export const liveConfigured = () => config.ai.mode === 'live' && config.ai.apiKey.length > 0;
