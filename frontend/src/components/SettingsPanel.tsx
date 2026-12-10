// Settings drawer: the AI provider key and models. The key the user types lives only in this component's
// state until it is sent; the service tests it with the provider before it replaces the current one and
// never sends it back, so the drawer shows only where the key came from and its last four characters.
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Button, Callout } from '@openuidev/react-ui';
import { Eye, EyeOff } from 'lucide-react';
import { ApiError } from '@/api/client';
import type { AiSettings, AiSettingsResult, AiSettingsUpdate } from '@/api/routes';
import { useStore } from '@/state/store';
import { ToneTag, type Tone } from './workspace/ui';

type Busy = 'load' | 'save' | 'test' | 'models' | 'remove' | 'skip' | null;
interface Result {
  tone: Tone;
  text: string;
}

const message = (err: unknown) => (err instanceof ApiError ? err.message : err instanceof Error ? err.message : String(err));
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');

function KeyStatus({ s }: { s: AiSettings }) {
  const { key } = s;
  const tag = !key.configured ? <ToneTag tone="neutral" text="No key" /> : s.liveConfigured ? <ToneTag tone="success" text="AI live" /> : <ToneTag tone="warning" text="Key set · recorded mode" />;
  const where =
    key.source === 'settings' ? `Saved in Settings${key.updatedAt ? ` on ${when(key.updatedAt)}` : ''}` : key.source === 'environment' ? 'From the environment (AI_API_KEY in backend/.env)' : 'Explorer and Builder are off until a key is added.';
  return (
    <div className="cg-settings__status" data-testid="settings-key-status">
      {tag}
      {key.configured && <span className="cg-settings__hint">Key ending {key.hint?.replace('…', '')}</span>}
      <span className="cg-muted cg-small">{where}</span>
    </div>
  );
}

export function SettingsPanel() {
  const open = useStore((s) => s.settingsOpen);
  const close = useStore((s) => s.closeSettings);
  const client = useStore((s) => s.client);
  const changed = useStore((s) => s.aiSettingsChanged);
  const [settings, setSettings] = useState<AiSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [key, setKey] = useState('');
  const [reveal, setReveal] = useState(false);
  const [model, setModel] = useState('');
  const [fallback, setFallback] = useState('');
  const [busy, setBusy] = useState<Busy>(null);
  const [result, setResult] = useState<Result | null>(null);
  /** A change the provider could not be reached to test; the user may save it untested. */
  const [pending, setPending] = useState<AiSettingsUpdate | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const adopt = useCallback((s: AiSettings) => {
    setSettings(s);
    setModel(s.model);
    setFallback(s.fallbackModel);
  }, []);

  useEffect(() => {
    if (!open) {
      // Nothing typed survives closing the drawer.
      setKey('');
      setReveal(false);
      setPending(null);
      setConfirmRemove(false);
      setResult(null);
      return;
    }
    ref.current?.focus();
    let live = true;
    setBusy('load');
    setLoadError(null);
    client
      .aiSettings()
      .then((s) => live && adopt(s))
      .catch((e) => live && setLoadError(message(e)))
      .finally(() => live && setBusy(null));
    return () => {
      live = false;
    };
  }, [open, client, adopt]);

  if (!open) return null;

  const editable = !!settings?.editable;
  const modelsDirty = !!settings && (model.trim() !== settings.model || fallback.trim() !== settings.fallbackModel);

  async function run(kind: Exclude<Busy, null>, body: AiSettingsUpdate, done: (r: AiSettingsResult) => string) {
    setBusy(kind);
    setResult(null);
    setConfirmRemove(false);
    try {
      const r = await client.updateAiSettings(body);
      adopt(r.settings);
      setPending(null);
      setResult({ tone: r.test?.status === 'rate-limited' ? 'warning' : 'success', text: done(r) });
      await changed();
      return true;
    } catch (e) {
      setPending(e instanceof ApiError && e.code === 'KEY_TEST_UNREACHABLE' ? body : null);
      setResult({ tone: 'danger', text: message(e) });
      return false;
    } finally {
      setBusy(null);
    }
  }

  const saveKey = async (e: FormEvent) => {
    e.preventDefault();
    const apiKey = key.trim();
    if (!apiKey || busy) return;
    const ok = await run('save', { apiKey }, (r) => `${r.test?.message ?? 'Saved.'} The new key is in use now.`);
    if (ok) {
      setKey('');
      setReveal(false);
    }
  };

  const saveModels = () => {
    if (!settings || !modelsDirty || busy) return;
    const body: AiSettingsUpdate = {};
    if (model.trim() !== settings.model) body.model = model.trim();
    if (fallback.trim() !== settings.fallbackModel) body.fallbackModel = fallback.trim();
    void run('models', body, (r) => `Models saved: ${r.settings.model}${r.settings.fallbackModel ? `, falling back to ${r.settings.fallbackModel}` : ''}.`);
  };

  const saveUntested = async () => {
    if (!pending) return;
    const ok = await run('skip', { ...pending, verify: false }, () => 'Saved without testing. The first AI request will show whether it works.');
    if (ok && pending.apiKey) {
      setKey('');
      setReveal(false);
    }
  };

  const testCurrent = async () => {
    setBusy('test');
    setResult(null);
    try {
      const r = await client.testAiSettings();
      adopt(r.settings);
      if (r.test) setResult({ tone: r.test.ok ? (r.test.status === 'rate-limited' ? 'warning' : 'success') : 'danger', text: `${r.test.message}${r.test.latencyMs !== null ? ` (${r.test.latencyMs} ms)` : ''}` });
    } catch (e) {
      setResult({ tone: 'danger', text: message(e) });
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    setBusy('remove');
    setResult(null);
    try {
      const s = await client.removeAiKey();
      adopt(s);
      setConfirmRemove(false);
      setResult({ tone: 'info', text: s.key.configured ? `Saved key removed. The key from the environment (ending ${s.key.hint?.replace('…', '')}) is in use now.` : 'Saved key removed. No key is set, so Explorer and Builder are off.' });
      await changed();
    } catch (e) {
      setResult({ tone: 'danger', text: message(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="cg-drawer-wrap" onClick={(e) => e.target === e.currentTarget && close()}>
      <div
        className="cg-drawer cg-settings"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        tabIndex={-1}
        ref={ref}
        data-testid="settings"
        onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), close())}
      >
        <header className="cg-drawer__head">
          <div>
            <h2 id="settings-title">Settings</h2>
            <p className="cg-muted cg-small">The AI provider behind Explorer and Builder. Importing, the map and source navigation work without a key.</p>
          </div>
          <Button size="small" variant="tertiary" onClick={close} data-testid="settings-close">
            Close
          </Button>
        </header>

        <div className="cg-drawer__body">
          {busy === 'load' && !settings && <p className="cg-muted" role="status">Loading settings…</p>}
          {loadError && <Callout variant="danger" title="Settings unavailable" description={loadError} />}
          {settings && !editable && settings.readOnlyReason && <Callout variant="warning" title="Read-only here" description={settings.readOnlyReason} data-testid="settings-readonly" />}

          {settings && (
            <section className="cg-settings__section" aria-labelledby="settings-key-title">
              <h3 id="settings-key-title" className="cg-subhead">
                Google Gemini API key
              </h3>
              <KeyStatus s={settings} />
              {settings.mode === 'recorded' && <p className="cg-small cg-muted">The service runs with AI_MODE=recorded, so it answers from recordings even with a key.</p>}

              <form className="cg-stack-sm" onSubmit={saveKey}>
                <label className="cg-label" htmlFor="settings-key">
                  {settings.key.configured ? 'Replace with a new key' : 'Add a key'}
                </label>
                <div className="cg-settings__keyrow">
                  <input
                    id="settings-key"
                    className="cg-input"
                    type={reveal ? 'text' : 'password'}
                    autoComplete="off"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    value={key}
                    onChange={(e) => setKey(e.target.value)}
                    placeholder="Paste the key"
                    disabled={!editable || !!busy}
                    aria-describedby="settings-key-help"
                    data-testid="settings-key-input"
                  />
                  <button type="button" className="cg-icon-btn" aria-label={reveal ? 'Hide key' : 'Show key'} aria-pressed={reveal} onClick={() => setReveal((r) => !r)} disabled={!key}>
                    {reveal ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                </div>
                <p id="settings-key-help" className="cg-muted cg-small">
                  The new key is tested with Gemini first and replaces the current one only if Gemini accepts it. It is stored on this computer in <code>{settings.storage}</code> and is never shown again, only its last four characters. Create a key in Google AI Studio.
                </p>
                <div className="cg-inline">
                  <Button size="small" variant="primary" type="submit" disabled={!editable || !key.trim() || !!busy} data-testid="settings-save-key">
                    {busy === 'save' ? 'Testing…' : 'Test and save'}
                  </Button>
                  <Button size="small" variant="secondary" type="button" onClick={() => void testCurrent()} disabled={!settings.key.configured || !!busy} data-testid="settings-test-key">
                    {busy === 'test' ? 'Testing…' : 'Test current key'}
                  </Button>
                  {settings.key.source === 'settings' &&
                    editable &&
                    (confirmRemove ? (
                      <span className="cg-inline cg-settings__confirm" role="group" aria-label="Confirm removal">
                        <span className="cg-small">Remove the saved key?</span>
                        <Button size="small" variant="secondary" buttonType="destructive" onClick={() => void remove()} disabled={!!busy} data-testid="settings-remove-confirm">
                          Remove
                        </Button>
                        <Button size="small" variant="tertiary" onClick={() => setConfirmRemove(false)}>
                          Cancel
                        </Button>
                      </span>
                    ) : (
                      <Button size="small" variant="tertiary" onClick={() => setConfirmRemove(true)} disabled={!!busy} data-testid="settings-remove-key">
                        Remove saved key
                      </Button>
                    ))}
                </div>
              </form>
            </section>
          )}

          {settings && (
            <section className="cg-settings__section" aria-labelledby="settings-models-title">
              <h3 id="settings-models-title" className="cg-subhead">
                Models
              </h3>
              <div className="cg-settings__grid">
                <label className="cg-label" htmlFor="settings-model">
                  Primary model
                </label>
                <input id="settings-model" className="cg-input" value={model} onChange={(e) => setModel(e.target.value)} disabled={!editable || !!busy} spellCheck={false} data-testid="settings-model" />
                <label className="cg-label" htmlFor="settings-fallback">
                  Fallback model
                </label>
                <input id="settings-fallback" className="cg-input" value={fallback} onChange={(e) => setFallback(e.target.value)} disabled={!editable || !!busy} spellCheck={false} placeholder="None" data-testid="settings-fallback" />
              </div>
              <p className="cg-muted cg-small">The fallback answers while the primary model is rate-limited or unavailable. A new primary model is checked with the current key before it is saved.</p>
              <div>
                <Button size="small" variant="secondary" onClick={saveModels} disabled={!editable || !modelsDirty || !!busy} data-testid="settings-save-models">
                  {busy === 'models' ? 'Checking…' : 'Save models'}
                </Button>
              </div>
            </section>
          )}

          <div aria-live="polite" className="cg-stack-sm">
            {result && (
              <p className={`cg-settings__result is-${result.tone}`} data-testid="settings-result">
                {result.text}
              </p>
            )}
            {pending && (
              <span>
                <Button size="small" variant="secondary" onClick={() => void saveUntested()} disabled={!!busy} data-testid="settings-save-untested">
                  {busy === 'skip' ? 'Saving…' : 'Save without testing'}
                </Button>
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
