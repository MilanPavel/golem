<script setup lang="ts">
// Get started, for the visitor's computer: three steps and the terminal way on a Mac, the terminal
// download on Linux, and "coming soon" on Windows. The footer is the same for everyone.
import { withBase } from "vitepress";
import AppIcon from "../install/AppIcon.vue";
import { useCopy } from "../install/copy.ts";
import { BREW_FORMULA, MAC_DMG, REPO, archiveUrl, linuxAppImage } from "../install/links.ts";
import PixelGolem from "../PixelGolem.vue";
import HomeRain from "./HomeRain.vue";
import HomeTear from "./HomeTear.vue";
import { useOs } from "./useOs.ts";

const { os, arch } = useOs();
const brew = useCopy(1400);
const linux = useCopy(1400);

/** The Linux commands, as copied (the page shows the URL short). */
const linuxCommands = (a: string) =>
  [
    `curl -LO ${archiveUrl(`linux-${a}` as "linux-x64")}`,
    "mkdir -p ~/.local/opt/golem ~/.local/bin",
    `tar -xzf golem-linux-${a}.tar.gz -C ~/.local/opt/golem --strip-components=1`,
    "ln -sf ~/.local/opt/golem/bin/golem ~/.local/bin/golem",
    "golem install",
  ].join("\n");
</script>

<template>
  <section id="start" class="code start">
    <HomeTear kind="down" />
    <HomeRain style="opacity: 0.3" />
    <div class="wrap rel">
      <div class="eye center">Get started</div>
      <h2>Wake up, <b>golem.</b></h2>

      <template v-if="os === 'mac' || os === 'other'">
        <div class="three">
          <div class="box" data-n="01">
            <span class="n">01 · DOWNLOAD</span>
            <h3>Get the app</h3>
            <p>One file for Apple silicon, notarized by Apple.</p>
            <div class="vis"><a class="btn pri" :href="MAC_DMG">↓ Download for Mac</a></div>
          </div>
          <div class="box" data-n="02">
            <span class="n">02 · OPEN</span>
            <h3>Drag to Applications</h3>
            <p>Or just double-click Golem. Then find it in the menu bar.</p>
            <div class="vis"><AppIcon :size="64" /></div>
          </div>
          <div class="box" data-n="03">
            <span class="n">03 · ASK</span>
            <h3>Say something</h3>
            <p>Pick a model and start. Or from anywhere:</p>
            <div class="vis">
              <span class="kbdhint">⌥ Space</span>&nbsp;&nbsp;<span style="color: var(--g-muted); font-size: 13px">Ask golem…</span>
            </div>
          </div>
        </div>
        <div class="box term small" data-n="or · homebrew · the terminal">
          <button class="cp" type="button" @click="brew.copy(BREW_FORMULA)">{{ brew.copied.value ? "copied" : "copy" }}</button>
          <pre><span class="p">$</span> <span class="k">brew install</span> milanpavel/golem/golem   <span class="c"># install</span>
<span class="p">$</span> <span class="k">golem</span>                                 <span class="c"># open golem in your browser</span>
<span class="p">$</span> cd ~/my-project &amp;&amp; <span class="k">golem tui</span>          <span class="c"># or chat in the terminal</span></pre>
        </div>
      </template>

      <template v-else-if="os === 'linux'">
        <div class="cta"><a class="btn pri" :href="linuxAppImage(arch ?? 'x64')">↓ Download for Linux</a></div>
        <p class="soonbig small">One AppImage for your user. No sudo. Make it executable and open it.</p>
        <div class="box term" :data-n="`linux · ${arch ?? 'x64'} · no sudo`">
          <button class="cp" type="button" @click="linux.copy(linuxCommands(arch ?? 'x64'))">
            {{ linux.copied.value ? "copied" : "copy" }}
          </button>
          <pre><span class="p">$</span> <span class="k">curl</span> -LO …/releases/latest/download/golem-linux-{{ arch ?? "x64" }}.tar.gz
<span class="p">$</span> <span class="k">mkdir</span> -p ~/.local/opt/golem ~/.local/bin
<span class="p">$</span> <span class="k">tar</span> -xzf golem-linux-{{ arch ?? "x64" }}.tar.gz -C ~/.local/opt/golem --strip-components=1
<span class="p">$</span> <span class="k">ln</span> -sf ~/.local/opt/golem/bin/golem ~/.local/bin/
<span class="p">$</span> <span class="k">golem install</span>     <span class="c"># a systemd user service</span>
<span class="p">$</span> <span class="k">golem</span>             <span class="c"># open golem in your browser</span></pre>
        </div>
        <div class="cta"><a class="btn" :href="withBase('/install?os=linux')">Linux install steps</a></div>
      </template>

      <template v-else>
        <p class="soonbig">The Windows app is coming soon. It will install for your user, like the Mac app.</p>
        <div class="cta"><a class="btn pri" :href="REPO">Watch releases on GitHub</a></div>
        <p class="soonbig small">On GitHub: Watch › Custom › Releases.</p>
      </template>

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
