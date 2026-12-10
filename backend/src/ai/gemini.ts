import { config } from '../config.js';

/** Messages may quote the provider's response; the key never appears in them, even if the provider echoes it. */
const scrub = (text: string) => (config.ai.apiKey.length >= 4 ? text.split(config.ai.apiKey).join('[redacted]') : text);

export class ProviderError extends Error {
  constructor(message: string, public retryable = false, public fallback = retryable, public cooldownMs = 0) {
    super(scrub(message));
  }
}
export class OutputError extends Error {}

export function parseJsonLoose(text: string): unknown {
  let t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try {
    return JSON.parse(t);
  } catch {
    const a = t.indexOf('{');
    const b = t.lastIndexOf('}');
    if (a >= 0 && b > a) {
      try {
        return JSON.parse(t.slice(a, b + 1));
      } catch {}
    }
    throw new OutputError('The response was not valid JSON.');
  }
}

export async function geminiJson(system: string, user: string, jsonSchema: object | null, model = config.ai.model): Promise<unknown> {
  const url = `${config.ai.baseUrl.replace(/\/$/, '')}/models/${encodeURIComponent(model)}:generateContent`;
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts: [{ text: user }] }],
    generationConfig: { responseMimeType: 'application/json', temperature: 0.2, ...(jsonSchema ? { responseJsonSchema: jsonSchema } : {}) },
  };
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': config.ai.apiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(config.ai.timeoutMs),
    });
  } catch (e: any) {
    throw new ProviderError(`Gemini request failed: ${e.name === 'TimeoutError' ? `timed out after ${config.ai.timeoutMs} ms` : e.message}`, e.name !== 'TimeoutError');
  }
  const text = await res.text();
  if (!res.ok) {
    if (res.status === 400 && jsonSchema && /schema/i.test(text)) return geminiJson(system, user, null, model);
    throw new ProviderError(`Gemini returned HTTP ${res.status}: ${text.replace(/\s+/g, ' ').slice(0, 300)}`, [500, 502, 503, 504].includes(res.status), [429, 500, 502, 503, 504].includes(res.status), res.status === 429 ? Math.max(120_000, Number(/"retryDelay":\s*"(\d+(?:\.\d+)?)s"/.exec(text)?.[1] ?? 0) * 1000) : 0);
  }
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ProviderError('Gemini returned a non-JSON envelope.');
  }
  const parts: any[] = data.candidates?.[0]?.content?.parts ?? [];
  const out = parts.filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('');
  if (!out) throw new ProviderError(`Gemini returned no content (finishReason ${data.candidates?.[0]?.finishReason ?? data.promptFeedback?.blockReason ?? 'unknown'}).`);
  return parseJsonLoose(out);
}
