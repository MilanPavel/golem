<script setup lang="ts">
// The download button, for the visitor's computer (useDownload.ts). The server draws the neutral
// text; the real one is set after mount.
import type { Download } from "./shared.ts";

defineProps<{ dl: Download; tab?: boolean }>();
</script>

<template>
  <a class="dl" :href="dl.href" :tabindex="tab === false ? -1 : undefined">
    <span class="ic" aria-hidden="true">↓</span>
    <span>
      <b>{{ dl.title }}</b>
      <small>{{ dl.sub }}</small>
    </span>
  </a>
</template>
