<script setup lang="ts">
// The end of the page: the headline, three links and the footer. The download itself is in the
// hero (HomeInstall.vue), so it is not repeated here.
import { withBase } from "vitepress";
import { REPO } from "../install/links.ts";
import PixelGolem from "../PixelGolem.vue";
import HomeRain from "./HomeRain.vue";
import HomeTear from "./HomeTear.vue";
</script>

<template>
  <section id="start" class="code start">
    <HomeTear kind="down" />
    <HomeRain style="opacity: 0.3" />
    <div class="wrap rel">
      <h2>Wake up, <b>golem.</b></h2>

      <div class="cta tight">
        <a class="btn pri" :href="withBase('/install')">Install golem</a>
        <a class="btn" :href="withBase('/guide/first-chat')">Your first chat</a>
        <a class="btn" :href="REPO">GitHub</a>
      </div>
      <footer>
        <a class="brand" href="#top"><PixelGolem :cell="3" decorative />golem</a>
        <span class="sp"></span>
        <a :href="withBase('/guide/introduction')">Docs</a>
        <a :href="withBase('/architecture')">How golem works</a>
        <a :href="withBase('/vision')">Vision</a>
        <a :href="withBase('/roadmap')">Roadmap</a>
        <a :href="`${REPO}/releases`">Releases</a>
      </footer>
    </div>
  </section>
</template>
