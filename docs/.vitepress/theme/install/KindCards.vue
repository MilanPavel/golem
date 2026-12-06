<script setup lang="ts">
// The four ways golem was installed, as cards. Picking one shows its steps. The page cannot see
// how golem was installed, so nothing is preselected except by ?kind=… (the install page links so).
import { onMounted, ref } from "vue";
import AppIcon from "./AppIcon.vue";
import Icon from "./Icon.vue";
import type { IconName } from "./icons.ts";

export type Kind = "app" | "cask" | "formula" | "tar";

const KINDS: { id: Kind; title: string; sub: string; icon: IconName | null }[] = [
  { id: "app", title: "The app", sub: "downloaded from the site", icon: null },
  { id: "cask", title: "Homebrew cask", sub: "brew install --cask golem-app", icon: "app" },
  { id: "formula", title: "Homebrew formula", sub: "brew install golem", icon: "brew" },
  { id: "tar", title: "Terminal archive", sub: "Linux, or Mac without brew", icon: "term" },
];

const kind = ref<Kind | null>(null);

onMounted(() => {
  const k = new URLSearchParams(location.search).get("kind");
  if (KINDS.some((x) => x.id === k)) kind.value = k as Kind;
});

function pick(k: Kind) {
  kind.value = k;
  const u = new URL(location.href);
  u.searchParams.set("kind", k);
  history.replaceState(null, "", u);
}

/** Arrow keys move between the cards, as a tab list does. */
function move(e: KeyboardEvent, i: number) {
  const next = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : null;
  if (next === null) return;
  const t = KINDS[(next + KINDS.length) % KINDS.length];
  if (!t) return;
  pick(t.id);
  (document.getElementById(`kind-${t.id}`) as HTMLElement | null)?.focus();
}
</script>

<template>
  <div class="kinds" role="tablist" aria-label="How you installed golem">
    <button
      v-for="(k, i) in KINDS"
      :id="`kind-${k.id}`"
      :key="k.id"
      class="kind"
      type="button"
      role="tab"
      :aria-selected="kind === k.id"
      :aria-controls="`kindpanel-${k.id}`"
      :tabindex="kind === k.id || (kind === null && i === 0) ? 0 : -1"
      @click="pick(k.id)"
      @keydown="move($event, i)"
    >
      <span class="art"><AppIcon v-if="!k.icon" :size="36" /><Icon v-else :name="k.icon" /></span>
      <b>{{ k.title }}</b>
      <small>{{ k.sub }}</small>
    </button>
  </div>
  <slot name="tell" />
  <div v-if="kind === null" class="pickme">Pick one above, and the steps appear here.</div>
  <section
    v-for="k in KINDS"
    :id="`kindpanel-${k.id}`"
    :key="k.id"
    role="tabpanel"
    :aria-labelledby="`kind-${k.id}`"
    :hidden="kind !== k.id"
  >
    <slot :name="k.id" />
  </section>
</template>
