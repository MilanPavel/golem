<script setup lang="ts">
// A command with a copy button, as in the mock: a "$" prompt in clay, comments in italics, and
// the copied text without the comments.
import { computed } from "vue";
import { parseLines, useCopy } from "./copy.ts";
import Icon from "./Icon.vue";

const props = defineProps<{ lines: string[]; label?: string; danger?: boolean }>();
const parsed = computed(() => parseLines(props.lines));
const { copied, copy } = useCopy();
</script>

<template>
  <div class="cmd" :class="{ red: danger }">
    <div v-if="label" class="bar">
      <span class="dots"><i></i><i></i><i></i></span>
      {{ label }}
    </div>
    <pre :class="{ multi: lines.length > 1 }"><template v-for="(l, i) in parsed.shown" :key="i"><template v-if="i > 0">
</template><span v-if="l.bare && l.code.startsWith('#')" class="c">{{ l.code }}</span><template v-else-if="l.bare">{{ l.code }}</template><template v-else><span class="p">$ </span>{{ l.code }}<span v-if="l.comment" class="c">  {{ l.comment }}</span></template></template></pre>
    <button class="copy" :class="{ done: copied }" type="button" @click="copy(parsed.plain)">
      <Icon :name="copied ? 'check' : 'copy'" />
      <span>{{ copied ? "Copied" : "Copy" }}</span>
    </button>
  </div>
</template>
