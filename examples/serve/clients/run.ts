// Start a run of a workflow of the app, follow its events, and read the result.
// Needs Node 22 or newer (fetch is built in):
//
//   KEY=gk_app_... GOLEM=http://127.0.0.1:8080 node run.ts

// #region run
export async function runWorkflow(
  golem: string,
  key: string,
  user: string,
  workflow: string,
  input: Record<string, unknown>,
): Promise<{ status: string; output?: { result: unknown } }> {
  const auth = { Authorization: `Bearer ${key}` };

  // 1. Start. A retry with the same Idempotency-Key is the same run, not another.
  const started = await fetch(`${golem}/v1/workflows/${workflow}/runs`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
    body: JSON.stringify({ input, user }),
  });
  if (started.status !== 202) throw new Error(`start answered ${started.status}: ${await started.text()}`);
  const place = started.headers.get("Location") ?? "";

  // 2. Follow it. The stream ends after the run's last event.
  const events = await fetch(`${golem}${place}/events?user=${encodeURIComponent(user)}`, { headers: auth });
  if (!events.ok || events.body === null) throw new Error(`events answered ${events.status}`);
  const reader = events.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let name = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    pending += decoder.decode(value, { stream: true });
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      if (line.startsWith("event: ")) name = line.slice("event: ".length);
      else if (line.startsWith("data: ")) console.log(name, line.slice("data: ".length));
    }
  }

  // 3. Read the run. `output` has the result when the status is "completed".
  const finished = await fetch(`${golem}${place}?user=${encodeURIComponent(user)}`, { headers: auth });
  if (!finished.ok) throw new Error(`read answered ${finished.status}`);
  return (await finished.json()) as { status: string; output?: { result: unknown } };
}
// #endregion run

if (process.argv[1] === import.meta.filename) {
  const run = await runWorkflow(
    process.env["GOLEM"] ?? "http://127.0.0.1:8080",
    process.env["KEY"] ?? "",
    "u_demo",
    "count_words",
    { text: "one two three four" },
  );
  console.log(run.status, JSON.stringify(run.output?.result));
}
