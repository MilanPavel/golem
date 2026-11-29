<script setup lang="ts">
// The falling code behind a code section. Starts after mount, stops on unmount, and is drawn once,
// still, when the visitor asks for reduced motion.
import { onMounted, onUnmounted, ref } from "vue";
import { reducedMotion, startRain } from "./shared.ts";

const canvas = ref<HTMLCanvasElement>();
let stop = () => {};

onMounted(() => {
  if (canvas.value) stop = startRain(canvas.value, reducedMotion());
});
onUnmounted(() => stop());
</script>

<template>
  <canvas ref="canvas" class="rain" aria-hidden="true"></canvas>
</template>
