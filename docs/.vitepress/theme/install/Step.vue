<script setup lang="ts">
defineProps<{ title: string; optional?: boolean }>();
</script>

<template>
  <li>
    <h4>
      {{ title }}
      <span v-if="optional" class="opt">optional</span>
    </h4>
    <slot />
  </li>
</template>
