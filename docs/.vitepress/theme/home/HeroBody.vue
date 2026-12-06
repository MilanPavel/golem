<script setup lang="ts">
// The hero's content, written once. HomeHero draws it in two layers: clay underneath, code on top,
// cut by the tear. The code layer is a copy for the eye only, so its links are out of the tab order.
import { withBase } from "vitepress";
import { onMounted, onUnmounted, reactive, ref } from "vue";
import { GOLEM_CELLS, GOLEM_HEIGHT, GOLEM_WIDTH } from "../../golem.ts";
import HomeDownload from "./HomeDownload.vue";
import { reducedMotion, seeded } from "./shared.ts";
import { useDownload } from "./useDownload.ts";

const props = defineProps<{ layer: "clay" | "code" }>();

const BREW = "brew install milanpavel/golem/golem";
const tab = props.layer === "clay";
const { dl } = useDownload();

// The 9x6 grid, with a blank where the figure has none. The code layer shows a bit in each pixel.
const rnd = seeded(7);
const cells = Array.from({ length: GOLEM_WIDTH * GOLEM_HEIGHT }, (_, i) => {
  const hit = GOLEM_CELLS.find((c) => c.y * GOLEM_WIDTH + c.x === i);
  return hit ? { kind: hit.eye ? "e" : "b", bit: 0 } : null;
});
const bits = reactive(cells.map(() => (rnd() > 0.5 ? 1 : 0)));

let flip: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
  if (props.layer !== "code" || reducedMotion()) return;
  const live = cells.flatMap((c, i) => (c?.kind === "b" ? [i] : []));
  flip = setInterval(() => {
    for (let n = 0; n < 4; n++) {
      const i = live[Math.floor(Math.random() * live.length)];
      if (i !== undefined) bits[i] = bits[i] ? 0 : 1;
    }
  }, 160);
});
onUnmounted(() => clearInterval(flip));

const copied = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;
async function copy() {
  await navigator.clipboard?.writeText(BREW);
  copied.value = true;
  clearTimeout(timer);
  timer = setTimeout(() => (copied.value = false), 1400);
}
onUnmounted(() => clearTimeout(timer));
</script>

<template>
  <div class="hin">
    <div class="hmain">
      <div class="stage">
        <div class="cap l">Wake it with a word.<small>your computer · your models · your files</small></div>
        <div class="gol" data-gol aria-hidden="true">
          <template v-for="(c, i) in cells" :key="i">
            <i v-if="!c"></i>
            <i v-else :class="c.kind" :data-d="bits[i]"></i>
          </template>
        </div>
        <div class="cap r">$ golem serve<small>one container · any model endpoint</small></div>
      </div>
      <component :is="tab ? 'h1' : 'div'" class="hh">
        <span class="l">Your own AI agent,<br /><em>on your computer.</em></span>
        <span class="r">The same agent,<br /><b>behind your apps.</b></span>
      </component>
      <p class="sub">
        golem lives on your computer. It writes code, runs workflows and routines while you are away, and asks before
        anything that matters. You choose the models: open-source ones on your own hardware, hosted frontier ones, or
        both. Then <code>golem serve</code> puts the same agent behind your own apps.
      </p>
      <div class="cta">
        <HomeDownload :dl="dl" :tab="tab" />
        <a class="more" href="https://github.com/MilanPavel/golem/releases" :tabindex="tab ? undefined : -1">All downloads →</a>
      </div>
      <div v-if="dl.cmd" class="orbrew">Or with Homebrew</div>
      <button v-if="dl.cmd" class="inst" type="button" :tabindex="tab ? undefined : -1" @click="copy">
        $ {{ BREW }} <span>{{ copied ? "copied" : "copy" }}</span>
      </button>
      <div class="plat">
        Mac today · Linux and Windows coming soon ·
        <a :href="withBase('/guide/introduction')" :tabindex="tab ? undefined : -1">read the docs</a>
      </div>
    </div>
  </div>
</template>
