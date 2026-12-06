<script setup lang="ts">
// The confirmation macOS shows after Stop Golem.
import AppIcon from "./AppIcon.vue";
</script>

<template>
  <div class="mdialog">
    <AppIcon :size="52" />
    <div class="ttl">Stop Golem?</div>
    <div>golem stops running in the background and no longer starts when you log in.</div>
    <div class="row"><span class="def">Cancel</span><span class="ring">Stop Golem</span></div>
  </div>
</template>
