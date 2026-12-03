export default async function* reporter(source) {
  for await (const e of source) {
    if (e.type !== 'test:pass' && e.type !== 'test:fail') continue;
    if (e.data.details?.type === 'suite') continue;
    const err = e.data.details?.error;
    const c = err?.cause ?? err;
    const safe = (v) => {
      try {
        return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
      } catch {
        return String(v);
      }
    };
    yield JSON.stringify({
      type: e.type,
      name: e.data.name,
      nesting: e.data.nesting,
      error: c ? { message: String(c.message ?? c).slice(0, 600), expected: safe(c.expected), actual: safe(c.actual), code: c.code ?? null } : null,
    }) + '\n';
  }
}
