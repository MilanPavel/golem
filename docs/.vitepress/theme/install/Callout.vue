<script setup lang="ts">
// A note, warning or danger block with an icon and a bold line, in the approval colours.
import Icon from "./Icon.vue";

defineProps<{ kind: "note" | "warn" | "danger"; title: string }>();
</script>

<template>
  <div class="call" :class="kind">
    <span class="ic"><Icon :name="kind === 'note' ? 'info' : 'warn'" /></span>
    <b class="t">{{ title }}</b>
    <div class="body"><slot /></div>
  </div>
</template>
