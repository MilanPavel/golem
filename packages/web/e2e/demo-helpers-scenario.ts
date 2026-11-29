// The story of the helpers clip (`just demo-web helpers`): the lead hands three independent changes
// to three workers, each in its own copy of a small Rust project, and you apply the ones whose
// checks pass. The project, the copies, the diffs and `cargo check` are real.
//
// Three workers ask the model at the same time, so the global queue of fake-model.ts would hand
// one worker another's reply. This model answers from the request instead: the lead by its ask,
// a worker by the file its brief names, and each by how many tool results the chat already has.

import { execFileSync } from "node:child_process";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export const HELPERS_TITLE = "Parsers without panics";
export const HELPERS_ASK = "Make the three parsers in tally handle bad input, one helper each.";

const CARGO_TOML = `[package]
name = "tally"
version = "0.3.1"
edition = "2021"

[dependencies]
`;

const MAIN_RS = `mod csv;
mod ini;
mod tsv;

fn main() {
    let row = csv::fields("2026-11-18, Bakery, 12.40");
    let (key, value) = ini::pair("currency = EUR");
    println!("{} {} {} {}", csv::amount(&row), key, value, tsv::count("42\\tbakery"));
}
`;

const CSV_RS = `/// Splits one line of a CSV export into its trimmed fields.
pub fn fields(line: &str) -> Vec<String> {
    line.split(',').map(|f| f.trim().to_string()).collect()
}

/// The amount column of a row: the third field.
pub fn amount(row: &[String]) -> f64 {
    row[2].parse().unwrap()
}
`;

const INI_RS = `/// Reads \`key = value\` from one line of an ini file.
pub fn pair(line: &str) -> (String, String) {
    let (key, value) = line.split_once('=').unwrap();
    (key.trim().to_string(), value.trim().to_string())
}
`;

const TSV_RS = `/// The number in the first field of a tab-separated line.
pub fn count(line: &str) -> u32 {
    line.split('\\t').next().unwrap().parse().unwrap()
}
`;

/** A git project with the three parsers, committed, that ignores target/. */
export function writeTally(dir: string): string {
  mkdirSync(path.join(dir, "src"), { recursive: true });
  writeFileSync(path.join(dir, ".gitignore"), "target/\nCargo.lock\n");
  writeFileSync(path.join(dir, "Cargo.toml"), CARGO_TOML);
  writeFileSync(path.join(dir, "src/main.rs"), MAIN_RS);
  writeFileSync(path.join(dir, "src/csv.rs"), CSV_RS);
  writeFileSync(path.join(dir, "src/ini.rs"), INI_RS);
  writeFileSync(path.join(dir, "src/tsv.rs"), TSV_RS);
  const git = (...args: string[]): void => {
    execFileSync("git", ["-c", "user.name=demo", "-c", "user.email=demo@example.com", ...args], { cwd: dir, stdio: "ignore" });
  };
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "Add the three parsers");
  return dir;
}

interface Edit {
  readonly file: string;
  readonly old: string;
  readonly next: string;
  readonly said: string;
}

/** What each worker changes. The tsv one changes a signature main.rs relies on, so its check fails. */
const EDITS: Record<string, Edit> = {
  csv: {
    file: "src/csv.rs",
    old: "/// The amount column of a row: the third field.\npub fn amount(row: &[String]) -> f64 {\n    row[2].parse().unwrap()\n}",
    next: "/// The amount column of a row: the third field, or 0.0 when it is missing or not a number.\npub fn amount(row: &[String]) -> f64 {\n    row.get(2).and_then(|f| f.parse().ok()).unwrap_or(0.0)\n}",
    said: "amount() no longer panics: a missing or non-numeric third field gives 0.0. The signature is the same.",
  },
  ini: {
    file: "src/ini.rs",
    old: "/// Reads `key = value` from one line of an ini file.\npub fn pair(line: &str) -> (String, String) {\n    let (key, value) = line.split_once('=').unwrap();",
    next: "/// Reads `key = value` from one line of an ini file. A line with no `=` has an empty value.\npub fn pair(line: &str) -> (String, String) {\n    let (key, value) = line.split_once('=').unwrap_or((line, \"\"));",
    said: "pair() no longer panics on a line without `=`: the value is empty. The signature is the same.",
  },
  tsv: {
    file: "src/tsv.rs",
    old: "/// The number in the first field of a tab-separated line.\npub fn count(line: &str) -> u32 {\n    line.split('\\t').next().unwrap().parse().unwrap()\n}",
    next: "/// The number in the first field of a tab-separated line, or why it is not one.\npub fn count(line: &str) -> Result<u32, String> {\n    let first = line.split('\\t').next().ok_or(\"empty line\")?;\n    first.parse().map_err(|_| format!(\"not a number: {first}\"))\n}",
    said: "count() now returns Result<u32, String> with the reason, instead of panicking.",
  },
};

export const LEAD_FINAL =
  "Two of the three parsers are done and pass cargo check: csv.rs and ini.rs. The tsv one returns a Result now, so main.rs no longer compiles against it; its copy is kept for you to look at.";

/** `wait` is how long the model thinks before it answers, so a viewer sees the helpers work. */
type Reply = ({ text: string } | { tool: { name: string; args: Record<string, unknown> } }) & { wait?: number };

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((part) => (typeof part === "object" && part !== null && "text" in part ? String((part as { text: unknown }).text) : "")).join("\n");
  return "";
}

/** The reply for one request: who is asking, and how far its chat has got. */
function route(body: unknown): Reply {
  const messages = (typeof body === "object" && body !== null && "messages" in body ? (body as { messages: unknown[] }).messages : []) as Array<{ role?: string; content?: unknown }>;
  const firstUser = textOf(messages.find((m) => m.role === "user")?.content);
  const done = messages.filter((m) => m.role === "tool").length;
  const name = Object.keys(EDITS).find((key) => firstUser.includes(EDITS[key]!.file));
  if (name === undefined) {
    // The lead.
    if (done === 0) {
      return {
        wait: 600,
        tool: {
          name: "delegate",
          args: {
            batch: Object.entries(EDITS).map(([key, edit]) => ({
              agent: "worker",
              label: `${key}.rs`,
              brief: `In ${edit.file}, make the parser handle bad input without panicking: replace the unwrap calls with a safe fallback. Keep it small and run nothing else.`,
            })),
          },
        },
      };
    }
    return { text: LEAD_FINAL, wait: 500 };
  }
  const edit = EDITS[name]!;
  // The three workers do not take equally long.
  const pace = { csv: 1, ini: 1.35, tsv: 1.4 }[name as "csv" | "ini" | "tsv"];
  if (done === 0) return { wait: 1300 * pace, tool: { name: "read_file", args: { path: edit.file } } };
  if (done === 1) return { wait: 1800 * pace, tool: { name: "edit_file", args: { path: edit.file, old_string: edit.old, new_string: edit.next } } };
  return { wait: 1100 * pace, text: edit.said };
}

export interface RoutedModel {
  baseUrl: string;
  stop(): Promise<void>;
}

function chunk(delta: Record<string, unknown>, finish: "stop" | "tool_calls" | null): string {
  return `data: ${JSON.stringify({ id: "fake-1", object: "chat.completion.chunk", model: "fake", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let buf = "";
    req.on("data", (d: Buffer) => (buf += d.toString()));
    req.on("end", () => resolve(buf));
    req.on("error", () => resolve(buf));
  });
}

/** An OpenAI-compatible streaming endpoint that answers from the request. */
export async function startRoutedModel(delayMs = 40): Promise<RoutedModel> {
  const sockets = new Set<Socket>();
  let calls = 0;
  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const raw = await readBody(req);
    if (req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: "fake", object: "model" }] }));
      return;
    }
    let body: unknown = {};
    try {
      body = JSON.parse(raw);
    } catch {
      // An empty body is answered as a lead with nothing said.
    }
    const reply = route(body);
    let closed = false;
    res.on("close", () => (closed = true));
    await new Promise((r) => setTimeout(r, reply.wait ?? 0));
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    if ("tool" in reply) {
      calls += 1;
      const json = JSON.stringify(reply.tool.args);
      const cut = Math.max(1, Math.floor(json.length / 2));
      const call = (fn: Record<string, string>): Record<string, unknown> => ({
        role: "assistant",
        tool_calls: [{ index: 0, ...(fn["name"] === undefined ? {} : { id: `call_${calls}`, type: "function" }), function: fn }],
      });
      res.write(chunk(call({ name: reply.tool.name, arguments: json.slice(0, cut) }), null));
      await new Promise((r) => setTimeout(r, delayMs));
      if (closed) return;
      res.write(chunk(call({ arguments: json.slice(cut) }), null));
      res.write(chunk({}, "tool_calls"));
      res.end("data: [DONE]\n\n");
      return;
    }
    for (const piece of reply.text.split(/(?<=\s)(?=\S)/)) {
      if (closed) return;
      res.write(chunk({ content: piece }, null));
      await new Promise((r) => setTimeout(r, delayMs));
    }
    if (closed) return;
    res.write(chunk({}, "stop"));
    res.end("data: [DONE]\n\n");
  };
  const server: Server = createServer((req, res) => void handle(req, res));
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
    stop: () =>
      new Promise<void>((done) => {
        for (const s of sockets) s.destroy();
        server.close(() => done());
      }),
  };
}
