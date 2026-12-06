<script setup lang="ts">
// Windows, coming soon: the one place on the install page where the matrix shows, so it reads as
// "not yet". "Tell me" opens the repo; the line under it says what to click there.
import { onMounted, onUnmounted, ref } from "vue";
import { reducedMotion, startRain } from "../home/shared.ts";
import Icon from "./Icon.vue";
import { REPO } from "./links.ts";

const canvas = ref<HTMLCanvasElement | null>(null);
let stop: (() => void) | undefined;
onMounted(() => {
  if (canvas.value) stop = startRain(canvas.value, reducedMotion());
});
onUnmounted(() => stop?.());
</script>

<template>
  <div class="soon">
    <canvas ref="canvas" aria-hidden="true"></canvas>
    <Icon name="windows" class="win" />
    <h3>Golem for Windows<br /><b>is on its way.</b></h3>
    <p>It will install for your user only, like the Mac app.</p>
    <div class="acts">
      <a class="pri" :href="REPO"><Icon name="bell" />Tell me when it's ready</a>
    </div>
    <p class="how">On GitHub: Watch › Custom › Releases.</p>
  </div>
</template>
