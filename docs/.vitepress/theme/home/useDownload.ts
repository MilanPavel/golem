// What the download button says for this visitor. The server renders the neutral "other" text;
// onMounted swaps in the real one (browser only, so the page builds to static HTML).

import { withBase } from "vitepress";
import { computed, onMounted, ref } from "vue";
import { downloads, linuxArch, whichOS, type OS } from "./shared.ts";

export function useDownload() {
  const os = ref<OS>("other");
  const arch = ref<"x64" | "arm64" | null>(null);

  const dl = computed(() => {
    const d = downloads(__GOLEM_VERSION__)[os.value];
    const sub = os.value === "linux" && arch.value ? d.sub.replace("x64 or arm64", arch.value) : d.sub;
    return { ...d, sub, href: d.site ? withBase(d.href) : d.href };
  });

  onMounted(() => {
    os.value = whichOS();
    if (os.value === "linux") void linuxArch().then((a) => (arch.value = a));
  });

  return { os, dl };
}
