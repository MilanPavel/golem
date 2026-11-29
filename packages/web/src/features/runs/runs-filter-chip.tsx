import { cn } from "../../ui/cn.ts";
import { Link } from "../../ui/link.tsx";
import { Menu, MenuContent, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../../ui/menu.tsx";

const CHIP = "inline-flex items-center gap-2 rounded-full border px-2.5 py-1 text-xs outline-offset-2 outline-clay focus-visible:outline-2";

export type RunsFilterChipProps<V extends string> = {
  /** What the filter is: `Started by`. */
  name: string;
  /** The chip's words as they read now: `Started by: anyone`, `Started by: A routine`. */
  text: string;
  /** The choices; the chip also offers the way back to all. */
  options: readonly { value: V; label: string }[];
  /** The label of the choice that clears the filter: `Anyone`, `Any state`. */
  anyLabel: string;
  value: V | null;
  /** The address that has the filter cleared, for the ✕ beside the chip. */
  clearHref: string;
  /** The address that has the filter set to `value`. */
  hrefOf: (value: V) => string;
  onNavigate: (path: string) => void;
};

/** A filter of the Runs page: a chip that opens a menu of choices, and while one holds, a ✕ that clears it. The choice is in the address. */
export function RunsFilterChip<V extends string>({ name, text, options, anyLabel, value, clearHref, hrefOf, onNavigate }: RunsFilterChipProps<V>) {
  const active = value !== null;
  return (
    <span className="inline-flex items-center gap-1">
      <Menu>
        <MenuTrigger asChild>
          <button
            type="button"
            aria-label={`${text}. Change`}
            className={cn(CHIP, active ? "border-clay bg-clay-soft text-clay-ink" : "border-line text-muted hover:bg-sunken hover:text-ink")}
          >
            {text} <span aria-hidden="true">▾</span>
          </button>
        </MenuTrigger>
        <MenuContent aria-label={name}>
          <MenuRadioGroup
            value={value ?? ""}
            onValueChange={(next) => {
              const chosen = options.find((option) => option.value === next);
              onNavigate(chosen === undefined ? clearHref : hrefOf(chosen.value));
            }}
          >
            <MenuRadioItem value="">{anyLabel}</MenuRadioItem>
            {options.map((option) => (
              <MenuRadioItem key={option.value} value={option.value}>
                {option.label}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuContent>
      </Menu>
      {active ? (
        <Link href={clearHref} onNavigate={onNavigate} aria-label={`Clear ${name}`} className="rounded-full px-1.5 py-1 text-xs text-clay-ink outline-offset-2 outline-clay focus-visible:outline-2">
          <span aria-hidden="true">✕</span>
        </Link>
      ) : null}
    </span>
  );
}
