// Team-authored OpenUI Lang layouts. They render with the model offline.

export const ENTRY_LAYOUT = `root = EntryScreen()`;

export const WORKSPACE_LAYOUT = `root = Workspace(header, sidebar, canvas, source, terminal, activity, chat, overlays)
header = ProjectHeader()
sidebar = FileStructureSidebar()
canvas = ArchitectureCanvas()
source = SourceCodeViewer()
terminal = TerminalPanel()
activity = BuildActivityPanel()
chat = AIChatPanel()
overlays = Overlays([review, history, jobs])
review = BuildReviewPanel()
history = HistoryPanel()
jobs = JobStatus(["refresh", "reset", "import", "open"], true)`;
