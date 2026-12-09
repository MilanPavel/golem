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
  "-",
  { id: "routines", text: "Routines", kbd: "next 07:00 ›" },
  "-",
  { id: "pair", text: "Pair an iPhone…" },
  { id: "settings", text: "Settings…" },
  { id: "maint", text: "Maintenance", kbd: "›" },
  "-",
  { id: "about", text: "About Golem" },
  { id: "upd", text: "Check for updates…" },
  { id: "quit", text: "Quit Golem" },
];
// What Maintenance › holds. When one of these is highlighted, the submenu is shown open.
const SUB: Item[] = [
  { id: "login", text: "Open at login" },
  { id: "cmd", text: "Install the golem command" },
  { id: "stop", text: "Stop Golem" },
  { id: "remove", text: "Remove Golem…" },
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
        <div
          v-else
          class="it"
          :class="[m.cls, { hl: m.id === hl || (m.id === 'maint' && SUB.some((s) => s.id === hl)) }]"
        >
          <span>
            <span v-if="m.dot" class="dot">●</span>
            <span v-if="m.need" class="need">{{ m.text }}</span>
            <template v-else>{{ m.text }}</template>
          </span>
          <kbd v-if="m.kbd">{{ m.kbd }}</kbd>
        </div>
      </template>
    </div>
    <div v-if="SUB.some((s) => s.id === hl)" class="mmenu" style="margin-top: 6px">
      <div v-for="s in SUB" :key="s.id" class="it" :class="{ hl: s.id === hl }">
        <span>{{ s.text }}</span>
      </div>
    </div>
  </div>
</template>
