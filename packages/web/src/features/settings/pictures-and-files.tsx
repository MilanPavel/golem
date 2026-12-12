import { bytesText } from "@golem/view";
import { useId } from "react";
import type { ModelListResult } from "../../store/models.ts";
import { useFileUsage, useModelList, usePulls, useRouting } from "../../store/page-context.tsx";
import type { PullsSnapshot } from "../../store/pulls.ts";
import type { RoutingGetResult, RoutingSetParams } from "../../store/routing.ts";
import { ModelPick } from "./routing-model-pick.tsx";
import { readerAutoText, visionModels } from "./routing-derive.ts";
import { FieldError, type RoutingErrors } from "./routing-parts.tsx";
import { useRoutingSave } from "./use-routing-save.ts";

/** The words of this block. */
export const PICTURES_WORDS = {
  title: "Pictures and files",
  hint: "what golem keeps, and who reads a picture for a model that cannot see",
  reader: "Reader model",
  readerLine: "Describes pictures for models that can't see.",
  space: "Space used",
  spaceLine: "Kept pictures and files, on this Mac. Limits are in the config file.",
  unknown: "not known",
} as const;

/** `212 MB in 340 files`, `nothing kept yet`. */
export function spaceText(bytes: number, files: number): string {
  if (files === 0) return "nothing kept yet";
  return `${bytesText(bytes)} in ${files} ${files === 1 ? "file" : "files"}`;
}

export type PicturesAndFilesViewProps = {
  values: RoutingGetResult;
  listing: ModelListResult | null;
  pulls: PullsSnapshot;
  errors: RoutingErrors;
  /** From `file.usage`, or null while it is not known (a serve golem keeps no files). */
  usage: { bytes: number; files: number } | null;
  onChange: (patch: RoutingSetParams) => void;
};

/** The rows of Settings › Chat › Pictures and files: the reader model, and the space the kept files take. */
export function PicturesAndFilesView({ values, listing, pulls, errors, usage, onChange }: PicturesAndFilesViewProps) {
  const id = useId();
  const reader = values.roles.reader;
  const path = "routing.roles.reader";
  const models = visionModels(listing);
  return (
    <section aria-labelledby={`${id}-head`} data-setting="pictures" className="mt-8 flex flex-col gap-3">
      <h3 id={`${id}-head`} className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 text-base font-semibold text-ink">
        <span>{PICTURES_WORDS.title}</span>
        <span className="text-sm font-normal text-faint">{PICTURES_WORDS.hint}</span>
      </h3>
      <div className="flex flex-col rounded-lg border border-line bg-bg">
        <div data-setting="reader" className="grid grid-cols-1 items-center gap-3 px-4 py-3 @route:cols-route-job">
          <div>
            <b className="block text-sm font-medium">{PICTURES_WORDS.reader}</b>
            <span className="text-note text-muted">{PICTURES_WORDS.readerLine}</span>
          </div>
          <div className="flex flex-col gap-1">
            <ModelPick
              label={PICTURES_WORDS.reader}
              value={reader === "auto" ? null : reader}
              listing={listing}
              models={models}
              pulls={pulls}
              emptyText={readerAutoText(values.picked.reader)}
              onPick={(ref) => onChange({ roles: { reader: ref ?? "auto" } })}
              describedBy={errors[path] === undefined ? undefined : `${id}-reader-error`}
              invalid={errors[path] !== undefined}
              className="w-full text-meta"
            />
            <FieldError id={`${id}-reader-error`} path={path} errors={errors} />
          </div>
        </div>
        <div data-setting="space used" className="grid grid-cols-1 items-center gap-3 border-t border-line px-4 py-3 @route:cols-route-job">
          <div>
            <b className="block text-sm font-medium">{PICTURES_WORDS.space}</b>
            <span className="text-note text-muted">{PICTURES_WORDS.spaceLine}</span>
          </div>
          <span className="text-sm text-ink">{usage === null ? PICTURES_WORDS.unknown : spaceText(usage.bytes, usage.files)}</span>
        </div>
      </div>
    </section>
  );
}

/** The live block: it reads `routing.get`, the model list and `file.usage`, and saves the reader with `routing.set`. */
export function PicturesAndFiles() {
  const routing = useRouting();
  const listing = useModelList().data ?? null;
  const pulls = usePulls();
  const usage = useFileUsage();
  const { errors, save } = useRoutingSave();
  if (routing.data === undefined) return null;
  return <PicturesAndFilesView values={routing.data} listing={listing} pulls={pulls} errors={errors} usage={usage.data ?? null} onChange={(patch) => void save(patch)} />;
}
