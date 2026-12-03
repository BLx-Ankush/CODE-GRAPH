import { Button, Callout, Card } from '@openuidev/react-ui';
import { useStore } from '@/state/store';
import { JobStatus } from './JobStatus';
import { Tag } from '@openuidev/react-ui';

const ExampleDataTag = () => <Tag size="sm" variant="warning" text="Example data" />;
import { useFolderPicker } from './FolderPicker';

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
      {h?.ai.liveConfigured ? `AI live (${h.ai.model})` : 'AI off (navigation and diagnosis need no model)'}
    </p>
  );
}

export function EntryScreen() {
  const client = useStore((s) => s.client);
  const connection = useStore((s) => s.connection);
  const recent = useStore((s) => s.recent);
  const importJob = useStore((s) => s.jobs.import);
  const importFolder = useStore((s) => s.importFolder);
  const importExample = useStore((s) => s.importExample);
  const openProject = useStore((s) => s.openProject);
  const picker = useFolderPicker((p) => void importFolder(p));
  const example = client.kind === 'example';
  const busy = importJob?.status === 'running';
  const offline = !example && connection.status !== 'online';

  return (
    <main className="cg-entry" aria-labelledby="entry-title">
      <div className="cg-entry__inner">
        <header className="cg-entry__head">
          <p className="cg-brand">CodeGraph</p>
          <h1 id="entry-title">See a TypeScript project's architecture and follow each issue to its line.</h1>
          <p className="cg-muted">Open a folder from your machine. The local service analyzes it with the TypeScript compiler and never writes to your folder.</p>
        </header>

        <ConnectionStatus />

        <div className="cg-entry__actions">
          {example ? (
            <Button variant="primary" size="large" onClick={() => void importExample()} disabled={busy} data-testid="open-folder">
              Open example import · notes-app
            </Button>
          ) : (
            <Button variant="primary" size="large" onClick={picker.open} disabled={busy || offline} data-testid="open-folder">
              Open a TypeScript project
            </Button>
          )}
          <Button variant="secondary" size="large" onClick={() => void openProject('shop')} disabled={busy || offline} data-testid="try-sample">
            Try Shop{example ? ' (example)' : ''}
          </Button>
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

        {!example && recent.length > 0 && (
          <Card variant="sunk" className="cg-recent">
            <h2 className="cg-section__title">Projects on this service</h2>
            <ul className="cg-list" data-rove-group>
              {recent.map((p) => (
                <li key={p.projectId}>
                  <button type="button" className="cg-row" onClick={() => void openProject(p.projectId)} disabled={offline}>
                    <span className="cg-row__title">{p.displayName}</span>
                    <span className="cg-muted">
                      {p.projectKind === 'sample' ? 'Sample' : 'Imported'} · {p.activeRevision ?? 'no revision'}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </Card>
        )}
        <p className="cg-muted cg-small">
          Folder import keeps <code>.ts</code>, <code>.tsx</code>, <code>.mts</code>, <code>.cts</code>, <code>tsconfig*.json</code>, <code>package.json</code> and <code>codegraph.json</code>, and skips <code>node_modules</code>, <code>dist</code>, <code>build</code>, <code>.git</code>, <code>coverage</code> and <code>brain</code>. Limit: 500 files or 10 MiB.
        </p>
      </div>
    </main>
  );
}
