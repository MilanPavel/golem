import { createContext, useContext, useState, type ComponentType } from "react";
import type { DataSource } from "../../store/data.ts";
import { usePageActionsOrNull, useNavigate } from "../../store/page-context.tsx";
import { dataPath } from "../../store/router.ts";
import { fileKind } from "../../ui/file-kind.tsx";
import { LiveAddDialog } from "./data-screens.tsx";

/** Whether a file is a table golem can add as a data source: a csv or tsv, by its name. */
export function isTableFile(name: string): boolean {
  return fileKind(name).kind === "table";
}

export type SourceDialogProps = { open: boolean; fileName: string; onClose: () => void; onAdded: (source: DataSource) => void };

/** Where the offer opens the Add a source dialog and a source's page. The page sets it for itself; the gallery sets a stand-in. */
export type SourceOffer = { Dialog: ComponentType<SourceDialogProps>; go: (path: string) => void };
export const SourceOfferContext = createContext<SourceOffer | null>(null);

function LiveDialog({ open, fileName, onClose, onAdded }: SourceDialogProps) {
  return <LiveAddDialog open={open} fileName={fileName} onClose={onClose} onAdded={onAdded} />;
}

/** "Add as a data source" for a csv or tsv: opens the Add a source dialog for that file, then says "added as @name" with a link to the source. Nothing for any other file. */
export function AddFileAsSource({ name }: { name: string }) {
  const offer = useContext(SourceOfferContext);
  const live = usePageActionsOrNull() !== null;
  if (!isTableFile(name)) return null;
  if (offer !== null) return <Offer name={name} Dialog={offer.Dialog} go={offer.go} />;
  return live ? <LiveOffer name={name} /> : null;
}

function LiveOffer({ name }: { name: string }) {
  const go = useNavigate();
  return <Offer name={name} Dialog={LiveDialog} go={go} />;
}

function Offer({ name, Dialog, go }: { name: string } & SourceOffer) {
  const [open, setOpen] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  return (
    <>
      {added === null ? (
        <button type="button" onClick={() => setOpen(true)} className="text-meta text-clay-ink outline-offset-2 outline-clay hover:underline focus-visible:outline-2">
          Add as a data source
        </button>
      ) : (
        <span className="text-meta text-muted">
          added as{" "}
          <a
            href={dataPath(added)}
            onClick={(event) => {
              event.preventDefault();
              go(dataPath(added));
            }}
            className="text-clay-ink outline-offset-2 outline-clay hover:underline focus-visible:outline-2"
          >
            @{added}
          </a>
        </span>
      )}
      <Dialog
        open={open}
        fileName={name}
        onClose={() => setOpen(false)}
        onAdded={(source) => {
          setOpen(false);
          setAdded(source.name);
        }}
      />
    </>
  );
}
