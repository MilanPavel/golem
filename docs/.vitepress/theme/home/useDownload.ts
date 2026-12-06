// What the download button says for this visitor. The server renders the neutral "other" text;
// onMounted swaps in the real one (browser only, so the page builds to static HTML).

import { withBase } from "vitepress";
import { computed, onMounted, ref } from "vue";
import { downloads, whichOS, type OS } from "./shared.ts";

export function useDownload() {
  const os = ref<OS>("other");

  const dl = computed(() => {
    const d = downloads(__GOLEM_VERSION__)[os.value];
    return { ...d, href: d.site ? withBase(d.href) : d.href };
  });

  onMounted(() => {
    os.value = whichOS();
  });

  return { os, dl };
}
