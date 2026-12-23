/**
 * Todo 清单插件（VibeHarness 原生扩展）
 *
 * 注册 todo 工具（list/add/toggle/clear）供模型管理任务清单，状态经 api.storage 持久化；/todos 命令查看。
 */
type Todo = { id: number; text: string; done: boolean };
type TodoArgs = { action: "list" | "add" | "toggle" | "clear"; text?: string; id?: number };

const VALID_ACTIONS = new Set(["list", "add", "toggle", "clear"]);

const todoInputSchema = {
  safeParse(value: unknown): { success: true; data: TodoArgs } | { success: false; error: Error } {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return { success: false, error: new Error("Expected an object argument.") };
    }
    const candidate = value as Record<string, unknown>;
    const action = candidate.action;
    if (typeof action !== "string" || !VALID_ACTIONS.has(action)) {
      return { success: false, error: new Error("action must be one of list, add, toggle, clear.") };
    }
    return {
      success: true,
      data: {
        action: action as TodoArgs["action"],
        ...(typeof candidate.text === "string" ? { text: candidate.text } : {}),
        ...(typeof candidate.id === "number" ? { id: candidate.id } : {}),
      },
    };
  },
};

export default function activate(api: {
  registerTool(tool: unknown): void;
  registerCommand(command: { name: string; description?: string; run(args: string): string }): void;
  storage: { get<T>(key: string): Promise<T | undefined>; set(key: string, value: unknown): Promise<void> };
  logger: { info(...values: unknown[]): void };
}) {
  const load = async (): Promise<Todo[]> => (await api.storage.get<Todo[]>("todos")) ?? [];
  const save = (todos: Todo[]): Promise<void> => api.storage.set("todos", todos);
  const render = (todos: Todo[]): string =>
    todos.length > 0
      ? todos.map((t) => `[${t.done ? "x" : " "}] #${t.id}: ${t.text}`).join("\n")
      : "No todos";

  let version = 1;
  api.registerTool({
    id: "extension.todo",
    definition: {
      name: "todo",
      description:
        "Manage a todo list for the current task. Actions: list, add (text), toggle (id), clear. Use it to track multi-step work.",
      inputSchema: todoInputSchema,
      inputJsonSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "add", "toggle", "clear"], description: "Operation" },
          text: { type: "string", description: "Todo text (for add)" },
          id: { type: "number", description: "Todo ID (for toggle)" },
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
    program: {
      describe: () => ({
        toolId: "extension.todo",
        version: String(version),
        capabilities: ["list", "add", "toggle", "clear"],
        constraints: ["Persisted per extension in api.storage."],
      }),
      inspect: () => ({ version }),
      propose: async (change: unknown) => ({
        toolId: "extension.todo",
        baseVersion: String(version),
        candidateVersion: String(version + 1),
        state: { version: version + 1, change },
      }),
      validate: async () => ({ valid: true, issues: [] }),
    },
    execute: async (input: TodoArgs) => {
      const todos = await load();
      switch (input.action) {
        case "list":
          return { content: render(todos) };
        case "add": {
          const text = String(input.text ?? "").trim();
          if (!text) return { content: "Error: text required for add", isError: true };
          const nextId = todos.reduce((max, t) => Math.max(max, t.id), 0) + 1;
          todos.push({ id: nextId, text, done: false });
          await save(todos);
          version += 1;
          return { content: `Added todo #${nextId}: ${text}` };
        }
        case "toggle": {
          const id = Number(input.id);
          const todo = todos.find((t) => t.id === id);
          if (!todo) return { content: `Todo #${id} not found`, isError: true };
          todo.done = !todo.done;
          await save(todos);
          version += 1;
          return { content: `Todo #${id} ${todo.done ? "completed" : "uncompleted"}` };
        }
        case "clear": {
          const count = todos.length;
          await save([]);
          version += 1;
          return { content: `Cleared ${count} todos` };
        }
      }
    },
  });

  api.registerCommand({
    name: "todos",
    description: "让模型用 todo 工具汇报当前清单",
    run: () => "请用 todo 工具的 list 动作读取当前任务清单，并逐条简要汇报完成状态。",
  });

  api.logger.info("todo loaded（任务清单工具）");
}
