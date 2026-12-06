<script setup lang="ts">
// A link in the text that opens another computer's tab.
import { osTab, type OsTab } from "./tab.ts";

defineProps<{ to: OsTab }>();

function go(to: OsTab) {
  osTab.value = to;
  scrollTo({ top: 0, behavior: "smooth" });
}
</script>

<template>
  <a href="#" @click.prevent="go(to)"><slot /></a>
</template>
