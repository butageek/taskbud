export type Status = "todo" | "inProgress" | "done";
export type Priority = 0 | 1 | 2 | 3;
export type ViewId = "list" | "board" | "timeline";
export type FilterId = "all" | "today" | "upcoming" | "inProgress" | "completed" | "noDate";
export type Theme = "system" | "light" | "dark";
export type GanttZoom = "day" | "week" | "month";

export const STATUSES: readonly Status[] = ["todo", "inProgress", "done"] as const;
export const PRIORITIES: readonly Priority[] = [0, 1, 2, 3] as const;

export const STATUS_LABEL: Record<Status, string> = {
  todo: "To do",
  inProgress: "In progress",
  done: "Done",
};

export const PRIORITY_LABEL: Record<Priority, string> = {
  0: "No priority",
  1: "Low",
  2: "Medium",
  3: "High",
};

export const FILTER_LABEL: Record<FilterId, string> = {
  all: "All tasks",
  today: "Today",
  upcoming: "Upcoming",
  inProgress: "In progress",
  completed: "Completed",
  noDate: "No date",
};

export const VIEW_LABEL: Record<ViewId, string> = {
  list: "List",
  board: "Board",
  timeline: "Timeline",
};

export interface Task {
  id: string;
  parentId: string | null;
  title: string;
  notes: string;
  status: Status;
  priority: Priority;
  /** YYYY-MM-DD */
  dueDate: string | null;
  /** YYYY-MM-DD */
  startDate: string | null;
  estimateMinutes: number | null;
  orderKey: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface CreateTaskInput {
  id?: string;
  parentId?: string | null;
  title: string;
  notes?: string;
  status?: Status;
  priority?: Priority;
  dueDate?: string | null;
  startDate?: string | null;
  estimateMinutes?: number | null;
  orderKey?: string;
  beforeId?: string | null;
  afterId?: string | null;
}

export interface UpdateTaskInput {
  title?: string | null;
  notes?: string | null;
  status?: Status | null;
  priority?: Priority | null;
  dueDate?: string | null;
  startDate?: string | null;
  estimateMinutes?: number | null;
}

export interface MoveTaskInput {
  id: string;
  newParentId: string | null;
  beforeId?: string | null;
  afterId?: string | null;
}

export interface KeyUpdate {
  id: string;
  orderKey: string;
}

export interface TaskResult {
  task: Task;
  keyUpdates: KeyUpdate[];
  /** Ancestors reopened because an open task arrived under a done parent. */
  changed: Task[];
}

export interface UpdateTaskResult {
  task: Task;
  /** Other tasks whose status changed as a side effect (subtree / ancestors). */
  changed: Task[];
}

export interface LlmConfig {
  /** "openai" = any OpenAI-compatible endpoint; "anthropic" = Messages API */
  provider: string;
  label: string;
  baseUrl: string;
  model: string;
}

export interface Settings {
  llm: LlmConfig;
  theme: Theme;
  hotkey: string;
  closeToTray: boolean;
}

export interface ApiKeyStatus {
  configured: boolean;
  source: "keychain" | "env" | "none";
  isLocal: boolean;
}

/** Where the in-app updater stands (`taskbud-core`'s `update.rs`). */
export type UpdateStatus =
  | "unknown"
  | "checking"
  | "up_to_date"
  | "available"
  | "failed"
  | "installing"
  | "install_failed";

export interface UpdateAction {
  /** Button label, e.g. “Install update v0.3.0”. */
  label: string;
  enabled: boolean;
}

export interface UpdateView {
  state: UpdateStatus;
  /** The version one can install (or tried to), `v` stripped. */
  version: string | null;
  current: string;
  /** One-line status for the settings dialog. */
  status: string | null;
  install: UpdateAction | null;
}

/** Flattened row used by the List and Timeline views. */
export interface TreeRow {
  task: Task;
  depth: number;
  /** visible children exist */
  hasChildren: boolean;
  /** children currently expanded */
  expanded: boolean;
  matchesFilter: boolean;
}
