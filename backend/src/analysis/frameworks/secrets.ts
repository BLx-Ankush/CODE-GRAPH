// Secret values are replaced before a file is stored, analyzed, shown or sent to a model. Only the value goes:
// the key, the file and the line stay, so the map can still say where a password or token is configured.

export const MASK = '********';

const SECRET_WORDS = new Set(['password', 'passwd', 'pwd', 'secret', 'token', 'apikey', 'credential', 'credentials', 'privatekey', 'passphrase', 'secretkey', 'accesskey', 'clientsecret', 'authkey', 'signingkey', 'encryptionkey', 'masterkey']);
const SECRET_PAIRS = new Set(['api key', 'access key', 'private key', 'client secret', 'secret key', 'auth key', 'signing key', 'encryption key', 'master key', 'session key']);
/** A name ending in one of these describes the secret (where it goes, how long it lasts), it does not hold one. */
const DESCRIBES = new Set(['url', 'uri', 'endpoint', 'path', 'file', 'dir', 'type', 'name', 'header', 'field', 'param', 'length', 'len', 'expiry', 'expires', 'expiration', 'ttl', 'lifetime', 'timeout', 'minutes', 'seconds', 'hours', 'days', 'algorithm', 'alg', 'prefix', 'scheme', 'location', 'label', 'placeholder', 'pattern', 'regex', 'format', 'mode', 'policy', 'validity', 'required', 'enabled', 'min', 'max', 'reset', 'hash', 'hashed', 'confirm', 'confirmation', 'input', 'form', 'id', 'key', 'store', 'provider', 'version', 'error', 'message']);

/** Whether a key or variable name says its value is a secret: `jwt.secret`, `DB_PASSWORD`, `apiKey`, `client-secret`. */
export function isSecretName(name: string): boolean {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (!words.length) return false;
  const last = words[words.length - 1];
  if (DESCRIBES.has(last) && !SECRET_WORDS.has(last) && !(last === 'key' && words.length > 1 && SECRET_PAIRS.has(`${words[words.length - 2]} key`))) return false;
  if (words.some((w) => SECRET_WORDS.has(w))) return true;
  for (let i = 0; i + 1 < words.length; i++) if (SECRET_PAIRS.has(`${words[i]} ${words[i + 1]}`)) return true;
  return false;
}

/** Values that name or describe a secret rather than being one: placeholders, env names, numbers, plain URLs. */
function harmless(v: string): boolean {
  const s = v.trim();
  if (!s || s === MASK) return true;
  if (/^(true|false|null|none|nil|~|yes|no)$/i.test(s)) return true;
  if (/^\d+(\.\d+)?[smhdwy]?$/i.test(s)) return true;
  if (/^[A-Z][A-Z0-9_]*$/.test(s)) return true;
  if (/^\$\{[^}]*\}$|^\{\{[^}]*\}\}$|^%\([^)]*\)s$|^<[^>]+>$/.test(s)) return true;
  if (/^https?:\/\/[^@\s]+$/i.test(s)) return true;
  if (/^(bearer|basic|digest|jwt|oauth2?|hs256|hs384|hs512|rs256|rs512|es256|password|secret|token|client_credentials|authorization_code|refresh_token)$/i.test(s)) return true;
  return false;
}

/** `${DB_PASSWORD:dev}` (Spring) and `${DB_PASSWORD:-dev}` (Compose) keep the variable and mask the default; `${X:?msg}` is an error text. */
function maskValue(v: string): string {
  const t = v.trim();
  if (/^\$\{[\w.\-]+:?\?[^}]*\}$/.test(t)) return v;
  const ph = /^\$\{([\w.\-]+)(:-|-|:)(.*)\}$/.exec(t);
  if (ph) return ph[3] && !harmless(ph[3]) ? `\${${ph[1]}${ph[2]}${MASK}}` : v;
  return harmless(v) ? v : MASK;
}

/** Credentials inside URLs and well-known token formats are masked wherever they appear. */
const ANYWHERE: [RegExp, (m: string, ...g: string[]) => string][] = [
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^:/\s@'"]+:)([^@\s/'"]+)(@)/gi, (_m, a, b, c) => (b === MASK || /^\$\{.*\}$/.test(b) ? `${a}${b}${c}` : `${a}${MASK}${c}`)],
  [/-----BEGIN ([A-Z ]*)PRIVATE KEY-----[\s\S]*?-----END \1PRIVATE KEY-----/g, (_m, k) => `-----BEGIN ${k}PRIVATE KEY-----${MASK}-----END ${k}PRIVATE KEY-----`],
  [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, () => MASK],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, () => MASK],
  [/\b(ghp|gho|ghu|ghs|ghr)_[0-9A-Za-z]{36}\b/g, () => MASK],
  [/\bgithub_pat_[0-9A-Za-z_]{40,}\b/g, () => MASK],
  [/\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g, () => MASK],
  [/\bsk-(?:proj-|live-|test-)?[0-9A-Za-z_-]{20,}\b/g, () => MASK],
];

const CONFIG_FILE = /\.(properties|ya?ml|toml|ini|cfg|conf|env)$/i;
const CODE_FILE = /\.(py|pyw|ipynb|java|kt|kts|scala|groovy|ts|tsx|mts|cts|js|jsx|mjs|cjs|go|cs|rb|php|rs|swift)$/i;

function maskConfigLine(line: string, count: () => void): string {
  if (/^\s*[#!;]/.test(line) || /^\s*\/\//.test(line)) return line;
  const kv = /^(\s*(?:-\s+)?)(["']?)([\w.\-[\]]+)\2(\s*[:=]\s*|\s+=\s+)(["']?)(.*?)\5(\s*(?:#.*)?)$/.exec(line);
  if (!kv) return line;
  const [, lead, q, key, sep, vq, value, tail] = kv;
  if (!value || /^[|>&*{[]/.test(value) || !isSecretName(key)) return line;
  const masked = maskValue(value);
  if (masked === value) return line;
  count();
  return `${lead}${q}${key}${q}${sep}${vq}${masked}${vq}${tail}`;
}

/** `password = "x"`, `apiKey: 'x'`, `"SECRET_KEY": "x"`, `String token = "x";` in source code. */
const CODE_ASSIGN = /(\b[A-Za-z_$][\w$]*)(\s*(?::\s*[\w$<>[\]|. ]+?)?\s*(?:=|:)\s*)([rbuf]{0,2})(['"`])((?:(?!\4)[^\\\n]|\\.){1,400})\4/g;
const CODE_QUOTED_KEY = /(['"])([\w.\-]+)\1(\s*:\s*)(['"])((?:(?!\4)[^\\\n]|\\.){1,400})\4/g;

export function maskSecrets(path: string, content: string): { content: string; masked: number } {
  let masked = 0;
  const count = () => masked++;
  let out = content;
  for (const [re, fn] of ANYWHERE) {
    out = out.replace(re, (...a: string[]) => {
      const r = fn(...(a as [string, ...string[]]));
      if (r !== a[0]) count();
      return r;
    });
  }
  if (CONFIG_FILE.test(path)) {
    out = out.split('\n').map((l) => maskConfigLine(l, count)).join('\n');
  } else if (CODE_FILE.test(path)) {
    const replace = (m: string, name: string, sep: string, prefix: string, q: string, value: string) => {
      if (sep.includes('==') || !isSecretName(name) || value.includes('${') || (/f/i.test(prefix) && value.includes('{')) || harmless(value)) return m;
      count();
      return `${name}${sep}${prefix}${q}${MASK}${q}`;
    };
    out = out.replace(CODE_ASSIGN, (m, name, sep, prefix, q, value) => replace(m, name, sep, prefix, q, value));
    out = out.replace(CODE_QUOTED_KEY, (m, kq, key, sep, q, value) => {
      if (!isSecretName(key) || value.includes('${') || harmless(value)) return m;
      count();
      return `${kq}${key}${kq}${sep}${q}${MASK}${q}`;
    });
  } else if (/\.xml$/i.test(path)) {
    out = out.replace(/(<property\s+name=")([^"]+)("\s+value=")([^"]*)(")/g, (m, a, name, b, value, c) => {
      if (!isSecretName(name) || harmless(value)) return m;
      count();
      return `${a}${name}${b}${MASK}${c}`;
    });
  }
  return { content: out, masked };
}
