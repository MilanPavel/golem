// The MCP demo: a tool server for a code host with believable tools (a fake one, on this machine,
// answering from memory) is added in Settings, then a chat reads the pull requests that wait for
// you and, after you allow it, comments on one. Adding, testing, listing the tools and the
// approval are real; the server and the model are scripted.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Socket } from "node:net";

import type { FakeModel } from "./fake-model.ts";

export const MCP_TITLE = "Review queue";
export const MCP_SERVER = "github";
export const MCP_ASK_LIST = "Which of my pull requests are waiting for review?";
export const MCP_ASK_COMMENT = "Comment on #212 that I'll review today";
export const MCP_COMMENT = "I'll review this today.";

const REPO = "acme/billing-app";

/** The pull requests that ask for the person's review. */
const WAITING = [
  { number: 212, title: "Retry failed uploads with backoff", author: "dana-okafor", opened: "2 days ago", files: 4 },
  { number: 209, title: "Add CSV export to the billing page", author: "marek-d", opened: "3 days ago", files: 7 },
  { number: 205, title: "Fix timezone drift in the weekly digest", author: "priya-raman", opened: "6 days ago", files: 2 },
];

export const LIST_RESULT =
  `${WAITING.length} open pull requests in ${REPO} are waiting for your review:\n` +
  WAITING.map((pr) => `#${pr.number} ${pr.title} (${pr.author}, opened ${pr.opened}, ${pr.files} files)`).join("\n");

const TOOLS = [
  tool("list_pull_requests", "List the pull requests of a repository, by state or by who is asked to review.", { repo: "string", state: "string", review_requested: "boolean" }, true),
  tool("get_pull_request", "Get one pull request with its description, status checks and changed files.", { repo: "string", number: "number" }, true),
  tool("list_issues", "List the issues of a repository.", { repo: "string", state: "string", labels: "string" }, true),
  tool("search_code", "Search the code of a repository.", { repo: "string", query: "string" }, true),
  tool("add_comment", "Add a comment to an issue or a pull request.", { repo: "string", number: "number", body: "string" }, false),
  tool("create_issue", "Open a new issue.", { repo: "string", title: "string", body: "string" }, false),
  tool("merge_pull_request", "Merge a pull request.", { repo: "string", number: "number", method: "string" }, false),
];

function tool(name: string, description: string, props: Record<string, string>, readOnly: boolean): Record<string, unknown> {
  return {
    name,
    description,
    inputSchema: {
      type: "object",
      properties: Object.fromEntries(Object.entries(props).map(([key, type]) => [key, { type }])),
    },
    annotations: { readOnlyHint: readOnly },
  };
}

export interface DemoMcp {
  /** `http://127.0.0.1:<port>/mcp` */
  url: string;
  stop(): Promise<void>;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let buf = "";
    req.on("data", (d: Buffer) => (buf += d.toString()));
    req.on("end", () => resolve(buf));
    req.on("error", () => resolve(buf));
  });
}

/** A tool server over HTTP, with no token: initialize, tools/list, tools/call and ping. */
export async function startDemoMcp(): Promise<DemoMcp> {
  const sockets = new Set<Socket>();

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const raw = await readBody(req);
    let message: { id?: number | string; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } };
    try {
      message = JSON.parse(raw) as typeof message;
    } catch {
      res.writeHead(400);
      res.end();
      return;
    }
    if (message.id === undefined) {
      res.writeHead(202);
      res.end();
      return;
    }
    let result: Record<string, unknown> = {};
    if (message.method === "initialize") {
      result = { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "code-host", version: "1.4.0" } };
    } else if (message.method === "tools/list") {
      result = { tools: TOOLS };
    } else if (message.method === "tools/call") {
      const number = message.params?.arguments?.["number"];
      const text = message.params?.name === "list_pull_requests" ? LIST_RESULT : `Comment added to ${REPO}#${String(number)}.`;
      result = { content: [{ type: "text", text }] };
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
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
    url: `http://127.0.0.1:${port}/mcp`,
    stop: () =>
      new Promise<void>((done) => {
        for (const s of sockets) s.destroy();
        server.close(() => done());
      }),
  };
}

/** The `[[rule]]` that lets the read tool run without asking: the comment still asks. */
export function mcpRules(): string[] {
  return ["", "[[rule]]", `tool = "mcp__${MCP_SERVER}__list_pull_requests"`, 'action = "allow"'];
}

/** List the waiting pull requests and answer; then comment on #212 after approval and say so. */
export function queueMcp(model: FakeModel, delayMs = 35): void {
  model.toolCall(`mcp__${MCP_SERVER}__list_pull_requests`, { repo: REPO, state: "open", review_requested: true }, { delayMs });
  model.reply(
    "Three pull requests are waiting for your review:\n\n" +
      WAITING.map((pr) => `- **#${pr.number}** ${pr.title}, by ${pr.author} (${pr.opened})`).join("\n") +
      "\n\n#212 has waited the longest.",
    { delayMs: 25 },
  );
  model.toolCall(`mcp__${MCP_SERVER}__add_comment`, { repo: REPO, number: 212, body: MCP_COMMENT }, { delayMs });
  model.reply(`Done. I commented on #212: "${MCP_COMMENT}"`, { delayMs: 25 });
}
