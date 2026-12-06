<script setup lang="ts">
// The app icon: option D, Stone (carved blocks on sandstone), as picked for #1620. The same
// pixel golem as everywhere, drawn as bevelled blocks. Fixed colours, in both themes.
import { GOLEM_CELLS } from "../../golem.ts";

withDefaults(defineProps<{ size?: number }>(), { size: 96 });

const S = 7.6;
const OX = (100 - 9 * S) / 2;
const OY = (100 - 6 * S) / 2;
const B = S * 0.16;
const blocks = GOLEM_CELLS.map((c) => ({ eye: c.eye, x: OX + c.x * S, y: OY + c.y * S }));
</script>

<template>
  <svg class="appicon" :width="size" :height="size" viewBox="0 0 100 100" shape-rendering="crispEdges" aria-hidden="true">
    <defs>
      <clipPath id="gi-ic-c"><rect width="100" height="100" rx="22.4" /></clipPath>
      <linearGradient id="gi-ic-g" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#EADBC4" />
        <stop offset="1" stop-color="#D4BE9E" />
      </linearGradient>
    </defs>
    <g clip-path="url(#gi-ic-c)">
      <rect width="100" height="100" fill="url(#gi-ic-g)" />
      <template v-for="c in blocks" :key="`${c.x}-${c.y}`">
        <rect v-if="c.eye" :x="c.x" :y="c.y" :width="S" :height="S" fill="#2A1408" />
        <g v-else>
          <rect :x="c.x" :y="c.y" :width="S" :height="S" fill="#8E5E33" />
          <polygon
            :points="`${c.x},${c.y} ${c.x + S},${c.y} ${c.x + S - B},${c.y + B} ${c.x + B},${c.y + B} ${c.x + B},${c.y + S - B} ${c.x},${c.y + S}`"
            fill="#B98552"
          />
          <polygon
            :points="`${c.x + S},${c.y} ${c.x + S},${c.y + S} ${c.x},${c.y + S} ${c.x + B},${c.y + S - B} ${c.x + S - B},${c.y + S - B} ${c.x + S - B},${c.y + B}`"
            fill="#6B4322"
          />
          <rect :x="c.x + B" :y="c.y + B" :width="S - 2 * B" :height="S - 2 * B" fill="#9C6B3C" />
        </g>
      </template>
    </g>
    <rect x=".5" y=".5" width="99" height="99" rx="22" fill="none" stroke="#3b2a1a" stroke-opacity=".18" shape-rendering="geometricPrecision" />
  </svg>
</template>
