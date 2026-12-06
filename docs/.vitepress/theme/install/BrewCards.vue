<script setup lang="ts">
// Homebrew, two cards: the formula (terminal) and the cask (the app).
import CopyCommand from "./CopyCommand.vue";
import Icon from "./Icon.vue";
import { BREW_CASK, BREW_FORMULA } from "./links.ts";
</script>

<template>
  <div class="brewgrid">
    <div class="bcard">
      <div class="hd"><Icon name="term" /><b>The formula</b><span class="k">terminal</span></div>
      <p>The <code>golem</code> command and its background service. No window, no menu bar.</p>
      <CopyCommand :lines="[BREW_FORMULA]" />
    </div>
    <div class="bcard">
      <div class="hd"><Icon name="app" /><b>The cask</b><span class="k">the app</span></div>
      <p>The same Mac app as the download, installed by Homebrew. It updates itself inside the app.</p>
      <CopyCommand :lines="[BREW_CASK]" />
    </div>
  </div>
</template>
