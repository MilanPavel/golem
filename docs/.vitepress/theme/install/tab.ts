// Which computer's tab is open on /install. Shared by the tabs and by links that switch them.

import { ref } from "vue";

export type OsTab = "mac" | "linux" | "windows";

export const osTab = ref<OsTab>("mac");
