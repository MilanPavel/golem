// golem's look for the docs: the web UI's palette and type on VitePress's default theme
// (docs/design/index.md, ADR-034). The palette comes from tokens.css through config.mts.

import type { Theme } from "vitepress";
import DefaultTheme from "vitepress/theme";

// Self-hosted, as in the web UI, so no font request leaves the site.
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "@fontsource-variable/literata";
import "@fontsource-variable/literata/wght-italic.css";
import "@fontsource/silkscreen";
// The home page's code headlines: narrow capitals.
import "@fontsource/barlow-condensed/500.css";
import "@fontsource/barlow-condensed/600.css";
import "@fontsource/barlow-condensed/700.css";

import "virtual:golem-tokens.css";
import "./custom.css";
import "./home/home.css";
import "./install/install.css";

import { h } from "vue";
import GolemMermaid from "./GolemMermaid.vue";
import HomeHero from "./home/HomeHero.vue";
import HomeModels from "./home/HomeModels.vue";
import HomeServe from "./home/HomeServe.vue";
import HomeStandards from "./home/HomeStandards.vue";
import HomeStart from "./home/HomeStart.vue";
import HomeYou from "./home/HomeYou.vue";
import BrewCards from "./install/BrewCards.vue";
import Callout from "./install/Callout.vue";
import CopyCommand from "./install/CopyCommand.vue";
import DmgWindow from "./install/DmgWindow.vue";
import DownloadCard from "./install/DownloadCard.vue";
import LinuxCard from "./install/LinuxCard.vue";
import FirstRun from "./install/FirstRun.vue";
import GotoTab from "./install/GotoTab.vue";
import KindCards from "./install/KindCards.vue";
import KeychainPrompt from "./install/KeychainPrompt.vue";
import MenuBarMenu from "./install/MenuBarMenu.vue";
import RemoveZone from "./install/RemoveZone.vue";
import StopDialog from "./install/StopDialog.vue";
import TrashFigure from "./install/TrashFigure.vue";
import OneService from "./install/OneService.vue";
import OsTabs from "./install/OsTabs.vue";
import Plate from "./install/Plate.vue";
import Step from "./install/Step.vue";
import Steps from "./install/Steps.vue";
import TerminalSteps from "./install/TerminalSteps.vue";
import WindowsSoon from "./install/WindowsSoon.vue";
import NotFound from "./NotFound.vue";
import PixelGolem from "./PixelGolem.vue";
import SystemMap from "./SystemMap.vue";

export default {
  extends: DefaultTheme,
  // The pixel golem is the nav logo, and the 404 page is one of golem's full-screen states.
  Layout: () =>
    h(DefaultTheme.Layout, null, {
      "nav-bar-title-before": () => h(PixelGolem, { cell: 3, decorative: true }),
      "not-found": () => h(NotFound),
    }),
  enhanceApp({ app }) {
    app.component("GolemMermaid", GolemMermaid);
    app.component("PixelGolem", PixelGolem);
    app.component("HomeHero", HomeHero);
    app.component("HomeYou", HomeYou);
    app.component("HomeModels", HomeModels);
    app.component("HomeServe", HomeServe);
    app.component("HomeStandards", HomeStandards);
    app.component("HomeStart", HomeStart);
    app.component("SystemMap", SystemMap);
    app.component("BrewCards", BrewCards);
    app.component("Callout", Callout);
    app.component("CopyCommand", CopyCommand);
    app.component("DmgWindow", DmgWindow);
    app.component("DownloadCard", DownloadCard);
    app.component("LinuxCard", LinuxCard);
    app.component("FirstRun", FirstRun);
    app.component("GotoTab", GotoTab);
    app.component("KeychainPrompt", KeychainPrompt);
    app.component("KindCards", KindCards);
    app.component("RemoveZone", RemoveZone);
    app.component("StopDialog", StopDialog);
    app.component("TrashFigure", TrashFigure);
    app.component("MenuBarMenu", MenuBarMenu);
    app.component("OneService", OneService);
    app.component("OsTabs", OsTabs);
    app.component("Plate", Plate);
    app.component("Step", Step);
    app.component("Steps", Steps);
    app.component("TerminalSteps", TerminalSteps);
    app.component("WindowsSoon", WindowsSoon);
  },
} satisfies Theme;
