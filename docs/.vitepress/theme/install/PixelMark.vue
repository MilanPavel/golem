<script setup lang="ts">
// The pixel golem in two fixed colours, for figures that draw macOS (the menu bar is dark ink on a
// light bar whatever the site theme is).
import { GOLEM_CELLS, GOLEM_HEIGHT, GOLEM_WIDTH } from "../../golem.ts";

withDefaults(defineProps<{ cell?: number; body?: string; eye?: string }>(), {
  cell: 2,
  body: "#1d1a17",
  eye: "#f4efe6",
});
</script>

<template>
  <svg :width="GOLEM_WIDTH * cell" :height="GOLEM_HEIGHT * cell" :viewBox="`0 0 ${GOLEM_WIDTH} ${GOLEM_HEIGHT}`" shape-rendering="crispEdges" aria-hidden="true">
    <rect v-for="c in GOLEM_CELLS" :key="`${c.x}-${c.y}`" :x="c.x" :y="c.y" width="1.02" height="1.02" :fill="c.eye ? eye : body" />
  </svg>
</template>
