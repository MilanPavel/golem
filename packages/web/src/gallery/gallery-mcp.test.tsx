import { render } from "@testing-library/react";
import { test } from "vitest";
import { Gallery } from "./gallery.tsx";
import { expectDrawn, resetThemeAfterEach, showTheme } from "./gallery-test-utils.ts";

resetThemeAfterEach();

// The catalog cards and the import list are checked by features/settings/mcp.test.tsx; axe by gallery-axe.test.tsx.
test("the gallery's MCP servers section draws the catalog and the import list, with nothing and with some picked", () => {
  showTheme("slip");
  const { container } = render(<Gallery only="mcp-servers" />);
  expectDrawn(container, ["MCP servers, Catalog", "MCP servers, Import with nothing picked", "MCP servers, Import with some picked"]);
});
