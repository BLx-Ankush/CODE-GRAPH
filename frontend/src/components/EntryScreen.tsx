import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { Button, Callout } from '@openuidev/react-ui';
import { ArrowRight, FolderOpen, Loader2, Settings, Store, Trash2 } from 'lucide-react';
import type { ProjectSummary } from '@/api/routes';
import { LANGUAGES } from '@/graph/languages';
import { useGlassPane } from '@/lib/glass/registry';
import { cls } from '@/lib/motion';
import { useStore } from '@/state/store';
import { JobStatus } from './JobStatus';
import { Tag } from '@openuidev/react-ui';

const ExampleDataTag = () => <Tag size="sm" variant="warning" text="Example data" />;
import { useFolderPicker } from './FolderPicker';

/**
 * One entry action as a glass bento card: the WebGL backdrop refracts under it, a soft
 * spotlight follows the pointer (fine pointers only) and the card presses in on click.
 */
function BentoAction({ title, body, cta, icon, onClick, disabled, testId, primary }: { title: string; body: string; cta: string; icon: ReactNode; onClick: () => void; disabled?: boolean; testId: string; primary?: boolean }) {
  const ref = useRef<HTMLButtonElement>(null);
  useGlassPane(ref, { radius: 16, strength: primary ? 1 : 0.8 });
  const spot = (e: PointerEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    e.currentTarget.style.setProperty('--mx', `${e.clientX - r.left}px`);
    e.currentTarget.style.setProperty('--my', `${e.clientY - r.top}px`);
  };
  return (
    <button ref={ref} type="button" className={cls('cg-bento__card', primary && 'is-primary')} onClick={onClick} onPointerMove={spot} disabled={disabled} data-testid={testId}>
      <span className="cg-bento__icon" aria-hidden="true">
        {icon}
      </span>
      <span className="cg-bento__title">{title}</span>
      <span className="cg-bento__body">{body}</span>
      <span className="cg-bento__cta" aria-hidden="true">
        {cta} <ArrowRight size={14} />
      </span>
    </button>
  );
}

export function ConnectionStatus() {
  const connection = useStore((s) => s.connection);
  const client = useStore((s) => s.client);
  const checkConnection = useStore((s) => s.checkConnection);
  const useExamples = useStore((s) => s.useExamples);
  const useLive = useStore((s) => s.useLive);

  if (client.kind === 'example') {
    return (
      <Callout
        variant="warning"
        data-testid="example-callout"
        title={<span className="cg-inline">Example data <ExampleDataTag /></span>}
        description={
          <span className="cg-stack-sm">
            <span>Screens are reading the backend's recorded responses from backend/examples, not analyzing your files.</span>
            <span>
              <Button size="small" variant="secondary" onClick={useLive}>
                Switch to the live service
              </Button>
            </span>
          </span>
        }
      />
    );
  }
  if (connection.status === 'checking') {
    return <p className="cg-muted" role="status">Connecting to the live service at {client.baseUrl}…</p>;
  }
  if (connection.status === 'offline') {
    return (
      <Callout
        variant="danger"
        data-testid="offline-callout"
        title="Live service unavailable"
        description={
          <span className="cg-stack-sm">
            <span>{connection.message}</span>
            <span>Start it with <code>cd backend &amp;&amp; npm run demo</code>, then retry. Or continue with the backend's recorded example responses.</span>
            <span className="cg-inline">
              <Button size="small" variant="primary" onClick={() => void checkConnection()}>
                Retry
              </Button>
              <Button size="small" variant="secondary" onClick={useExamples} data-testid="try-example">
                Try example
              </Button>
            </span>
          </span>
        }
      />
    );
  }
  const h = connection.health;
  return (
    <p className="cg-muted" role="status" data-testid="live-status">
      Live service connected at {client.baseUrl} · {h?.compiler}
      {' · '}
      {h?.ai.liveConfigured ? (
        `AI live (${h.ai.model})`
      ) : (
        <>
          AI off (navigation and diagnosis need no model).{' '}
          <button type="button" className="cg-linkish" onClick={() => useStore.getState().openSettings()} data-testid="status-add-key">
            Add an API key
          </button>
        </>
      )}
    </p>
  );
}

/** When an import was made, so two imports of the same folder can be told apart. */
function importedAt(iso: string) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/**
 * The projects the service holds. Imported ones can be removed: the confirmation opens under the row,
 * and removing deletes only CodeGraph's copy and history, never the folder the project was read from.
 */
function RecentProjects({ disabled }: { disabled: boolean }) {
  const recent = useStore((s) => s.recent);
  const openProject = useStore((s) => s.openProject);
  const removeProject = useStore((s) => s.removeProject);
  const [confirm, setConfirm] = useState<{ id: string; removing: boolean; error?: string } | null>(null);
  const [status, setStatus] = useState('');
  const listRef = useRef<HTMLUListElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  useGlassPane(cardRef, { radius: 16, strength: 0.7 });

  // Focus moves after React has re-rendered the list (the confirmation mounts, or a row disappears).
  const focusLater = (find: (list: HTMLUListElement) => HTMLElement | null | undefined) =>
    requestAnimationFrame(() => {
      const list = listRef.current;
      if (list) find(list)?.focus();
    });
  const trashOf = (list: HTMLUListElement, id: string) => list.querySelector<HTMLElement>(`[data-testid="remove-project"][data-project="${CSS.escape(id)}"]`);

  const ask = (p: ProjectSummary) => {
    setStatus('');
    setConfirm({ id: p.projectId, removing: false });
    focusLater((list) => list.querySelector<HTMLElement>('[data-testid="cancel-remove"]'));
  };
  const cancel = (id: string) => {
    setConfirm(null);
    focusLater((list) => trashOf(list, id));
  };
  const remove = async (p: ProjectSummary, index: number) => {
    setConfirm({ id: p.projectId, removing: true });
    const r = await removeProject(p.projectId);
    if (r.status === 'failed') {
      setConfirm({ id: p.projectId, removing: false, error: r.message });
      return;
    }
    setConfirm(null);
    setStatus(
      r.status === 'removed'
        ? `Removed ${p.displayName}. CodeGraph deleted its copy, revisions and proposals; your folder was not changed.`
        : `${p.displayName} had already been removed from the service.`,
    );
    // The next project moves into the removed row's place; keyboard focus stays at that position.
    focusLater((list) => {
      const rows = list.querySelectorAll<HTMLElement>('.cg-row');
      return rows[Math.min(index, rows.length - 1)];
    });
  };

  return (
    <section className="cg-recent cg-glass-card" ref={cardRef} aria-labelledby="recent-title">
      <h2 className="cg-section__title" id="recent-title">
        Projects on this service
      </h2>
      <ul className="cg-list" ref={listRef}>
        {recent.map((p, i) => {
          const imported = p.projectKind !== 'sample';
          const asking = confirm?.id === p.projectId ? confirm : null;
          const when = imported ? importedAt(p.createdAt) : '';
          return (
            <li key={p.projectId} className={cls('cg-recent__item', asking && 'is-confirming')} data-testid="recent-project" data-project={p.projectId}>
              <div className="cg-recent__line">
                <button type="button" className="cg-row" onClick={() => void openProject(p.projectId)} disabled={disabled || !!asking?.removing}>
                  <span className="cg-row__title">{p.displayName}</span>
                  <span className="cg-muted">
                    {imported ? 'Imported' : 'Sample'} · {p.activeRevision ?? 'no revision'}
                    {when && ` · ${when}`}
                  </span>
                </button>
                {imported && (
                  <button
                    type="button"
                    className={cls('cg-icon-btn is-danger', asking && 'is-on')}
                    onClick={() => (asking ? cancel(p.projectId) : ask(p))}
                    disabled={disabled || !!confirm?.removing}
                    aria-label={`Remove ${p.displayName}`}
                    aria-expanded={!!asking}
                    aria-controls={asking ? `remove-${p.projectId}` : undefined}
                    title="Remove from CodeGraph"
                    data-testid="remove-project"
                    data-project={p.projectId}
                  >
                    <Trash2 size={15} aria-hidden />
                  </button>
                )}
              </div>
              {asking && (
                <div
                  id={`remove-${p.projectId}`}
                  className="cg-recent__confirm"
                  role="group"
                  aria-label={`Remove ${p.displayName}`}
                  onKeyDown={(e: KeyboardEvent) => {
                    if (e.key === 'Escape' && !asking.removing) {
                      e.stopPropagation();
                      cancel(p.projectId);
                    }
                  }}
                >
                  <p className="cg-recent__ask">
                    Delete CodeGraph's copy of <strong>{p.displayName}</strong> with its revisions, AI proposals and checks? The folder you imported it from is not changed.
                  </p>
                  {asking.error && (
                    <p className="cg-recent__error" role="alert" data-testid="remove-error">
                      {asking.error}
                    </p>
                  )}
                  <div className="cg-recent__buttons">
                    <button type="button" className="cg-btn is-quiet" onClick={() => cancel(p.projectId)} disabled={asking.removing} data-testid="cancel-remove">
                      Cancel
                    </button>
                    <button type="button" className="cg-btn is-danger" onClick={() => void remove(p, i)} disabled={disabled || asking.removing} data-testid="confirm-remove">
                      {asking.removing ? (
                        <>
                          <Loader2 size={13} className="cg-spin" aria-hidden /> Removing…
                        </>
                      ) : (
                        'Remove'
                      )}
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <p className="cg-recent__status" role="status" data-testid="remove-status">
        {status}
      </p>
    </section>
  );
}

export function EntryScreen() {
  const client = useStore((s) => s.client);
  const connection = useStore((s) => s.connection);
  const recent = useStore((s) => s.recent);
  const importJob = useStore((s) => s.jobs.import);
  const openJob = useStore((s) => s.jobs.open);
  const importFolder = useStore((s) => s.importFolder);
  const importExample = useStore((s) => s.importExample);
  const openProject = useStore((s) => s.openProject);
  const openSettings = useStore((s) => s.openSettings);
  const picker = useFolderPicker((p) => void importFolder(p));
  const example = client.kind === 'example';
  const busy = importJob?.status === 'running';
  const offline = !example && connection.status !== 'online';
  // What the service maps and accepts. Older services and example data do not say, so the fallback is what they did.
  const h = connection.health;
  const langs = {
    analyzed: h?.languages?.filter((l) => l.analyzed).map((l) => l.name) ?? ['TypeScript', 'JavaScript'],
    all: h?.languages?.map((l) => l.name) ?? Object.values(LANGUAGES).map((l) => l.name),
    maxFiles: h?.limits?.maxFiles ?? 500,
    maxMib: Math.round((h?.limits?.maxBytes ?? 10 * 1048576) / 1048576),
  };

  return (
    <main className="cg-entry" aria-labelledby="entry-title">
      <div className="cg-entry__inner">
        <header className="cg-entry__head">
          <button type="button" className="cg-icon-btn cg-entry__settings" onClick={openSettings} aria-label="Settings" title="Settings" data-testid="open-settings">
            <Settings size={16} />
          </button>
          <p className="cg-brand">CodeGraph</p>
          <h1 id="entry-title">See any codebase's architecture, dependencies and workflows, down to the line.</h1>
          <p className="cg-muted">Open a folder from your machine. The local service maps a copy of it and never writes to your folder.</p>
        </header>

        <ConnectionStatus />

        <div className="cg-bento">
          {example ? (
            <BentoAction primary icon={<FolderOpen size={18} />} title="Open example import · notes-app" body="A recorded import of a small TypeScript CLI, with partial coverage from a missing package." cta="Open" onClick={() => void importExample()} disabled={busy} testId="open-folder" />
          ) : (
            <BentoAction primary icon={<FolderOpen size={18} />} title="Open a project" body={`Pick a folder. Mapped today: ${langs.analyzed.join(', ')}. Source in other languages is imported and listed, and the map says what it does not cover.`} cta="Choose folder" onClick={picker.open} disabled={busy || offline} testId="open-folder" />
          )}
          <BentoAction icon={<Store size={18} />} title={`Try Shop${example ? ' (example)' : ''}`} body="The bundled sample project: trace a conflict to its line, compare Builder fixes and try Learning mode." cta="Open sample" onClick={() => void openProject('shop')} disabled={busy || offline} testId="try-sample" />
          {picker.input}
        </div>

        <JobStatus kinds={['import', 'open']} />
        {importJob?.status === 'failed' && (
          <Callout
            variant="danger"
            title="The folder was not imported"
            description={
              <span className="cg-stack-sm">
                <span data-testid="import-error">{importJob.message}</span>
                {!example && (
                  <span>
                    <Button size="small" variant="secondary" onClick={picker.open}>
                      Choose another folder
                    </Button>
                  </span>
                )}
              </span>
            }
          />
        )}

        {!example && recent.length > 0 && <RecentProjects disabled={offline || busy || openJob?.status === 'running'} />}
        <p className="cg-muted cg-small" data-testid="import-rules">
          Folder import keeps source code in {langs.all.length} languages ({langs.all.join(', ')}), plus <code>tsconfig*.json</code>, <code>package.json</code> and <code>codegraph.json</code>. JavaScript that is minified, over 512 KB or in <code>public</code>, <code>static</code> or <code>vendor</code> stays behind. It skips <code>node_modules</code>, <code>dist</code>, <code>build</code>, <code>out</code>, <code>target</code>, <code>.git</code>, <code>coverage</code>, <code>brain</code>, Python virtual environments, secret-like files such as <code>.env</code>, and framework caches such as <code>.next</code> and <code>.gradle</code>. Limit: {langs.maxFiles.toLocaleString()} files or {langs.maxMib} MiB.
        </p>
      </div>
    </main>
  );
}
