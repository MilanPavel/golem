<script setup lang="ts">
// A torn paper edge: along the top ("down") or bottom ("up") of a section, or down the middle ("v").
// It fills the width of its parent, so it is drawn after mount and again on resize.
import { onMounted, onUnmounted, ref } from "vue";
import { hEdge, vEdge } from "./shared.ts";

const props = defineProps<{ kind: "down" | "up" | "v" }>();

const el = ref<SVGSVGElement>();
const box = ref("");
const fill = ref("");
const edge = ref("");
let watch: ResizeObserver | undefined;

function draw() {
  const parent = el.value?.parentElement;
  if (!parent) return;
  if (props.kind === "v") {
    const h = parent.clientHeight;
    const pts = vEdge(h).join(" ");
    box.value = `0 0 44 ${h}`;
    edge.value = pts;
    fill.value = `-2,-4 ${pts} -2,${h + 4}`;
  } else {
    const w = parent.clientWidth;
    const pts = hEdge(w, props.kind === "down").join(" ");
    box.value = `0 0 ${w} 30`;
    edge.value = pts;
    fill.value = props.kind === "down" ? `-4,-2 ${pts} ${w + 4},-2` : `-4,32 ${pts} ${w + 4},32`;
  }
}

onMounted(() => {
  draw();
  if (el.value?.parentElement) {
    watch = new ResizeObserver(draw);
    watch.observe(el.value.parentElement);
  }
});
onUnmounted(() => watch?.disconnect());
</script>

<template>
  <svg ref="el" :class="kind === 'v' ? 'vtear' : ['htear', kind]" :viewBox="box || undefined" aria-hidden="true">
    <template v-if="edge">
      <polygon class="pf" :points="fill" />
      <polyline :points="edge" class="t1" style="stroke-width: 5" />
      <polyline :points="edge" class="t2" style="stroke-width: 1.5" />
    </template>
  </svg>
</template>
