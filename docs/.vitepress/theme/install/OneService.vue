<script setup lang="ts">
// The formula and the cask both point into one background service, stamped "pick one".
</script>

<template>
  <div class="onesvc">
    <div class="osbox"><span class="osk">formula</span><code>brew install golem</code><small>terminal + service</small></div>
    <div class="osbox"><span class="osk">cask</span><code>brew install --cask golem-app</code><small>the app + service</small></div>
    <svg class="oslines" viewBox="0 0 400 70" preserveAspectRatio="none" fill="none" stroke-width="2" stroke-linecap="round" aria-hidden="true">
      <path d="M100 0C100 40 200 30 200 66" stroke="#5c3d22" />
      <path d="M300 0C300 40 200 30 200 66" stroke="#5c3d22" />
    </svg>
    <div class="ostarget"><span class="osk">one background service</span><code>dev.golem.daemon</code></div>
    <div class="osx">pick one</div>
  </div>
</template>
