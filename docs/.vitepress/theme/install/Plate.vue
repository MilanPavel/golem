<script setup lang="ts">
// A figure on parchment, the same in light and dark, as the docs figures and the home page.
defineProps<{ n: number; caption: string }>();
</script>

<template>
  <figure class="plate">
    <div class="stage"><slot /></div>
    <figcaption><b>Fig. {{ n }}</b>{{ caption }}</figcaption>
  </figure>
</template>
