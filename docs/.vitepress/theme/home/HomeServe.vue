<script setup lang="ts">
// Serve mode: the picture (serveScene.ts), then one call step by step: the API call, the workflow it
// starts, the model the workflow asks, and the answer the app reads. The server draws the picture at
// rest. In a browser that allows motion, the story plays while the picture is on screen.
import { withBase } from "vitepress";
import { onMounted, onUnmounted, ref } from "vue";
import HomeRain from "./HomeRain.vue";
import HomeTear from "./HomeTear.vue";
import { playScene, sceneSvg, sceneSvgTall, stillScene } from "./serveScene.ts";
import { reducedMotion } from "./shared.ts";
import "./serve.css";

const svg = sceneSvg() + sceneSvgTall();
const scene = ref<HTMLElement>();
let stops: (() => void)[] = [];

onMounted(() => {
  const still = reducedMotion() || new URLSearchParams(location.search).has("still");
  // the wide and the tall picture: only the one on screen plays
  scene.value?.querySelectorAll("svg").forEach((el) => {
    if (still) stillScene(el);
    else stops.push(playScene(el));
  });
});
onUnmounted(() => stops.forEach((stop) => stop()));
</script>

<template>
  <section id="apps" class="code sec">
    <HomeTear kind="down" />
    <HomeRain style="opacity: 0.13" />
    <div class="wrap rel">
      <div class="eye">Serve mode · golem serve</div>
      <h2>Put the agent<br /><b>inside your own app.</b></h2>
      <p class="lede">
        In serve mode golem runs on a server and works for the users of your application. They never see golem. They
        see your app.
      </p>

      <div class="sceneframe" tabindex="0" role="region" aria-label="Picture: the app newMonday and golem serve behind it.">
        <div ref="scene" class="scene" v-html="svg"></div>
      </div>

      <div class="flow">
        <h3>One call, step by step</h3>
        <div class="steps">
          <div class="step">
            <div class="sh"><i>1</i>Your app calls the API</div>
            <pre><span class="k">POST</span> /v1/workflows/score_one/runs
Authorization: Bearer $KEY

{<span class="s">"user"</span>: <span class="s">"u_417"</span>,
 <span class="s">"input"</span>: {<span class="s">"posting"</span>: {…},
           <span class="s">"profile"</span>: {…}}}</pre>
            <p>The workflow's name is in the address. <code>user</code> is your own id for the person.</p>
          </div>
          <div class="arrow" aria-hidden="true"></div>
          <div class="step mid">
            <div class="sh"><i>2</i>golem runs your workflow</div>
            <pre><span class="c"># golem/workflows/score_one.py</span>
@workflow(title=<span class="s">"Score a posting"</span>)
<span class="k">async def</span> score_one(run: Run):
    answer = <span class="k">await</span> <mark>run.llm(</mark>
        ask(run.inputs), schema=Answer,
        key=<span class="s">"score"</span>,
        title=<span class="s">"Judge the posting"</span>,
    )
    <span class="k">return</span> judge(answer)</pre>
            <div class="down" aria-hidden="true"></div>
            <div class="sh"><i>3</i>The workflow asks your model</div>
            <pre><span class="c"># golem/config.toml</span>
default_model = <span class="s">"anthropic/claude-sonnet-4-5"</span></pre>
            <p>A Python function in your repository. Change the model in one line.</p>
          </div>
          <div class="arrow" aria-hidden="true"></div>
          <div class="step">
            <div class="sh"><i>4</i>Your app reads the answer</div>
            <pre><span class="k">GET</span> /v1/runs/run_7Hq2Kd9x?user=u_417

{<span class="s">"status"</span>: <span class="s">"completed"</span>,
 <span class="s">"output"</span>: {<span class="s">"score"</span>: 92,
            <span class="s">"verdict"</span>: <span class="s">"strong"</span>},
 <span class="s">"usage"</span>: {<span class="s">"cost_usd"</span>: 0.017}}</pre>
            <p>The result, and what this run cost for this user.</p>
          </div>
        </div>
      </div>

      <div class="cta left">
        <a class="btn pri" :href="withBase('/guide/serve')">Serve your own agent: the guide</a>
        <a class="btn" href="https://github.com/MilanPavel/newmonday">newMonday on GitHub</a>
      </div>
    </div>
    <HomeTear kind="up" />
  </section>
</template>
