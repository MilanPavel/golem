<script setup lang="ts">
// For your apps: the animated workflow diagram, the API box, the four cards, and the badge.
// The diagram plays one story: the app starts a workflow, `golem serve` runs its steps, two models
// answer from outside, and the results go back to the app. The server draws the idle state, and so
// does the first browser render. After mount the loop starts, only while the diagram is on screen
// and the tab is visible. With reduced motion the finished state is drawn and nothing moves.
import { withBase } from "vitepress";
import { onMounted, onUnmounted, reactive, ref } from "vue";
import { GOLEM_CELLS } from "../../golem.ts";
import PixelGolem from "../PixelGolem.vue";
import HomeRain from "./HomeRain.vue";
import HomeTear from "./HomeTear.vue";
import { reducedMotion } from "./shared.ts";
import "./serve.css";

type StepState = "idle" | "on" | "done";

const STEPS = ["Fetch today's job ads", "Read every ad", "Score each one for Dana", "Pick the best three"];
const JOBS = [
  { title: "Staff Engineer, Platform", where: "Kiwi.com · Prague", match: "94%" },
  { title: "Engineering Manager", where: "Productboard · remote", match: "91%" },
  { title: "Principal Engineer, Data", where: "Mews · Prague", match: "88%" },
];

const svg = ref<SVGSVGElement>();
const wires = ref<Record<string, SVGPathElement | null>>({});

// Everything the story changes, as state. The idle values are what the server draws.
const steps = ref<StepState[]>(["idle", "idle", "idle", "idle"]);
const shown = ref(0); // job cards shown in the app
const status = ref("Finding today's jobs…");
const lit = reactive({ preq: false, presp: false, pm0: false, pm1: false });
const modelOn = reactive({ m0: false, m1: false });

const tick = (s: StepState) => (s === "done" ? "✓" : "○");

let dead = false;
const timers = new Set<ReturnType<typeof setTimeout>>();
const packets = new Set<SVGCircleElement>();
let stopAll = () => {};

onMounted(() => {
  const root = svg.value;
  if (!root) return;

  if (reducedMotion()) {
    status.value = "Three jobs made the cut.";
    steps.value = ["done", "done", "done", "done"];
    shown.value = 3;
    return;
  }

  let onScreen = false;
  const seen = new IntersectionObserver((e) => {
    onScreen = e[0]?.isIntersecting ?? false;
  }, { threshold: 0.2 });
  seen.observe(root);

  const wait = (ms: number) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        timers.delete(t);
        resolve();
      }, ms);
      timers.add(t);
    });

  // A light travels along a wire. `rev` sends it back the way it came.
  function fly(id: keyof typeof lit, ms: number, rev = false): Promise<void> {
    const path = wires.value[id];
    if (!path) return Promise.resolve();
    const len = path.getTotalLength();
    const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    dot.setAttribute("r", "4.5");
    dot.setAttribute("class", `pk${path.classList.contains("amb") ? " amb" : ""}`);
    lit[id] = true;
    return new Promise((resolve) => {
      let t0: number | undefined;
      const frame = (t: number) => {
        if (dead) return dot.remove(), packets.delete(dot), resolve();
        t0 ??= t;
        const k = Math.min(1, (t - t0) / ms);
        const pt = path.getPointAtLength(len * (rev ? 1 - k : k));
        dot.setAttribute("cx", String(pt.x));
        dot.setAttribute("cy", String(pt.y));
        if (!dot.parentNode) {
          root!.append(dot);
          packets.add(dot);
        }
        if (k < 1) requestAnimationFrame(frame);
        else {
          dot.remove();
          packets.delete(dot);
          resolve();
        }
      };
      requestAnimationFrame(frame);
    });
  }

  const start = (i: number) => (steps.value[i] = "on");
  const done = (i: number) => (steps.value[i] = "done");

  async function call(m: 0 | 1, n: number) {
    const wire = `pm${m}` as const;
    const model = `m${m}` as const;
    for (let i = 0; i < n; i++) {
      await fly(wire, 420);
      modelOn[model] = true;
      await wait(160);
      await fly(wire, 420, true);
    }
    modelOn[model] = false;
    lit[wire] = false;
  }

  async function run() {
    steps.value = ["idle", "idle", "idle", "idle"];
    shown.value = 0;
    lit.preq = lit.presp = lit.pm0 = lit.pm1 = false;
    status.value = "Finding today's jobs…";
    await wait(900);
    await fly("preq", 600);
    start(0);
    await wait(800);
    done(0);
    start(1);
    status.value = "golem is reading 214 job ads…";
    await call(0, 3);
    done(1);
    start(2);
    await call(0, 2);
    done(2);
    start(3);
    await call(1, 1);
    done(3);
    await fly("presp", 600);
    status.value = "Three jobs made the cut.";
    for (let i = 1; i <= 3; i++) {
      shown.value = i;
      await wait(380);
    }
    await wait(3600);
  }

  void (async () => {
    while (!dead) {
      while (!dead && (!onScreen || document.hidden)) await wait(400);
      if (dead) break;
      await run();
    }
  })();

  stopAll = () => seen.disconnect();
});

onUnmounted(() => {
  dead = true;
  stopAll();
  timers.forEach(clearTimeout);
  timers.clear();
  packets.forEach((p) => p.remove());
  packets.clear();
});

const bind = (id: string) => (el: unknown) => {
  wires.value[id] = (el as SVGPathElement | null) ?? null;
};
</script>

<template>
  <section id="apps" class="code sec">
    <HomeTear kind="down" />
    <HomeRain style="opacity: 0.13" />
    <div class="wrap rel">
      <div class="eye">For your apps · golem serve <span class="chip now">in progress</span></div>
      <h2>The agent you shaped<br /><b>ships as it is.</b></h2>
      <p class="lede">
        // serve mode is golem on a server, as the agent behind an application. It has nothing to do with your own
        computer: no Keychain, no personal chats, no files of yours. The people who talk to it are your app's users.
      </p>

      <div class="flow" tabindex="0" role="region" aria-label="Diagram: how an app uses golem serve. It scrolls sideways on a small screen.">
        <svg
          ref="svg"
          viewBox="0 0 1120 410"
          role="img"
          aria-label="Your app starts a workflow in golem serve. The workflow runs its steps, calls models that live outside, and sends the results back to the app."
        >
          <g aria-hidden="true">
            <!-- your app: a normal app -->
            <text class="cap" x="20" y="34">Your app</text>
            <g class="app">
              <rect class="win" x="20" y="48" width="290" height="330" rx="10" />
              <circle cx="38" cy="64" r="3.5" />
              <circle cx="50" cy="64" r="3.5" />
              <circle cx="62" cy="64" r="3.5" />
              <text class="hd" x="36" y="104">Morning, Dana.</text>
              <text class="sb" x="36" y="124">{{ status }}</text>
              <g v-for="(j, i) in JOBS" :key="j.title" class="job" :class="{ show: shown > i }">
                <rect x="36" :y="142 + i * 50" width="258" height="42" rx="6" />
                <text class="jt" x="48" :y="160 + i * 50">{{ j.title }}</text>
                <text class="jc" x="48" :y="175 + i * 50">{{ j.where }}</text>
                <text class="jm" x="282" :y="168 + i * 50" text-anchor="end">{{ j.match }}</text>
              </g>
              <g transform="translate(196 328)">
                <rect width="98" height="36" fill="#1B0C04" stroke="#D8894A" />
                <g transform="translate(8 9) scale(3)">
                  <rect v-for="c in GOLEM_CELLS" :key="`${c.x}-${c.y}`" :class="c.eye ? 'e' : 'b'" :x="c.x" :y="c.y" width="1.03" height="1.03" />
                </g>
                <text x="44" y="14" style="font-size: 7px; letter-spacing: 0.2em; fill: #d9b99a">RUN BY</text>
                <text x="44" y="28" style="font-size: 13px; font-weight: 800; fill: #fff">golem</text>
              </g>
            </g>
            <!-- wires -->
            <path :ref="bind('preq')" class="ln" :class="{ on: lit.preq }" d="M310 146H430" />
            <text class="dim" x="370" y="136" text-anchor="middle">start a workflow</text>
            <path :ref="bind('presp')" class="ln" :class="{ on: lit.presp }" d="M430 290H310" />
            <text class="dim" x="370" y="308" text-anchor="middle">the results</text>
            <!-- golem serve -->
            <rect class="hull" x="430" y="36" width="300" height="342" />
            <path class="brk" d="M424 44V30H438M736 370V384H722" />
            <g transform="translate(448 54) scale(4)">
              <rect v-for="c in GOLEM_CELLS" :key="`${c.x}-${c.y}`" :class="c.eye ? 'e' : 'b'" :x="c.x" :y="c.y" width="1.03" height="1.03" />
            </g>
            <text class="gt" x="496" y="68">golem serve</text>
            <text class="gs" x="496" y="84">on your server</text>
            <text class="wf" x="448" y="124">WORKFLOW · find_jobs.py</text>
            <g
              v-for="(label, i) in STEPS"
              :key="label"
              class="st"
              :class="{ on: steps[i] === 'on', done: steps[i] === 'done' }"
            >
              <rect x="448" :y="136 + i * 44" width="264" height="36" />
              <text class="ck" x="462" :y="159 + i * 44">{{ tick(steps[i] ?? "idle") }}</text>
              <text class="d" x="484" :y="159 + i * 44">{{ label }}</text>
            </g>
            <text class="gs" x="448" y="336">Every step is saved. Your rules and</text>
            <text class="gs" x="448" y="352">your budget apply to each one.</text>
            <!-- models -->
            <path class="wall" d="M790 36V378" />
            <text class="wt" transform="translate(808 207) rotate(90)" text-anchor="middle">MODELS STAY OUTSIDE</text>
            <path :ref="bind('pm0')" class="ln" :class="{ on: lit.pm0 }" d="M712 198C780 198 780 124 850 124" />
            <path :ref="bind('pm1')" class="ln amb" :class="{ on: lit.pm1 }" d="M712 286C780 286 780 284 850 284" />
            <text class="cap" x="850" y="34">Models you choose</text>
            <g class="m" :class="{ on: modelOn.m0 }">
              <rect class="nd" x="850" y="80" width="250" height="88" />
              <text class="cap" x="866" y="110">Open-source model</text>
              <text class="dim" x="866" y="132">on your own GPU</text>
              <text class="pr" x="1084" y="114" text-anchor="end">$0</text>
            </g>
            <g class="m paid" :class="{ on: modelOn.m1 }">
              <rect class="nd" x="850" y="240" width="250" height="88" />
              <text class="cap" x="866" y="270">Hosted frontier model</text>
              <text class="dim" x="866" y="292">only for the hard part</text>
              <text class="pr" x="1084" y="274" text-anchor="end">$$</text>
            </g>
          </g>
        </svg>
      </div>

      <div class="serve">
        <div class="box" data-n="the API">
          <pre><span class="c"># workflows/find_jobs.py is in your app's repository</span>
<span class="p">$</span> <span class="k">golem serve</span>
<span class="p">  ready on :8080 · /healthz · /readyz</span>

<span class="p">$</span> <span class="k">curl</span> $GOLEM/v1/workflows/find_jobs/runs \
    -H <span class="s">"Authorization: Bearer $KEY"</span> \
    -H <span class="s">"Idempotency-Key: dana-2026-12-01"</span> \
    -H <span class="s">"Content-Type: application/json"</span> \
    -d <span class="s">'{"input": {}, "user": "dana"}'</span></pre>
        </div>
        <div class="cards">
          <div>
            <h3>Workflows are your business logic</h3>
            <p>
              A workflow is a plain Python function. Every step is saved, so a crash or a deploy does not repeat
              a step that has finished.
            </p>
          </div>
          <div>
            <h3>Change the model, not the app</h3>
            <p>A model is just a URL. Move from a hosted model to your own GPU with one setting.</p>
          </div>
          <div>
            <h3>One simple API</h3>
            <p>Your app calls golem the way it calls any chat API. Or it starts a workflow and follows its progress.</p>
          </div>
          <div>
            <h3>Safe with nobody watching</h3>
            <p>
              You decide what the agent may do alone. Anything risky, like a refund, waits for a person in your app to
              approve it. Until you turn that on, it is refused.
            </p>
          </div>
        </div>
      </div>

      <div class="cta tight">
        <a class="btn" :href="withBase('/guide/serve')">Serve your agent: the guide</a>
      </div>

      <div class="runby">
        <div>
          <div class="eye">The badge</div>
          <h3>Apps built on golem say so.</h3>
          <p>
            A small mark for the corner of an app. It says this product's agent is golem, with its rules, its budget,
            and its record of every step.
          </p>
        </div>
        <div class="badges">
          <a class="gbadge big" href="#apps">
            <PixelGolem :cell="4" decorative />
            <span><small>run by</small><b>golem</b></span>
          </a>
        </div>
      </div>
    </div>
    <HomeTear kind="up" />
  </section>
</template>
