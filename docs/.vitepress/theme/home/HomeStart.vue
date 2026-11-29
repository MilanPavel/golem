<script setup lang="ts">
// Get started: the three commands, the download button, and the footer.
import { withBase } from "vitepress";
import HomeDownload from "./HomeDownload.vue";
import HomeRain from "./HomeRain.vue";
import HomeTear from "./HomeTear.vue";
import { useDownload } from "./useDownload.ts";
import PixelGolem from "../PixelGolem.vue";

const { dl } = useDownload();
const REPO = "https://github.com/MilanPavel/golem";
</script>

<template>
  <section id="start" class="code start">
    <HomeTear kind="down" />
    <HomeRain style="opacity: 0.3" />
    <div class="wrap rel">
      <div class="eye center">Get started</div>
      <h2>Wake up, <b>golem.</b></h2>
      <div class="box term" data-n="apple silicon · homebrew">
        <pre><span class="p">$</span> <span class="k">brew install</span> milanpavel/golem/golem   <span class="c"># install</span>
<span class="p">$</span> <span class="k">golem</span>                                 <span class="c"># open golem in your browser</span>
<span class="p">$</span> cd ~/my-project &amp;&amp; <span class="k">golem tui</span>          <span class="c"># or chat in the terminal</span></pre>
      </div>
      <div class="cta"><HomeDownload :dl="dl" /></div>
      <div class="cta tight">
        <a class="btn" :href="withBase('/install')">Install guide</a>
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
