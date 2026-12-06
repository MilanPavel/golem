<script setup lang="ts">
// The first-run window (as apps/desktop/ui/index.html draws it) and the three moves under it.
import AppIcon from "./AppIcon.vue";
</script>

<template>
  <div class="stack">
    <div class="mwin frwin">
      <div class="tb">
        <div class="tl"><i></i><i></i><i></i></div>
        <div>Golem</div>
        <div></div>
      </div>
      <div class="frbody">
        <div class="frhead">
          <AppIcon :size="44" />
          <div>
            <div class="frh">Golem runs in the background</div>
            <div class="frp">So a chat keeps going when you close this window.</div>
          </div>
        </div>
        <div class="frc on">
          <i></i>
          <div>
            <b>Start now and when I log in</b>
            <span>A user service. Turn it off any time with Stop Golem in the menu.</span>
          </div>
        </div>
        <div class="frc">
          <i></i>
          <div>
            <b>Only while this app is open</b>
            <span>golem stops when you quit the app.</span>
          </div>
        </div>
        <div class="frrow"><span>Quit</span><span class="pri">Continue</span></div>
      </div>
    </div>
    <div class="flow">
      <div><b>1</b><span>Opened from elsewhere?<br />Moves itself to Applications</span></div>
      <i></i>
      <div><b>2</b><span>Starts golem in the background,<br />for your user only</span></div>
      <i></i>
      <div><b>3</b><span>Opens golem, then<br />lives in the menu bar</span></div>
    </div>
  </div>
</template>
