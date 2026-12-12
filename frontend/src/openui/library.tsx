// The application's OpenUI component library. Every screen is an authored
// OpenUI Lang layout (./layouts.ts) rendered by the OpenUI React Renderer from
// these registered components. Components read the active snapshot from the
// workspace store, so layouts carry structure only, never backend data.
// A later model-composed panel can reuse these components; any ids it
// references must be validated against the current snapshot first.
import { createLibrary, defineComponent } from '@openuidev/react-lang';
import { z } from 'zod/v4';
import { EntryScreen } from '@/components/EntryScreen';
import { HistoryPanel } from '@/components/History';
import { JobStatus } from '@/components/JobStatus';
import { AIChatPanel } from '@/components/workspace/AIChatPanel';
import { ArchitectureCanvas } from '@/components/workspace/ArchitectureCanvas';
import { BuildActivityPanel } from '@/components/workspace/BuildActivityPanel';
import { BuildReviewPanel } from '@/components/workspace/BuildReviewPanel';
import { FlowView } from '@/components/workspace/FlowView';
import { WorkflowView } from '@/components/workspace/WorkflowView';
import { FileStructureSidebar } from '@/components/workspace/FileStructureSidebar';
import { ProjectHeader } from '@/components/workspace/ProjectHeader';
import { SourceCodeViewer } from '@/components/workspace/SourceCodeViewer';
import { TerminalPanel } from '@/components/workspace/TerminalPanel';
import { WorkspaceLayout } from '@/components/workspace/WorkspaceLayout';
import { useStore, type JobKind } from '@/state/store';

function StageFlow() {
  const view = useStore((s) => s.stageView);
  return view === 'flow' ? <FlowView /> : view === 'workflow' ? <WorkflowView /> : null;
}

// Each component needs its own schema object: OpenUI names the schema after its component.
const none = () => z.object({});
const leaf = (name: string, description: string, render: () => React.ReactNode) => defineComponent({ name, description, props: none(), component: render });

const Entry = leaf('EntryScreen', 'Entry: open a project folder (any recognized language) or the Shop sample; live-service status and import feedback.', () => <EntryScreen />);
const Header = leaf('ProjectHeader', 'Compact header: file-structure toggle, project, revision, build and data-source status, Run analysis, project actions.', () => <ProjectHeader />);
const Sidebar = leaf('FileStructureSidebar', 'Collapsible project file tree with search, problem and change markers; selecting a file selects its module.', () => <FileStructureSidebar />);
const Canvas = leaf('ArchitectureCanvas', 'Architectural flow canvas: application, feature, module, function and statement levels with question-mark conflict indicators.', () => (
  <div className="cg-stagecanvas">
    <ArchitectureCanvas />
    <StageFlow />
  </div>
));
const Source = leaf('SourceCodeViewer', 'Inspector dock: mounts the feature summary, module focus, conflict triage or IDE source viewer the current focus needs, or nothing.', () => <SourceCodeViewer />);
const Terminal = leaf('TerminalPanel', 'Terminal, Output, Problems and Tests from real requests, compiler output and check results.', () => <TerminalPanel />);
const Activity = leaf('BuildActivityPanel', 'Live build activity timeline of observed Builder events, options, prediction and review actions.', () => <BuildActivityPanel />);
const Chat = leaf('AIChatPanel', 'Context-aware AI chat: Explorer and Builder, interaction mode, prompt context and thread.', () => <AIChatPanel />);
const Review = leaf('BuildReviewPanel', 'Review of a validated candidate: generated modules, diffs, dependencies, validation, conflicts and actions.', () => <BuildReviewPanel />);
const History = leaf('HistoryPanel', 'Project context drawer: revision-matched brain/history.md, requirements and accepted history.', () => <HistoryPanel />);

const Status = defineComponent({
  name: 'JobStatus',
  description: 'Dots Engine loader with the stage text of an in-flight job.',
  props: z.object({ kinds: z.array(z.string()), compact: z.boolean().optional() }),
  component: ({ props }) => <JobStatus kinds={props.kinds as JobKind[]} compact={props.compact} />,
});

const Overlays = defineComponent({
  name: 'Overlays',
  description: 'Panels layered over the architecture stage.',
  props: z.object({ items: z.array(z.union([Review.ref, History.ref, Status.ref])) }),
  component: ({ props, renderNode }) => <>{renderNode(props.items)}</>,
});

const Workspace = defineComponent({
  name: 'Workspace',
  description: 'Architecture-first workspace: header, file structure, canvas with terminal below, AI workspace on the right.',
  props: z.object({
    header: Header.ref,
    sidebar: Sidebar.ref,
    canvas: Canvas.ref,
    source: Source.ref,
    terminal: Terminal.ref,
    activity: Activity.ref,
    chat: Chat.ref,
    overlays: Overlays.ref,
  }),
  component: ({ props, renderNode }) => (
    <WorkspaceLayout
      header={renderNode(props.header)}
      sidebar={renderNode(props.sidebar)}
      canvas={renderNode(props.canvas)}
      source={renderNode(props.source)}
      terminal={renderNode(props.terminal)}
      activity={renderNode(props.activity)}
      chat={renderNode(props.chat)}
      overlays={renderNode(props.overlays)}
    />
  ),
});

export const library = createLibrary({
  root: 'Workspace',
  components: [Workspace, Entry, Header, Sidebar, Canvas, Source, Terminal, Activity, Chat, Review, History, Status, Overlays],
});
