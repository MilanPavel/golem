<script setup lang="ts">
// "One agent, two lives" and the "For you" section. The list is a tab list; each entry shows a
// short clip of the real golem in the demo window. A clip is fetched only when its entry is chosen,
// and the first one only when the section comes near the screen. With reduced motion a clip does
// not start by itself: it has controls.
import { nextTick, onMounted, onUnmounted, ref } from "vue";
import { withBase } from "vitepress";
import HomeRain from "./HomeRain.vue";
import HomeTear from "./HomeTear.vue";
import { reducedMotion } from "./shared.ts";
import "./you.css";

const F = [
  {
    t: "Chat with sources",
    clip: "search",
    p: "It searches the web, reads the pages, and puts a source after each claim. Every chat is written to disk as it happens: close the window in the middle of an answer and the answer keeps going.",
  },
  {
    t: "Coding",
    clip: "code",
    p: "Each edit comes as a diff you allow. The Changes panel collects every file golem touched, runs your checks, and lets you take any change back.",
  },
  {
    t: "Routines and the Inbox",
    clip: "inbox",
    p: "A prompt golem runs by itself: weekdays at 08:30, or when a PDF lands in a folder. What needs you waits in the Inbox, on whatever screen you have.",
  },
  {
    t: "Workflows",
    clip: "workflows",
    p: "A Python function of steps, for the job that comes back every Monday. Every step is saved, so a restart never repeats finished work.",
  },
  {
    t: "Helpers",
    clip: "helpers",
    p: "A second agent for one job: a big read, several jobs at once, or a model that fits better. A worker writes in its own git copy and hands you a diff to apply, retry, or discard.",
  },
  {
    t: "Data",
    clip: "data",
    p: "Add a folder of CSV or Parquet files, or a Postgres or MySQL database, and ask in plain words. A read-only engine on your computer answers, and shows the SQL it ran.",
  },
  {
    t: "Skills",
    clip: "skills",
    p: "A skill is a folder with instructions and scripts for one kind of job. golem loads it only when the job calls for it, so it costs nothing until then. Write your own, or ask golem to write one.",
  },
  {
    t: "MCP servers",
    clip: "mcp",
    p: "Connect a server and its tools join the chat: GitHub, a database, your own service. golem asks before a tool runs, you can let the ones that only read run freely, and you sign in to a server once in the browser.",
  },
  {
    t: "In the terminal",
    clip: "tui",
    p: "The same daemon is behind the terminal and the browser. Start a chat in one and pick it up in the other. Approvals, routines, and runs work in both.",
  },
];

const section = ref<HTMLElement>();
const tabs: HTMLButtonElement[] = [];
const video = ref<HTMLVideoElement | null>(null);
const current = ref(0);
/** false until the section is near the screen or an entry is chosen: no clip is fetched before. */
const armed = ref(false);
const still = ref(false);

const clip = () => F[current.value]?.clip ?? "search";
const alt = () => `${F[current.value]?.t}. ${F[current.value]?.p}`;

/** true while the clip's window is on screen: the clip plays only then. */
let inView = false;
function play() {
  if (!still.value && inView) void video.value?.play().catch(() => undefined);
}

async function choose(i: number, focus = false) {
  current.value = i;
  armed.value = true;
  if (focus) tabs[i]?.focus();
  await nextTick();
  play();
}

function onKey(e: KeyboardEvent, i: number) {
  const n = F.length;
  let to = -1;
  if (e.key === "ArrowDown" || e.key === "ArrowRight") to = (i + 1) % n;
  else if (e.key === "ArrowUp" || e.key === "ArrowLeft") to = (i - 1 + n) % n;
  else if (e.key === "Home") to = 0;
  else if (e.key === "End") to = n - 1;
  if (to < 0) return;
  e.preventDefault();
  void choose(to, true);
}

let seen: IntersectionObserver | undefined;
let shown: IntersectionObserver | undefined;
onMounted(() => {
  still.value = reducedMotion();
  if (!section.value) return;
  seen = new IntersectionObserver(
    (e) => {
      if (!e.some((x) => x.isIntersecting)) return;
      armed.value = true;
      seen?.disconnect();
      void nextTick().then(play);
    },
    { rootMargin: "600px 0px" },
  );
  seen.observe(section.value);
  const win = document.getElementById("you-panel");
  if (win) {
    shown = new IntersectionObserver((e) => {
      inView = e.some((x) => x.isIntersecting);
      if (inView) play();
      else video.value?.pause();
    });
    shown.observe(win);
  }
});
onUnmounted(() => {
  seen?.disconnect();
  shown?.disconnect();
});
</script>

<template>
  <section class="split">
    <div class="clay">
      <div class="in">
        <div class="eye">For you</div>
        <h2>A personal agent with a serious harness.</h2>
        <p>
          It works in the folder you open it in, in your terminal or your browser. Everything is kept on your computer,
          and it asks first.
        </p>
        <ul>
          <li>Coding with diffs, checks, and undo</li>
          <li>Workflows, routines, and helpers that work without you</li>
          <li>Open-source or hosted models, your choice</li>
          <li>Questions over your own data: CSV, Parquet, Postgres</li>
          <li>Skills, MCP servers, and memory you can read and edit</li>
          <li>Every chat on disk, so nothing is lost in a crash</li>
        </ul>
        <a class="btn pri" href="#you">See what it does</a>
      </div>
    </div>
    <div class="code">
      <HomeRain style="opacity: 0.16" />
      <div class="in">
        <div class="eye">For your apps <span class="chip now">in progress</span></div>
        <h2>The agent behind an application.</h2>
        <p>
          Serve mode deploys the same agent files and workflows on a server. Your app's users talk to it. The models
          stay outside.
        </p>
        <ul>
          <li>One small container, no model inside</li>
          <li>An OpenAI-style API where the model is your agent's name</li>
          <li>Rules that hold with nobody watching</li>
          <li>Apps carry the "run by golem" badge</li>
        </ul>
        <a class="btn pri" href="#apps">See serve mode</a>
      </div>
      <HomeTear kind="up" style="--paper: #e7dac0" />
    </div>
    <HomeTear kind="v" />
  </section>

  <section id="you" ref="section" class="clay two sec">
    <div class="wrap">
      <div class="eye">For you · on your computer</div>
      <h2>Real work,<br /><em>while you watch or while you sleep.</em></h2>
      <p class="lede">
        A chat is the start. Around it golem has what an agent needs to be trusted with work: approvals, a sandbox, a
        record of every change, and ways to run without you.
      </p>
      <div class="feat">
        <div class="flist" role="tablist" aria-orientation="vertical" aria-label="What golem does for you">
          <button
            v-for="(f, i) in F"
            :id="`you-tab-${i}`"
            :key="f.clip"
            :ref="(el) => { if (el) tabs[i] = el as HTMLButtonElement; }"
            type="button"
            role="tab"
            aria-controls="you-panel"
            :aria-selected="current === i"
            :tabindex="current === i ? 0 : -1"
            @click="choose(i)"
            @keydown="onKey($event, i)"
          >
            <b>
              <span class="num">0{{ i + 1 }}</span
              >{{ f.t }}
            </b>
            <p>{{ f.p }}</p>
          </button>
        </div>
        <div id="you-panel" class="win" role="tabpanel" :aria-labelledby="`you-tab-${current}`">
          <div class="bar" aria-hidden="true"><i></i><i></i><i></i><span>demo-{{ clip() }}.mp4</span></div>
          <video
            ref="video"
            :key="clip()"
            :poster="withBase(`/demo-${clip()}.jpg`)"
            :src="armed ? withBase(`/demo-${clip()}.mp4`) : undefined"
            :controls="still"
            :aria-label="alt()"
            muted
            loop
            playsinline
            preload="metadata"
            width="1600"
            height="960"
          ></video>
        </div>
      </div>
    </div>
  </section>
</template>
