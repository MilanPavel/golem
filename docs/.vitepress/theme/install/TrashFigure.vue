<script setup lang="ts">
// Dragging Golem out of Applications into the Trash.
import AppIcon from "./AppIcon.vue";
import Icon from "./Icon.vue";
</script>

<template>
  <div class="trashfig">
    <div class="mwin" style="width: 230px">
      <div class="tb">
        <div class="tl"><i></i><i></i><i></i></div>
        <div>Applications</div>
        <div></div>
      </div>
      <div class="grid3">
        <div class="ghost-app"><div class="ph" style="background: #d9d4cc"></div>Calendar</div>
        <div class="drag-src"><AppIcon :size="44" /><span class="sel">Golem</span></div>
        <div class="ghost-app"><div class="ph" style="background: #d4d9d4"></div>Maps</div>
      </div>
    </div>
    <svg class="trarrow" viewBox="0 0 120 70" fill="none" stroke="#5c3d22" stroke-width="2" stroke-linecap="round" stroke-dasharray="2 6" aria-hidden="true">
      <path d="M6 40C40 0 84 0 112 34" />
    </svg>
    <div class="trash"><Icon name="trash" /><span>Trash</span></div>
    <div class="dragged"><AppIcon :size="44" /></div>
  </div>
</template>
