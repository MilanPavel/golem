<script setup lang="ts">
// The Mac download card: the icon, the facts that matter, and the button.
import AppIcon from "./AppIcon.vue";
import Icon from "./Icon.vue";
import { MAC_DMG, MAC_DMG_NAME } from "./links.ts";

const version = __GOLEM_VERSION__;
</script>

<template>
  <div class="dlcard">
    <div class="icon"><AppIcon :size="96" /></div>
    <h3>Golem for Mac</h3>
    <div class="meta">
      Apple silicon (M1 or newer){{ version ? ` · v${version}` : "" }} · <b>signed and notarized by Apple</b>
    </div>
    <div class="acts">
      <a class="btn-dl" :href="MAC_DMG">
        <span class="ic" aria-hidden="true">↓</span>
        <span>Download for Mac<small>{{ MAC_DMG_NAME }}</small></span>
      </a>
      <a class="btn-ghost" href="#homebrew"><Icon name="brew" />Or use Homebrew</a>
    </div>
  </div>
  <ul class="facts">
    <li><Icon name="check" />Updates itself</li>
    <li><Icon name="check" />Lives in the menu bar</li>
    <li><Icon name="check" />Your data stays on your computer</li>
  </ul>
</template>
