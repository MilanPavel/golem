<script setup lang="ts">
// Big computer tabs. The tab for the visitor's computer opens by itself and wears "your computer".
// The server draws Mac; the browser picks the real one after mount (home/shared.ts, whichOS).
import { onMounted, ref } from "vue";
import { whichOS, type OS } from "../home/shared.ts";
import Icon from "./Icon.vue";
import { osTab, type OsTab } from "./tab.ts";

const TABS: { id: OsTab; name: string; hint: string }[] = [
  { id: "mac", name: "Mac", hint: "app or Homebrew" },
  { id: "linux", name: "Linux", hint: "terminal · app soon" },
  { id: "windows", name: "Windows", hint: "coming soon" },
];

const mine = ref<OS>("other");
onMounted(() => {
  mine.value = whichOS();
  if (mine.value !== "other") osTab.value = mine.value;
});

/** Arrow keys move between the tabs, as a tab list does. */
function move(e: KeyboardEvent, i: number) {
  const next = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : null;
  if (next === null) return;
  const t = TABS[(next + TABS.length) % TABS.length];
  if (!t) return;
  osTab.value = t.id;
  (document.getElementById(`ostab-${t.id}`) as HTMLElement | null)?.focus();
}
</script>

<template>
  <div class="ostabs" role="tablist" aria-label="Your computer">
    <button
      v-for="(t, i) in TABS"
      :id="`ostab-${t.id}`"
      :key="t.id"
      class="ostab"
      type="button"
      role="tab"
      :aria-selected="osTab === t.id"
      :aria-controls="`ospanel-${t.id}`"
      :tabindex="osTab === t.id ? 0 : -1"
      @click="osTab = t.id"
      @keydown="move($event, i)"
    >
      <span v-if="mine === t.id" class="here">your computer</span>
      <Icon :name="t.id === 'mac' ? 'apple' : t.id" />
      <b>{{ t.name }}</b>
      <small>{{ t.hint }}</small>
    </button>
  </div>
  <section
    v-for="t in TABS"
    :id="`ospanel-${t.id}`"
    :key="t.id"
    class="ospanel"
    role="tabpanel"
    :aria-labelledby="`ostab-${t.id}`"
    :hidden="osTab !== t.id"
  >
    <slot :name="t.id" />
  </section>
</template>
