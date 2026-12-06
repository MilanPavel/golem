<script setup lang="ts">
// The separated "Remove everything" zone: a torn edge, a red hatched ground, and commands that
// stay blurred and untouchable until the box is ticked.
import { onBeforeUnmount, onMounted, ref } from "vue";
import Icon from "./Icon.vue";

const open = ref(false);
const rip = ref<SVGSVGElement | null>(null);
const W = 1000;

/** The same jagged line every time (a fixed seed), so the server and the browser agree. */
function points(): string[] {
  let s = 23;
  const rnd = () => (s = (s * 9301 + 49297) % 233280) / 233280;
  const pts: string[] = [];
  for (let x = -4; x < W + 14; x += 13) pts.push(`${x},${(8 + rnd() * 16).toFixed(1)}`);
  return pts;
}
const PTS = points();
const line = PTS.join(" ");

let ro: ResizeObserver | null = null;
onMounted(() => {
  // Teeth keep their size: the viewBox follows the real width.
  const el = rip.value;
  if (!el?.parentElement) return;
  ro = new ResizeObserver(() => el.setAttribute("viewBox", `0 0 ${el.parentElement?.clientWidth ?? W} 34`));
  ro.observe(el.parentElement);
});
onBeforeUnmount(() => ro?.disconnect());
</script>

<template>
  <div class="rip">
    <svg ref="rip" viewBox="0 0 1000 34" preserveAspectRatio="none" aria-hidden="true">
      <polygon :points="`-4,40 ${line} ${W + 4},40`" fill="var(--golem-deny-soft)" />
      <polyline :points="line" fill="none" stroke="color-mix(in srgb, var(--golem-deny) 45%, transparent)" stroke-width="1.5" />
    </svg>
  </div>
  <section class="zone" :class="{ open }">
    <h2 id="remove-everything"><Icon name="warn" />Remove everything</h2>
    <p class="lede">
      Uninstalling keeps two things, so a new install picks up where you left off. Delete them only if you are sure. There is no undo.
    </p>
    <div class="kept">
      <div>
        <div class="h"><Icon name="info" />~/.golem</div>
        <ul>
          <li>Your chats and what golem remembers</li>
          <li>Settings, skills, routines, logs</li>
        </ul>
      </div>
      <div>
        <div class="h"><Icon name="key" />Keychain</div>
        <ul>
          <li>API keys and MCP tokens</li>
          <li>Relay identity: your paired iPhone</li>
        </ul>
      </div>
    </div>
    <label class="gate">
      <input v-model="open" type="checkbox" />
      I understand: this deletes my chats, memory, settings and keys for good.
    </label>
    <div class="locked" :inert="!open" :aria-hidden="!open"><slot /></div>
  </section>
</template>
