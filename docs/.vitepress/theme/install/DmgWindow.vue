<script setup lang="ts">
// The Finder window the DMG opens (600x400 plus the title bar): Golem, an arrow, Applications.
import AppIcon from "./AppIcon.vue";
</script>

<template>
  <div class="mini">
    <div class="mwin dmgwin">
      <div class="tb">
        <div class="tl"><i></i><i></i><i></i></div>
        <div>Golem</div>
        <div></div>
      </div>
      <div class="dmgbg">
        <svg class="sky" viewBox="0 0 300 130" fill="none" stroke="#3B2A1A" stroke-width="1.6" aria-hidden="true">
          <path d="M72 22a26 26 0 1 0 28 34a21 21 0 1 1-28-34z" stroke-opacity=".55" />
          <path d="M160 16v10M155 21h10M230 68v10M225 73h10M30 104v10M25 109h10M286 30v10M281 35h10" stroke-opacity=".45" stroke-width="1.3" />
        </svg>
        <svg class="ground" viewBox="0 0 600 30" preserveAspectRatio="none" fill="none" stroke="#3B2A1A" stroke-width="1.3" aria-hidden="true">
          <path d="M30 6q270-3 540 0" stroke-opacity=".6" />
          <path d="M70 15q160 3 330 0" stroke-opacity=".35" />
          <path d="M160 24q200-3 400 0" stroke-opacity=".25" />
        </svg>
        <div class="headline">Drag <em>Golem</em> to Applications,<br /><span>or just double-click it.</span></div>
        <svg class="arrow" viewBox="0 0 160 40" fill="none" stroke="#5c3d22" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M6 26C46 6 112 6 148 24" />
          <path d="M134 14l14 10-16 6" />
        </svg>
        <div class="slot golem">
          <div class="ico"><AppIcon :size="112" /></div>
          <div class="lab">Golem</div>
        </div>
        <div class="slot appsl">
          <div class="ico">
            <svg class="folder" viewBox="0 0 112 92" width="112" height="92" aria-hidden="true">
              <defs>
                <linearGradient id="gi-fdb" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stop-color="#8cc6f2" />
                  <stop offset="1" stop-color="#4f9be0" />
                </linearGradient>
              </defs>
              <path d="M6 14a6 6 0 0 1 6-6h28l8 8h52a6 6 0 0 1 6 6v8H6z" fill="#5fa6e3" />
              <rect x="6" y="22" width="100" height="64" rx="6" fill="url(#gi-fdb)" />
              <rect x="6" y="22" width="100" height="2" fill="#ffffff55" />
              <g fill="none" stroke="#2f6fae" stroke-opacity=".55" stroke-width="5" stroke-linecap="round"><path d="M44 72l12-30 12 30M48 62h16" /></g>
            </svg>
          </div>
          <div class="lab">Applications</div>
        </div>
      </div>
    </div>
  </div>
</template>
