import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { GetModelsPage } from "./get-models-page.tsx";
import { estimateGb, bitsOf, mlxCatalog, mlxRepos, mlxRef } from "./get-models-mlx.tsx";
import { ModelTable } from "./models-table.tsx";
import { NO_ACTIONS, NO_PULLS, MLX_LISTING, OMLX_MODELS, SAMPLE_LISTING, omlxEngines } from "./models-sample.ts";

const withOmlx = MLX_LISTING;

function page(props: { listing?: typeof SAMPLE_LISTING; engine?: "ollama" | "omlx"; onEngine?: (engine: "ollama" | "omlx") => void; onPull?: (ref: string) => Promise<void> }) {
  return (
    <GetModelsPage
      listing={props.listing ?? withOmlx}
      pulls={NO_PULLS}
      onPull={props.onPull ?? (() => Promise.resolve())}
      onStop={() => Promise.resolve()}
      hf={NO_ACTIONS.hf}
      library={NO_ACTIONS.library}
      onBack={() => {}}
      {...(props.engine === undefined ? {} : { engine: props.engine })}
      {...(props.onEngine === undefined ? {} : { onEngine: props.onEngine })}
    />
  );
}

test("the For switch shows only when oMLX can run here", () => {
  const { unmount } = render(page({ listing: SAMPLE_LISTING }));
  expect(screen.queryByRole("group", { name: "Get models for" })).toBeNull();
  unmount();
  const { unmount: again } = render(page({ listing: { ...SAMPLE_LISTING, setup: { ...SAMPLE_LISTING.setup, engines: omlxEngines("unavailable") } } }));
  expect(screen.queryByRole("group", { name: "Get models for" })).toBeNull();
  again();
  render(page({}));
  expect(screen.getByRole("group", { name: "Get models for" })).toBeTruthy();
});

test("the switch asks for the other engine, and oMLX has two tabs", () => {
  const onEngine = vi.fn();
  render(page({ engine: "omlx", onEngine }));
  expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(expect.arrayContaining([expect.stringContaining("Picked for this Mac"), expect.stringContaining("Hugging Face")]));
  expect(screen.queryByRole("tab", { name: /Ollama library/ })).toBeNull();
  fireEvent.click(within(screen.getByRole("group", { name: "Get models for" })).getByRole("button", { name: "Ollama" }));
  expect(onEngine).toHaveBeenCalledWith("ollama");
});

test("downloading an MLX pick pulls the omlx ref", () => {
  const onPull = vi.fn(() => Promise.resolve());
  render(page({ engine: "omlx", onPull }));
  fireEvent.click(screen.getByRole("button", { name: "Download Qwen3.5 9B (MLX)" }));
  expect(onPull).toHaveBeenCalledWith("omlx/Qwen3.5-9B-4bit");
});

test("the picks are the omlx entries of the catalog, with their sizes", () => {
  const picks = mlxCatalog(withOmlx);
  expect(picks.length).toBeGreaterThan(0);
  expect(picks.every((pick) => pick.ref.startsWith("omlx/") && pick.source === "catalog")).toBe(true);
  render(page({ engine: "omlx" }));
  const list = screen.getByRole("list", { name: "MLX models for this Mac" });
  expect(within(list).getAllByRole("listitem")).toHaveLength(picks.length);
  expect(within(list).getByText("6 GB")).toBeTruthy();
});

test("an MLX repo's size is read from its name, and mlx-community comes first", () => {
  expect(bitsOf("Qwen3-8B-4bit")).toBe(4);
  expect(bitsOf("Llama-bf16")).toBe(16);
  expect(estimateGb("Qwen3-8B-4bit")).toBeCloseTo(4.2, 1);
  expect(estimateGb("Qwen3")).toBeNull();
  expect(mlxRef("mlx-community/x")).toBe("omlx/mlx-community/x");
  const found = mlxRepos({ repos: [{ id: "o/x-mlx", downloads: 1, likes: 1, gated: false }, { id: "mlx-community/y", downloads: 1, likes: 1, gated: false }] });
  expect(found.map((repo) => repo.id)).toEqual(["mlx-community/y", "o/x-mlx"]);
});

test("oMLX's table has an In memory column and a pin toggle", () => {
  const pin = vi.fn();
  render(<ModelTable label="oMLX models" models={OMLX_MODELS} defaultName={null} pulls={NO_PULLS} busy={false} onStar={() => {}} memory={{ load: () => {}, unload: () => {}, pin }} />);
  expect(screen.getByRole("columnheader", { name: "In memory" })).toBeTruthy();
  expect(screen.getByText("Pinned")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Keep Qwen3 · 8B · 4-bit in memory" }));
  expect(pin).toHaveBeenCalledWith(expect.objectContaining({ label: "Qwen3 · 8B · 4-bit" }), true);
  expect(screen.getByRole("columnheader", { name: "Context" })).toBeTruthy();
  expect(screen.getAllByText("40K").length).toBeGreaterThan(0);
});

test("the oMLX Hugging Face tab asks for MLX repos", async () => {
  const search = vi.fn(() => Promise.resolve({ repos: [] }));
  render(<GetModelsPage listing={withOmlx} pulls={NO_PULLS} onPull={() => Promise.resolve()} onStop={() => Promise.resolve()} hf={{ ...NO_ACTIONS.hf, search }} library={NO_ACTIONS.library} onBack={() => {}} engine="omlx" initialTab="hf" initialSearch="qwen" />);
  await waitFor(() => expect(search).toHaveBeenCalledWith("qwen", "mlx"));
});
