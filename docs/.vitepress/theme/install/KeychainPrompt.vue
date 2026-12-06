<script setup lang="ts">
// The macOS Keychain dialog, drawn in HTML so it never goes stale with a macOS version.
</script>

<template>
  <div class="mdialog" style="text-align: left; width: 340px">
    <div style="display: flex; gap: 12px; align-items: flex-start">
      <svg width="40" height="40" viewBox="0 0 40 40" style="flex: none" aria-hidden="true">
        <rect x="6" y="16" width="28" height="20" rx="4" fill="#c9a24a" />
        <path d="M12 16v-4a8 8 0 0 1 16 0v4" fill="none" stroke="#8b8f94" stroke-width="4" />
        <circle cx="20" cy="25" r="3" fill="#6b4d12" />
      </svg>
      <div>
        <div class="ttl" style="margin-top: 0">golem-daemon wants to use your confidential information stored in “golem” in your keychain.</div>
        <div style="color: #57524c">To allow this, enter the “login” keychain password.</div>
      </div>
    </div>
    <div class="pw">Password:<i>••••••••</i></div>
    <div class="row" style="justify-content: space-between"><span class="ring" style="flex: 1.3">Always Allow</span><span>Deny</span><span class="def">Allow</span></div>
  </div>
</template>
