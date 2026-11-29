<script setup lang="ts">
// How it is built: the blueprint (standards on the left, golem's own parts on the right), the key,
// and the two lists. The figure is in the static HTML and fully drawn. When the page runs in a
// browser that allows motion, the script hides the lines and draws them in as the figure comes
// on screen.
import { onMounted, onUnmounted, ref } from "vue";
import { withBase } from "vitepress";
import { GOLEM_CELLS } from "../../golem.ts";
import { reducedMotion } from "./shared.ts";

const fig = ref<HTMLElement>();
const pending = ref(false);
const seen = ref(false);

const C = 15; // one golem pixel, in figure units
const GX = 212;
const GY = 120;
const cells = GOLEM_CELLS.map(({ x, y, eye }) => ({
  x: GX + C * x,
  y: GY + C * y,
  fill: eye ? "#2A1408" : "#9C6B3C",
}));
const gridX = Array.from({ length: 18 }, (_, i) => 30 + 30 * i);
const gridY = Array.from({ length: 11 }, (_, i) => 20 + 30 * i);

type Leg = { t: string; y: number; p: [number, number, number, number, number, number] };
const left: Leg[] = [
  { t: "Agent Skills", y: 60, p: [124, 56, 176, 56, 264, 128] },
  { t: "MCP", y: 125, p: [56, 121, 150, 121, 222, 152] },
  { t: "Chat Completions", y: 195, p: [156, 191, 186, 191, 219, 180] },
  { t: "JSON-RPC 2.0", y: 262, p: [124, 258, 196, 258, 249, 206] },
];
const right: Leg[] = [
  { t: "router", y: 60, p: [478, 56, 384, 56, 296, 128] },
  { t: "permissions", y: 125, p: [440, 121, 410, 121, 338, 152] },
  { t: "sandbox", y: 195, p: [472, 191, 374, 191, 341, 180] },
  { t: "crash recovery", y: 262, p: [418, 258, 364, 258, 310, 206] },
];
const pts = (p: Leg["p"]) => `${p[0]},${p[1]} ${p[2]},${p[3]} ${p[4]},${p[5]}`;

// The standards: each links to its home. `by` is the small label under the name.
const standards = [
  {
    name: "Agent Skills",
    href: "https://agentskills.io",
    by: "AAIF",
    aaif: true,
    text: "A skill is a folder with a <code>SKILL.md</code>. The skills you wrote for another agent work in golem unchanged.",
  },
  {
    name: "Model Context Protocol",
    href: "https://modelcontextprotocol.io",
    by: "AAIF",
    aaif: true,
    text: "golem is an MCP client. Any MCP server gives it tools, and you sign in to a server once in the browser.",
  },
  {
    name: "Agent2Agent",
    href: "https://github.com/a2aproject/A2A",
    by: "AAIF · in part",
    aaif: true,
    text: "Serve mode names the states of a run as A2A does, so an A2A front can come later. golem does not speak the A2A wire format yet.",
  },
  {
    name: "Chat Completions, SSE",
    by: "OpenAI · WHATWG",
    text: "How golem talks to any OpenAI-compatible model endpoint, and how your app talks to <code>golem serve</code>.",
  },
  {
    name: "JSON-RPC 2.0",
    by: "jsonrpc.org",
    text: "The messages between the daemon and the browser, the terminal, and the command line.",
  },
  {
    name: "JSON Schema",
    by: "json-schema.org",
    text: "What every tool accepts, checked before the tool runs.",
  },
  {
    name: "The serve API",
    by: "in progress",
    text: "One OpenAPI 3.1 document. Errors as RFC 9457 problem details, <code>Idempotency-Key</code> on retries, W3C Trace Context, Standard Webhooks, Prometheus metrics, an OCI image.",
  },
];

const own = [
  { name: "The agent loop", slug: "agent-loop", n: "01", text: "Model, tool, model again, with every step written to disk before the next." },
  { name: "Permissions", slug: "permissions", n: "07", text: "Rules that say allow, ask, or deny for each tool call, and “owner” in serve mode." },
  { name: "Sandboxes", slug: "sandboxes", n: "08", text: "The sandbox of the operating system, with golem deciding what a command may read, write, and reach." },
  { name: "The router", slug: "models", n: "11", text: "Which model gets which request, and what it may cost." },
  { name: "Sessions", slug: "sessions", n: "04", text: "A log on disk that a crash or a restart continues from." },
  { name: "Memory", slug: "memory", n: "12", text: "What golem keeps about you between chats, in files you can read and edit." },
  { name: "Workflows and helpers", slug: "helpers", n: "13", text: "Plain Python functions of saved steps, and second agents for one job." },
];

let observer: IntersectionObserver | undefined;

onMounted(() => {
  const el = fig.value;
  if (!el) return;
  if (reducedMotion()) return; // stays fully drawn
  pending.value = true;
  observer = new IntersectionObserver(
    (e) => {
      if (e[0]?.isIntersecting) {
        seen.value = true;
        observer?.disconnect();
      }
    },
    { threshold: 0.4 },
  );
  observer.observe(el);
});
onUnmounted(() => observer?.disconnect());
</script>

<template>
  <section id="open" class="clay sec">
    <div class="wrap">
      <div class="open">
        <div ref="fig" class="fig" :class="{ pending, in: seen }">
          <svg
            viewBox="0 0 560 330"
            role="img"
            aria-label="A blueprint of the golem. On the left the open standards it follows: Agent Skills, MCP, Chat Completions, JSON-RPC 2.0. On the right its own parts: router, permissions, sandbox, crash recovery."
          >
            <path v-for="x in gridX" :key="'x' + x" class="gr" :d="`M${x} 14V316`" />
            <path v-for="y in gridY" :key="'y' + y" class="gr" :d="`M14 ${y}H546`" />
            <circle class="geo" cx="280" cy="165" r="118" />
            <rect class="geo" x="178" y="63" width="204" height="204" />
            <ellipse cx="280" cy="213" rx="58" ry="3.5" fill="#3B2A1A" opacity=".15" />
            <rect v-for="(c, i) in cells" :key="i" :x="c.x" :y="c.y" :width="C + 0.3" :height="C + 0.3" :fill="c.fill" />
            <g v-for="l in left" :key="l.t">
              <polyline class="ld" pathLength="1" :points="pts(l.p)" />
              <circle class="dot" :cx="l.p[4]" :cy="l.p[5]" r="4.5" />
              <text class="std-t" x="22" :y="l.y" text-anchor="start">{{ l.t }}</text>
            </g>
            <g v-for="l in right" :key="l.t">
              <polyline class="ld" pathLength="1" :points="pts(l.p)" />
              <circle class="ring" :cx="l.p[4]" :cy="l.p[5]" r="4.5" />
              <text x="538" :y="l.y" text-anchor="end">{{ l.t }}</text>
            </g>
            <text class="cp" x="280" y="308" text-anchor="middle">fig. 1 — open standards on the left, golem's own parts on the right</text>
          </svg>
        </div>
        <div>
          <div class="eye">How it is built</div>
          <h2>A standard where one exists.<br /><em>Its own part where none does.</em></h2>
          <p class="lede">
            golem does not invent a format when a good open one is there. Your skills, your MCP servers, and your model endpoints work with
            other agents too, so nothing you make for golem is locked to it. What no standard covers yet, golem builds itself, in the open,
            and writes down why.
          </p>
          <div class="key"><span>an open standard</span><span>golem's own</span></div>
        </div>
      </div>

      <div class="std">
        <div>
          <h3>
            Follows a standard
            <small>AAIF = a project of the <a href="https://aaif.io/projects/">Agentic AI Foundation</a></small>
          </h3>
          <div v-for="s in standards" :key="s.name" class="r">
            <b>
              <a v-if="s.href" :href="s.href">{{ s.name }}</a>
              <template v-else>{{ s.name }}</template>
              <small :class="{ aaif: s.aaif }">{{ s.by }}</small>
            </b>
            <p v-html="s.text"></p>
          </div>
          <p class="note">
            <b>Not yet:</b> golem does not read <code>AGENTS.md</code> into the prompt, and Open Responses is planned as a second chat
            surface for serve mode.
          </p>
        </div>
        <div>
          <h3>golem's own <small>no standard to follow yet</small></h3>
          <div v-for="o in own" :key="o.slug" class="r">
            <b>
              <a :href="withBase(`/architecture/${o.slug}`)">{{ o.name }}</a>
              <small>chapter {{ o.n }}</small>
            </b>
            <p>{{ o.text }}</p>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style src="./standards.css"></style>
