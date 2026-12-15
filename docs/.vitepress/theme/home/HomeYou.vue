<script setup lang="ts">
// The "What it does" section. The list is a tab list; each entry shows a
// short clip of the real golem in the demo window. A clip is fetched only when its entry is chosen,
// and the first one only when the section comes near the screen. With reduced motion a clip does
// not start by itself: it has controls.
import { nextTick, onMounted, onUnmounted, ref } from "vue";
import { withBase } from "vitepress";
import { reducedMotion } from "./shared.ts";
import "./you.css";

const F = [
  { t: "Chat with sources", clip: "search", p: "It searches the web, reads the pages, and names the source of each claim." },
  {
    t: "Coding",
    clip: "code",
    p: "Every edit is a diff you allow. One panel lists the changed files, runs your checks, and can undo any change.",
  },
  {
    t: "Routines and the Inbox",
    clip: "inbox",
    p: "A prompt that runs by itself: on weekdays at 08:30, or when a PDF lands in a folder. What needs you waits in the Inbox.",
  },
  {
    t: "Workflows",
    clip: "workflows",
    p: "A Python function of steps, for a job that comes back every week. Finished steps are saved, so a restart does not repeat them.",
  },
  {
    t: "Your data",
    clip: "data",
    p: "Point it at CSV or Parquet files, or a Postgres or MySQL database, and ask in plain words. It shows the SQL it ran.",
  },
  {
    t: "In the terminal",
    clip: "tui",
    p: "The browser and the terminal talk to the same golem. Start a chat in one and continue in the other.",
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
  <section id="you" ref="section" class="clay two sec">
    <div class="wrap">
      <div class="eye">On your computer</div>
      <h2>What it does.</h2>
      <p class="lede">
        golem works in the folder you open it in, in the browser or in the terminal. Chats, files and memory stay on
        your computer.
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
      <p class="also">
        Also: <a :href="withBase('/guide/helpers')">helpers</a> that take one job each,
        <a :href="withBase('/guide/skills')">skills</a>, and <a :href="withBase('/guide/mcp')">MCP servers</a>.
      </p>
    </div>
  </section>
</template>
