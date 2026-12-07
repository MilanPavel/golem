<script setup lang="ts">
// The Linux download card: the icon, the facts that matter, the computer switch and the button.
import { ref } from "vue";
import AppIcon from "./AppIcon.vue";
import { linuxAppImage, linuxAppImageName, type LinuxArch } from "./links.ts";

const version = __GOLEM_VERSION__;
const kind = ref<LinuxArch>("x64");
const KINDS: { id: LinuxArch; label: string }[] = [
  { id: "x64", label: "Intel or AMD (x64)" },
  { id: "arm64", label: "Arm (arm64)" },
];
</script>

<template>
  <div class="dlcard">
    <div class="icon"><AppIcon :size="96" /></div>
    <h3>Golem for Linux</h3>
    <div class="meta">
      One AppImage, for your user · Ubuntu 22.04 or newer{{ version ? ` · v${version}` : "" }}
    </div>
    <div class="archrow">
      <div class="seg" role="tablist" aria-label="Your computer">
        <button
          v-for="k in KINDS"
          :key="k.id"
          type="button"
          role="tab"
          :aria-selected="k.id === kind"
          @click="kind = k.id"
        >
          {{ k.label }}
        </button>
      </div>
    </div>
    <div class="acts">
      <a class="btn-dl" :href="linuxAppImage(kind)">
        <span class="ic" aria-hidden="true">↓</span>
        <span>Download for Linux<small>{{ linuxAppImageName(kind) }}</small></span>
      </a>
      <a class="btn-ghost" href="#in-the-terminal">Or use the terminal</a>
    </div>
  </div>
  <ul class="facts">
    <li>Updates itself</li>
    <li>Lives in the tray</li>
    <li>No sudo, nothing outside your home folder</li>
  </ul>
</template>
