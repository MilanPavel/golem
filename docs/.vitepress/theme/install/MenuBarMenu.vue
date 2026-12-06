<script setup lang="ts">
// The menu bar menu, in the order of apps/desktop/src-tauri/src/tray.rs. `hl` highlights one item.
import Icon from "./Icon.vue";
import PixelMark from "./PixelMark.vue";

withDefaults(defineProps<{ hl?: string }>(), { hl: "open" });

interface Item {
  id: string;
  text: string;
  cls?: string;
  kbd?: string;
  dot?: boolean;
  need?: boolean;
}
const MENU: (Item | "-")[] = [
  { id: "status", text: "Golem is running, 2 working", cls: "dim", dot: true },
  { id: "needs", text: "1 needs you", cls: "dim", need: true },
  { id: "first", text: "Run git push", cls: "dim ind" },
  { id: "allow", text: "Allow", cls: "ind" },
  { id: "deny", text: "Deny", cls: "ind" },
  "-",
  { id: "ask", text: "Ask golem…", kbd: "⌥Space" },
  { id: "open", text: "Open Golem" },
  { id: "pair", text: "Pair an iPhone…" },
  "-",
  { id: "pause", text: "Pause routines" },
  { id: "cmd", text: "Install the golem command" },
  { id: "stop", text: "Stop Golem" },
  { id: "remove", text: "Remove Golem…" },
  { id: "upd", text: "Check for updates…" },
  { id: "quit", text: "Quit" },
];
</script>

<template>
  <div class="menufig">
    <div class="menubar">
      <div class="apple">
        <span><Icon name="apple" /></span>
        <span style="font-weight: 600">Finder</span>
        <span>File</span>
        <span>Edit</span>
        <span>View</span>
      </div>
      <span class="gi open"><PixelMark :cell="2" /></span>
      <span>⌁</span>
      <span>Sat 9:41</span>
    </div>
    <div class="mmenu">
      <template v-for="(m, i) in MENU" :key="i">
        <hr v-if="m === '-'" />
        <div v-else class="it" :class="[m.cls, { hl: m.id === hl }]">
          <span>
            <span v-if="m.dot" class="dot">●</span>
            <span v-if="m.need" class="need">{{ m.text }}</span>
            <template v-else>{{ m.text }}</template>
          </span>
          <kbd v-if="m.kbd">{{ m.kbd }}</kbd>
        </div>
      </template>
    </div>
  </div>
</template>
