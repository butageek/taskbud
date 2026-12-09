import { call } from "mygo-runtime";
import type {
  ApiKeyStatus,
  CreateTaskInput,
  KeyUpdate,
  LlmConfig,
  MoveTaskInput,
  Settings,
  Task,
  TaskResult,
  UpdateTaskInput,
  UpdateTaskResult,
  UpdateView,
} from "./types";
import { errorMessage } from "./utils.ts";

/**
 * Calls a method of the Go service mygo binds as `Api` (internal/app/
 * service.go: one method per entry below, same order). Go runs each call on
 * a goroutine of its own, so the LLM calls may block for as long as they
 * take. An optional argument left out arrives as null, which Go reads as
 * "not given".
 */
async function invoke<T>(method: string, ...args: unknown[]): Promise<T> {
  try {
    return await call<T>(`Api.${method}`, ...args);
  } catch (e) {
    // A Go error rejects with a CallError; the stores expect a plain Error.
    throw new Error(errorMessage(e));
  }
}

export const api = {
  listTasks: (includeArchived = false) => invoke<Task[]>("ListTasks", includeArchived),
  createTask: (input: CreateTaskInput) => invoke<TaskResult>("CreateTask", input),
  updateTask: (id: string, patch: UpdateTaskInput) => invoke<UpdateTaskResult>("UpdateTask", id, patch),
  /** Returns the ids that were removed (task + descendants). */
  deleteTask: (id: string) => invoke<string[]>("DeleteTask", id),
  moveTask: (input: MoveTaskInput) => invoke<TaskResult>("MoveTask", input),
  searchTasks: (query: string, limit = 50) => invoke<Task[]>("SearchTasks", query, limit),

  getSettings: () => invoke<Settings>("GetSettings"),
  saveSettings: (settings: Settings) => invoke<Settings>("SaveSettings", settings),
  llmPresets: () => invoke<LlmConfig[]>("LlmPresets"),
  apiKeyStatus: (provider?: string) => invoke<ApiKeyStatus>("APIKeyStatus", provider),
  setApiKey: (key: string, provider?: string) => invoke<void>("SetAPIKey", key, provider),
  clearApiKey: (provider?: string) => invoke<void>("ClearAPIKey", provider),

  testLlm: (config?: LlmConfig, apiKey?: string) => invoke<string>("TestLlm", config, apiKey),
  /** Model ids the endpoint lists; `apiKey` tests a key before it is saved. */
  listModels: (config?: LlmConfig, apiKey?: string) => invoke<string[]>("ListModels", config, apiKey),

  getUpdateState: () => invoke<UpdateView>("GetUpdateState"),
  /** Resolves once the check is spawned; the result arrives as `taskbud:update`. */
  checkForUpdates: () => invoke<void>("CheckForUpdates"),
  /** Runs the official installer, which stops and relaunches Taskbud. */
  installUpdate: () => invoke<void>("InstallUpdate"),
};

export type { KeyUpdate };
