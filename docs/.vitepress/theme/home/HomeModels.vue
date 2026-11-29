<script setup lang="ts">
// Models and routing: a card that shows each job going to the cheapest model that fits the job.
// The state is a function of one number, how many jobs have been asked. The server draws it after
// nine jobs, the first browser render is the same, and the loop starts only after mount, and only
// while the card is on screen and the tab is visible. With reduced motion it stays at nine.
import { computed, onMounted, onUnmounted, ref } from "vue";
import "./models.css";
import { reducedMotion } from "./shared.ts";

/** Each job and the place it goes: 0 your computer, 1 hosted small, 2 hosted frontier. */
const ASKS: [string, number][] = [
  ["rename a variable", 0],
  ["explain this stack trace", 0],
  ["summarize a PDF", 0],
  ["write a unit test", 0],
  ["draft the release notes", 1],
  ["fix the failing test", 0],
  ["plan the auth migration", 2],
  ["answer from my notes", 0],
  ["translate the README", 1],
  ["search the web, with sources", 0],
  ["read 40 files", 0],
  ["review a 2,000-line diff", 2],
];
const LN = ["on your computer", "hosted, small", "hosted, frontier"];
const PRICE = [0, 0.004, 0.06];
const COLS = [
  { h: "On your computer", p: "An open-source model on your own hardware. Free, and nothing leaves it." },
  { h: "Hosted, small", p: "A cheap hosted model, for when the local one is not enough." },
  { h: "Hosted, frontier", p: "The strongest model, for the few hard jobs. golem asks before it pays." },
];
const RULES = [
  { h: "You see what every answer cost", p: "Each reply shows its model and its price. A local answer says $0.00, and means it." },
  {
    h: "You set how it routes",
    p: "Keep a chat local only, pin it to one model, or let golem step up when a small model struggles. It asks before it pays.",
  },
  { h: "A budget it keeps to", p: "Set a daily limit. Once it is spent, golem stays on your computer, or asks you before it goes past." },
];

const asked = ref(9); // jobs asked so far
const card = ref<HTMLElement>();

// The counts start again every 24 jobs.
const lanes = computed(() => {
  const start = Math.floor((asked.value - 1) / 24) * 24;
  const out: number[] = [];
  for (let i = start; i < asked.value; i++) out.push(ASKS[i % ASKS.length]![1]);
  return out;
});
const last = computed(() => ASKS[(asked.value - 1) % ASKS.length]!);
const counts = computed(() => [0, 1, 2].map((l) => lanes.value.filter((x) => x === l).length));
const money = (v: number) => `$${v.toFixed(2)}`;
const spent = computed(() => money(counts.value[1]! * PRICE[1]! + counts.value[2]! * PRICE[2]!));
const would = computed(() => money(lanes.value.length * 0.06));

let stop = () => {};
onMounted(() => {
  const el = card.value;
  if (!el || reducedMotion()) return;
  let visible = false;
  let timer = 0;
  const run = () => {
    const want = visible && !document.hidden;
    if (want && !timer) timer = window.setInterval(() => asked.value++, 1900);
    else if (!want && timer) {
      clearInterval(timer);
      timer = 0;
    }
  };
  const seen = new IntersectionObserver((e) => {
    visible = e[0]?.isIntersecting ?? false;
    run();
  });
  seen.observe(el);
  document.addEventListener("visibilitychange", run);
  stop = () => {
    clearInterval(timer);
    seen.disconnect();
    document.removeEventListener("visibilitychange", run);
  };
});
onUnmounted(() => stop());
</script>

<template>
  <section id="models" class="clay sec">
    <div class="wrap">
      <div class="eye">Models and routing</div>
      <h2>Your models.<br /><em>Open source, hosted, or both.</em></h2>
      <p class="lede">
        The choice is yours. Run an open-source model on your own hardware, for free, with nothing leaving it. Start on a
        hosted frontier model if you prefer. Or use both, and let routing send each job to the cheapest model that fits the job.
      </p>

      <div ref="card" class="rt" role="group" aria-label="How golem routes jobs" aria-describedby="rt-desc">
        <p id="rt-desc" class="rt-desc">
          An example of routing. Each job goes to one of three places: an open-source model on your computer, a small hosted
          model, or a frontier hosted model. Most jobs stay on your computer and cost nothing. A few go to a hosted model.
          The card counts the jobs and the money spent in each place, and what the same jobs would have cost on the
          frontier model alone.
        </p>
        <div class="rt-ask" aria-hidden="true">
          <span>golem gets a job</span><b>{{ last[0] }}</b><i>→ {{ LN[last[1]] }}</i>
        </div>
        <div class="rt-cols">
          <div v-for="(c, l) in COLS" :key="l" class="rt-c" :class="{ hit: last[1] === l }">
            <h3>{{ c.h }}</h3>
            <p>{{ c.p }}</p>
            <div class="dots" :class="`l${l}`" aria-hidden="true">
              <i v-for="k in counts[l]" :key="k"></i>
            </div>
            <div class="rt-n" aria-hidden="true">
              <b>{{ counts[l] }}</b
              >jobs · <span>{{ money(counts[l]! * PRICE[l]!) }}</span>
            </div>
          </div>
        </div>
        <div class="rt-sum" aria-hidden="true">
          Spent so far: <b>{{ spent }}</b
          >. The same jobs, all on the frontier model: <b>{{ would }}</b
          >.
        </div>
      </div>

      <div class="rules">
        <div v-for="r in RULES" :key="r.h">
          <h3>{{ r.h }}</h3>
          <p>{{ r.p }}</p>
        </div>
      </div>
      <p class="mnote">
        Works with open-source models such as Qwen, Llama, Gemma, Mistral, and DeepSeek, through Ollama or any
        OpenAI-compatible server, and with hosted models from Anthropic, OpenAI, and Google.
      </p>
    </div>
  </section>
</template>
