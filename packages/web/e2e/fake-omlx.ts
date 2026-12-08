import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Socket } from "node:net";

export interface FakeOmlx {
  /** `http://127.0.0.1:<port>/v1`, as the `[omlx]` `base_url`. */
  baseUrl: string;
  port: number;
  /** The model ids `/v1/models` lists. A finished download adds its name. */
  readonly installed: string[];
  /** The repo ids `POST /admin/api/hf/download` was asked for, in order. */
  readonly downloads: string[];
  /** Every `METHOD path` that reached the stub, in order. */
  readonly requests: string[];
  /** The bodies of `POST /v1/chat/completions`, parsed, in order. */
  readonly chats: Array<Record<string, unknown>>;
  /** The ids pinned through `PUT /admin/api/models/{id}/settings`. */
  readonly pinned: ReadonlySet<string>;
  /** From now on a download stops half way and waits for `releaseDownloads`. */
  holdDownloads(): void;
  /** Lets the held downloads finish, and stops holding later ones. */
  releaseDownloads(): void;
  /** Queue a reply that is one tool call. Calls are answered in order; after that the plain answer is used. */
  toolCall(name: string, args: Record<string, unknown>): void;
  stop(): Promise<void>;
}

export interface FakeOmlxOptions {
  /** Model ids listed from the start. */
  installed?: string[];
  /** What a chat answers when no tool call is queued. Default `The stub answers.` */
  answer?: string;
}

interface Task {
  task_id: string;
  repo_id: string;
  status: "downloading" | "completed";
  total_size: number;
}

const TOTAL = 3_000_000_000;

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let buf = "";
    req.on("data", (d: Buffer) => (buf += d.toString()));
    req.on("end", () => resolve(buf));
    req.on("error", () => resolve(buf));
  });
}

function parse(raw: string): Record<string, unknown> {
  try {
    const body: unknown = JSON.parse(raw);
    return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function chunk(delta: Record<string, unknown>, finish: "stop" | "tool_calls" | null, extra: Record<string, unknown> = {}): string {
  const body = { id: "omlx-1", object: "chat.completion.chunk", model: "fake", choices: [{ index: 0, delta, finish_reason: finish }], ...extra };
  return `data: ${JSON.stringify(body)}\n\n`;
}

/** A stub of oMLX: `/health`, the OpenAI-compatible routes, and the admin download routes, on a free 127.0.0.1 port. It takes no key. */
export async function startFakeOmlx(options: FakeOmlxOptions = {}): Promise<FakeOmlx> {
  const installed = [...(options.installed ?? [])];
  const downloads: string[] = [];
  const requests: string[] = [];
  const chats: Array<Record<string, unknown>> = [];
  const pinned = new Set<string>();
  const loaded = new Set<string>();
  const tasks: Task[] = [];
  const toolCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const sockets = new Set<Socket>();
  let held = false;
  let calls = 0;

  const status = (id: string): Record<string, unknown> => ({
    id,
    model_path: `/models/${id}`,
    loaded: loaded.has(id),
    is_loading: false,
    estimated_size: 2_000_000_000,
    actual_size: 2_000_000_000,
    pinned: pinned.has(id),
    engine_type: "batched",
    model_type: "llm",
    model_context_length: 32768,
    max_context_window: 32768,
    max_tokens: 4096,
  });

  function settle(): void {
    if (held) return;
    for (const task of tasks) {
      if (task.status === "completed") continue;
      task.status = "completed";
      const name = task.repo_id.slice(task.repo_id.lastIndexOf("/") + 1);
      if (!installed.includes(name)) installed.push(name);
    }
  }

  const taskView = (task: Task): Record<string, unknown> => ({
    task_id: task.task_id,
    repo_id: task.repo_id,
    status: task.status,
    progress: task.status === "completed" ? 100 : 40,
    total_size: task.total_size,
    downloaded_size: task.status === "completed" ? task.total_size : Math.round(task.total_size * 0.4),
    speed_bps: 0,
    eta_seconds: null,
    error: "",
  });

  function chat(res: ServerResponse, body: Record<string, unknown>): void {
    chats.push(body);
    const tool = toolCalls.shift();
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    const usage = { usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 } };
    if (tool !== undefined) {
      calls += 1;
      const call = {
        role: "assistant",
        tool_calls: [{ index: 0, id: `call_${calls}`, type: "function", function: { name: tool.name, arguments: JSON.stringify(tool.args) } }],
      };
      res.write(chunk(call, null));
      res.write(chunk({}, "tool_calls", usage));
    } else {
      res.write(chunk({ content: options.answer ?? "The stub answers." }, null));
      res.write(chunk({}, "stop", usage));
    }
    res.end("data: [DONE]\n\n");
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const method = req.method ?? "GET";
    requests.push(`${method} ${url.pathname}`);
    const raw = await readBody(req);
    const path = url.pathname;
    settle();
    if (path === "/health") {
      json(res, 200, { status: "healthy", default_model: null, engine_pool: null, pid: process.pid });
    } else if (path === "/v1/models/status") {
      json(res, 200, { final_ceiling: 16_000_000_000, current_model_memory: 0, model_count: installed.length, loaded_count: loaded.size, models: installed.map(status) });
    } else if (path === "/v1/models") {
      json(res, 200, { object: "list", data: installed.map((id) => ({ id, object: "model", created: 0, owned_by: "omlx", model_type: "llm", max_model_len: 32768 })) });
    } else if (path === "/v1/chat/completions" && method === "POST") {
      chat(res, parse(raw));
    } else if (/^\/v1\/models\/[^/]+\/load$/.test(path)) {
      loaded.add(decodeURIComponent(path.split("/")[3] ?? ""));
      json(res, 200, { status: "ok" });
    } else if (/^\/v1\/models\/[^/]+\/unload$/.test(path)) {
      loaded.delete(decodeURIComponent(path.split("/")[3] ?? ""));
      json(res, 200, { status: "ok" });
    } else if (/^\/admin\/api\/models\/[^/]+\/settings$/.test(path) && method === "PUT") {
      const id = decodeURIComponent(path.split("/")[4] ?? "");
      if (parse(raw)["is_pinned"] === true) pinned.add(id);
      else pinned.delete(id);
      json(res, 200, { success: true });
    } else if (path === "/admin/api/hf/download" && method === "POST") {
      const repo = String(parse(raw)["repo_id"] ?? "");
      downloads.push(repo);
      const task: Task = { task_id: `task-${tasks.length + 1}`, repo_id: repo, status: "downloading", total_size: TOTAL };
      tasks.push(task);
      json(res, 200, { success: true, task: taskView(task) });
    } else if (path === "/admin/api/hf/tasks") {
      json(res, 200, { tasks: tasks.map(taskView) });
    } else if (path.startsWith("/admin/api/hf/models/") && method === "DELETE") {
      const at = installed.indexOf(decodeURIComponent(path.slice("/admin/api/hf/models/".length)));
      if (at >= 0) installed.splice(at, 1);
      json(res, 200, { success: true, message: "deleted" });
    } else {
      json(res, 404, { detail: "not found" });
    }
  }

  const server: Server = createServer((req, res) => {
    void handle(req, res);
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    port,
    installed,
    downloads,
    requests,
    chats,
    pinned,
    toolCall(name, args) {
      toolCalls.push({ name, args });
    },
    holdDownloads() {
      held = true;
    },
    releaseDownloads() {
      held = false;
      settle();
    },
    stop: () =>
      new Promise<void>((done) => {
        for (const s of sockets) s.destroy();
        server.close(() => done());
      }),
  };
}
