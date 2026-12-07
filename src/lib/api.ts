import { invoke } from "@tauri-apps/api/core";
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

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    // Tauri serializes our CoreError as a plain string.
    throw new Error(errorMessage(e));
  }
}

export const api = {
  listTasks: (includeArchived = false) => call<Task[]>("list_tasks", { includeArchived }),
  createTask: (input: CreateTaskInput) => call<TaskResult>("create_task", { input }),
  updateTask: (id: string, patch: UpdateTaskInput) => call<UpdateTaskResult>("update_task", { id, patch }),
  /** Returns the ids that were removed (task + descendants). */
  deleteTask: (id: string) => call<string[]>("delete_task", { id }),
  moveTask: (input: MoveTaskInput) => call<TaskResult>("move_task", { input }),
  searchTasks: (query: string, limit = 50) => call<Task[]>("search_tasks", { query, limit }),

  getSettings: () => call<Settings>("get_settings"),
  saveSettings: (settings: Settings) => call<Settings>("save_settings", { settings }),
  llmPresets: () => call<LlmConfig[]>("llm_presets"),
  apiKeyStatus: (provider?: string) => call<ApiKeyStatus>("api_key_status", { provider }),
  setApiKey: (key: string, provider?: string) => call<void>("set_api_key", { key, provider }),
  clearApiKey: (provider?: string) => call<void>("clear_api_key", { provider }),

  testLlm: (config?: LlmConfig, apiKey?: string) => call<string>("test_llm", { config, apiKey }),
  /** Model ids the endpoint lists; `apiKey` tests a key before it is saved. */
  listModels: (config?: LlmConfig, apiKey?: string) => call<string[]>("list_models", { config, apiKey }),

  getUpdateState: () => call<UpdateView>("get_update_state"),
  /** Resolves once the check is spawned; the result arrives as `taskbud:update`. */
  checkForUpdates: () => call<void>("check_for_updates"),
  /** Runs the official installer, which stops and relaunches Taskbud. */
  installUpdate: () => call<void>("install_update"),
};

export type { KeyUpdate };
