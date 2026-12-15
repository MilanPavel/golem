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
            <text class="cp" x="280" y="308" text-anchor="middle">open standards on the left, golem's own parts on the right</text>
          </svg>
        </div>
        <div>
          <div class="eye">How it is built</div>
          <h2>Open standards where they exist.</h2>
          <p class="lede">
            Skills, MCP servers and model endpoints follow open standards, so what you set up for golem also works with
            other agents.
          </p>
          <p class="stdline">
            <b>Follows a standard:</b> Agent Skills, Model Context Protocol, Chat Completions, JSON-RPC 2.0, JSON
            Schema.<br />
            <b>golem's own:</b> the agent loop, permissions, the sandbox, the router, sessions, memory, workflows.
          </p>
          <div class="cta left"><a class="btn" :href="withBase('/architecture')">How golem works →</a></div>
        </div>
      </div>
    </div>
  </section>
</template>

<style src="./standards.css"></style>
