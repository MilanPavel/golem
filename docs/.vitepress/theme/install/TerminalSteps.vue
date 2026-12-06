<script setup lang="ts">
// Install from an archive, in four steps. The switch picks the archive; the commands follow it.
import { computed, ref } from "vue";
import CopyCommand from "./CopyCommand.vue";
import { ARCHIVES, archiveUrl, type Archive } from "./links.ts";
import Step from "./Step.vue";
import Steps from "./Steps.vue";

const props = withDefaults(defineProps<{ kinds?: Archive[] }>(), {
  kinds: () => ["linux-x64", "linux-arm64", "darwin-arm64"],
});

const kind = ref<Archive>(props.kinds[0] ?? "linux-x64");
const file = computed(() => `golem-${kind.value}.tar.gz`);
</script>

<template>
  <div class="archrow">
    For
    <div class="seg" role="tablist" aria-label="Which archive">
      <button
        v-for="k in kinds"
        :key="k"
        type="button"
        role="tab"
        :aria-selected="k === kind"
        @click="kind = k"
      >
        {{ ARCHIVES[k].label }}
      </button>
    </div>
  </div>
  <Steps>
    <Step title="Download">
      <p>The archive for your computer, from the latest release.</p>
      <CopyCommand :lines="[`curl -LO ${archiveUrl(kind)}`]" />
    </Step>
    <Step title="Unpack it in your home folder">
      <CopyCommand
        label="Terminal"
        :lines="[
          'mkdir -p ~/.local/opt/golem ~/.local/bin',
          `tar -xzf ${file} -C ~/.local/opt/golem --strip-components=1`,
          'ln -sf ~/.local/opt/golem/bin/golem ~/.local/bin/golem',
        ]"
      />
      <p>Make sure <code>~/.local/bin</code> is on your <code>PATH</code>.</p>
    </Step>
    <Step title="Keep it running">
      <p>Installs {{ ARCHIVES[kind].service }} for golem and its web page, and starts them.</p>
      <CopyCommand :lines="['golem install']" />
    </Step>
    <Step title="Open golem">
      <CopyCommand :lines="['golem  # opens golem in your browser', 'golem tui  # or chat in the terminal']" />
    </Step>
  </Steps>
</template>
