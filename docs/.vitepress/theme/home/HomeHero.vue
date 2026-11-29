<script setup lang="ts">
// The hero: one page torn in two. The same content is drawn twice, the clay layer under and the
// code layer over, and the jagged line clips the code layer. The line sways a little by itself;
// the grip at its foot moves it (drag, or the arrow keys; double-click, Home or Escape puts it back).
// The line never follows the pointer.
import { onMounted, onUnmounted, ref } from "vue";
import HeroBody from "./HeroBody.vue";
import HomeRain from "./HomeRain.vue";
import { reducedMotion, seeded } from "./shared.ts";

const hero = ref<HTMLElement>();
const code = ref<HTMLElement>();
const clay = ref<HTMLElement>();
const t1 = ref<SVGPolylineElement>();
const t2 = ref<SVGPolylineElement>();
const grip = ref<HTMLButtonElement>();

const STEP = 13;
let stopAll = () => {};

onMounted(() => {
  const heroEl = hero.value;
  const codeEl = code.value;
  const gripEl = grip.value;
  const line1 = t1.value;
  const line2 = t2.value;
  if (!heroEl || !codeEl || !gripEl || !line1 || !line2) return;

  const reduced = reducedMotion();
  const rnd = seeded(7);
  const offs: number[] = [];
  let W = 0;
  let H = 0;
  let x = 0.5; // where the line is, as a share of the width
  let tx = 0.5; // where it is going
  let last = -1;
  let drag = false;
  let held = false; // moved by hand: the sway stops until it is put back
  let visible = true;
  let frame = 0;

  const clamp = (v: number) => Math.min(0.94, Math.max(0.06, v));

  function measure() {
    W = heroEl!.clientWidth;
    H = heroEl!.clientHeight;
    const n = Math.ceil((H + 4) / STEP) + 2;
    while (offs.length < n) offs.push((rnd() - 0.5) * 16);
    last = -1;
    // The grip sits between the golem and the headline.
    const gol = clay.value?.querySelector(".gol");
    const h1 = clay.value?.querySelector("h1");
    if (gol && h1) {
      const top = heroEl!.getBoundingClientRect().top;
      const mid = (gol.getBoundingClientRect().bottom + h1.getBoundingClientRect().top) / 2;
      gripEl!.style.top = `${(mid - top - 13).toFixed(0)}px`;
    }
    draw();
  }

  function draw() {
    if (Math.abs(x - last) < 0.0002) return;
    last = x;
    const cx = x * W;
    let pts = "";
    let poly = "";
    for (let i = 0, y = -2; y < H + 14; i++, y += STEP) {
      const px = (cx + (offs[i] ?? 0)).toFixed(1);
      pts += `${px},${y} `;
      poly += `${px}px ${y}px,`;
    }
    codeEl!.style.clipPath = `polygon(${poly}${W + 2}px ${H + 14}px,${W + 2}px -2px)`;
    line1!.setAttribute("points", pts);
    line2!.setAttribute("points", pts);
    gripEl!.style.transform = `translateX(${cx.toFixed(1)}px)`;
  }

  // One frame at a time, and none while the hero is off screen or nothing is moving.
  function loop(t: number) {
    frame = 0;
    if (!held) tx = 0.5 + (reduced ? 0 : 0.035 * Math.sin(t / 2600));
    x += (tx - x) * (drag ? 0.4 : 0.075);
    draw();
    const settling = Math.abs(tx - x) > 0.0002;
    if (visible && (settling || drag || (!held && !reduced))) frame = requestAnimationFrame(loop);
  }
  const kick = () => {
    if (!frame && visible) frame = requestAnimationFrame(loop);
  };

  const down = (e: PointerEvent) => {
    drag = held = true;
    gripEl.setPointerCapture(e.pointerId);
    kick();
  };
  const move = (e: PointerEvent) => {
    if (!drag) return;
    tx = clamp((e.clientX - heroEl.getBoundingClientRect().left) / W);
    kick();
  };
  const up = () => {
    drag = false;
  };
  const reset = () => {
    held = false;
    kick();
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      held = true;
      tx = clamp(tx + (e.key === "ArrowLeft" ? -0.04 : 0.04));
      kick();
    } else if (e.key === "Home" || e.key === "Escape") reset();
  };

  gripEl.addEventListener("pointerdown", down);
  gripEl.addEventListener("pointermove", move);
  gripEl.addEventListener("pointerup", up);
  gripEl.addEventListener("pointercancel", up);
  gripEl.addEventListener("dblclick", reset);
  gripEl.addEventListener("keydown", key);

  const size = new ResizeObserver(() => {
    measure();
    kick();
  });
  size.observe(heroEl);
  const seen = new IntersectionObserver((e) => {
    visible = e[0]?.isIntersecting ?? true;
    kick();
  });
  seen.observe(heroEl);
  void document.fonts?.ready.then(measure);
  measure();
  kick();

  stopAll = () => {
    cancelAnimationFrame(frame);
    size.disconnect();
    seen.disconnect();
    gripEl.removeEventListener("pointerdown", down);
    gripEl.removeEventListener("pointermove", move);
    gripEl.removeEventListener("pointerup", up);
    gripEl.removeEventListener("pointercancel", up);
    gripEl.removeEventListener("dblclick", reset);
    gripEl.removeEventListener("keydown", key);
  };
});
onUnmounted(() => stopAll());
</script>

<template>
  <header id="top" ref="hero" class="hero">
    <div ref="clay" class="layer clay">
      <svg class="sky" viewBox="0 0 300 130" fill="none" stroke="#3B2A1A" stroke-width="1.6" aria-hidden="true">
        <path d="M72 22a26 26 0 1 0 28 34a21 21 0 1 1-28-34z" stroke-opacity=".7" />
        <path
          d="M160 16v10M155 21h10M230 68v10M225 73h10M30 104v10M25 109h10M286 30v10M281 35h10"
          stroke-opacity=".6"
          stroke-width="1.3"
        />
      </svg>
      <svg class="ground" viewBox="0 0 1200 30" preserveAspectRatio="none" fill="none" stroke="#3B2A1A" stroke-width="1.3" aria-hidden="true">
        <path d="M40 6q560-3 1120 0" stroke-opacity=".8" />
        <path d="M90 15q300 3 620 0" stroke-opacity=".45" />
        <path d="M260 24q380-3 800 0" stroke-opacity=".3" />
      </svg>
      <HeroBody layer="clay" />
    </div>
    <div ref="code" class="layer code" aria-hidden="true" inert>
      <HomeRain class="dim" />
      <HeroBody layer="code" />
    </div>
    <svg class="tear" aria-hidden="true">
      <polyline ref="t1" class="t1" />
      <polyline ref="t2" class="t2" />
    </svg>
    <button
      ref="grip"
      class="grip"
      type="button"
      aria-label="Move the tear between clay and code"
      title="Drag to move the tear. Double-click to put it back."
    >
      ◂▸
    </button>
  </header>
</template>
