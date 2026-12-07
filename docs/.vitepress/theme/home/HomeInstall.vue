<script setup lang="ts">
// The hero's install area, for the visitor's computer (home-install.html in the mock): the
// download button, what to trust about it, and the terminal way. Drawn in both hero layers; the
// code layer's links are out of the tab order.
import { withBase } from "vitepress";
import { computed } from "vue";
import Icon from "../install/Icon.vue";
import { useCopy } from "../install/copy.ts";
import { BREW_FORMULA, MAC_DMG, REPO, linuxAppImage } from "../install/links.ts";
import type { OS } from "./shared.ts";

const props = defineProps<{ os: OS; arch: "x64" | "arm64" | null; tab: boolean }>();

const version = __GOLEM_VERSION__;
const ver = version ? ` · v${version}` : "";
const ti = computed(() => (props.tab ? undefined : -1));
const install = (os?: string) => withBase(os ? `/install?os=${os}` : "/install");
const { copied, copy } = useCopy(1400);
</script>

<template>
  <template v-if="os === 'mac'">
    <div class="cta">
      <a class="dl" :href="MAC_DMG" :tabindex="ti">
        <span class="ic" aria-hidden="true">↓</span>
        <span><b>Download for Mac</b><small>Apple silicon{{ ver }}</small></span>
      </a>
      <a class="more" :href="install('mac')" :tabindex="ti">All downloads →</a>
    </div>
    <div class="easy"><span class="ok">Signed and notarized by Apple</span></div>
    <div class="orbrew">Or in the terminal, with Homebrew</div>
    <button class="inst" type="button" :tabindex="ti" @click="copy(BREW_FORMULA)">
      $ {{ BREW_FORMULA }} <span>{{ copied ? "copied" : "copy" }}</span>
    </button>
  </template>

  <template v-else-if="os === 'linux'">
    <div class="cta">
      <a class="dl" :href="arch ? linuxAppImage(arch) : install('linux')" :tabindex="ti">
        <span class="ic" aria-hidden="true">↓</span>
        <span><b>Download for Linux</b><small>AppImage · {{ arch ?? "x64 or arm64" }}{{ ver }}</small></span>
      </a>
      <a class="more" :href="install('linux')" :tabindex="ti">All downloads →</a>
    </div>
    <div class="easy"><span class="ok">No sudo</span><span class="sep">·</span><span class="ok">Runs as your user</span></div>
    <div class="orbrew">Or in the terminal</div>
    <div style="margin-top: 10px">
      <a class="more" :href="install('linux')" :tabindex="ti"><Icon name="prompt" /> Install steps for the terminal →</a>
    </div>
  </template>

  <template v-else-if="os === 'windows'">
    <div class="cta">
      <a class="dl ghost" :href="REPO" :tabindex="ti">
        <span class="ic" aria-hidden="true"><Icon name="clock" /></span>
        <span><b>Windows: coming soon</b><small>watch releases on GitHub</small></span>
      </a>
    </div>
    <div class="easy">
      Also on <a :href="install('mac')" :tabindex="ti">Mac</a> and in the terminal on
      <a :href="install('linux')" :tabindex="ti">Linux</a>
    </div>
  </template>

  <template v-else>
    <div class="cta">
      <a class="dl" :href="install()" :tabindex="ti">
        <span class="ic" aria-hidden="true">→</span>
        <span><b>Get golem</b><small>Mac and Linux apps</small></span>
      </a>
    </div>
    <div class="easy">Open this page on your computer to download.</div>
  </template>

  <div class="plat">
    Mac and Linux apps · Windows soon ·
    <a :href="install()" :tabindex="ti">install guide</a>
  </div>
</template>
