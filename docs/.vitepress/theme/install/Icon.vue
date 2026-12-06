<script setup lang="ts">
import { ICONS, type IconName } from "./icons.ts";

defineProps<{ name: IconName }>();
</script>

<template>
  <span class="gi-icon" aria-hidden="true" v-html="ICONS[name]"></span>
</template>
