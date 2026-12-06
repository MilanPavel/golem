// Which computer the visitor has, for the install area. The server renders the neutral "other"
// text; onMounted swaps in the real one (browser only, so the page builds to static HTML).

import { onMounted, ref } from "vue";
import { linuxArch, whichOS, type OS } from "./shared.ts";

export function useOs() {
  const os = ref<OS>("other");
  const arch = ref<"x64" | "arm64" | null>(null);

  onMounted(() => {
    os.value = whichOS();
    if (os.value === "linux") void linuxArch().then((a) => (arch.value = a));
  });

  return { os, arch };
}
