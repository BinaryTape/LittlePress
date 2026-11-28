import { Select } from "@base-ui/react/select";
import { Check, ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "cn";

export type MenuSelectItem = {
  value: string;
  /** The short name shown in the field and in the list. */
  label: string;
  /** A small tag after the name, such as "Default". */
  badge?: string;
  /** A quieter second line in the list only, such as a model's full ID. */
  detail?: string;
};

/** The small tag after a name, in the field and in the list. */
export function MenuSelectBadge({ children }: { children: ReactNode }) {
  return <span className="flex-none rounded-full border border-border px-1.5 text-[11px] leading-[18px] font-medium whitespace-nowrap text-muted-foreground">{children}</span>;
}

/**
 * One choice from a short list (the model, the Web theme). It is a Base UI
 * Select drawn like the page picker at the top of the rail (`PlaygroundNavigation`): the field
 * shows the chosen name with the chevron centred on its right edge, and the list opens below it
 * with a check on the chosen entry. Arrow keys, typing a name, Enter and Escape work as in a
 * native select; the field is a combobox and the list a listbox.
 *
 * `look="chip"` is the model in the composer row: a small borderless pill that shows only the
 * name, cut off with an ellipsis when it is too long, and opens the list above it, at least as
 * wide as the pill. The list is the same in both looks.
 *
 * `fallback` is what the field shows when `value` is not in the list (a choice that is no longer
 * available); `invalid` draws that as an error.
 */
export function MenuSelect({ label, value, items, placeholder, onChange, disabled = false, invalid = false, fallback, describedBy, title, className, look = "field" }: {
  /** The accessible name of the field. */
  label: string;
  value: string | null;
  items: readonly MenuSelectItem[];
  /** Shown while nothing is chosen. */
  placeholder: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  invalid?: boolean;
  fallback?: string;
  describedBy?: string;
  /** A tooltip for the field, such as the chosen model's full ID. */
  title?: string;
  className?: string;
  look?: "field" | "chip";
}) {
  const chosen = items.find((item) => item.value === value) ?? null;
  const chip = look === "chip";
  return (
    <Select.Root
      items={items.map((item) => ({ value: item.value, label: item.label }))}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (typeof next === "string" && next !== value) onChange(next);
      }}
    >
      <Select.Trigger
        aria-label={label}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        title={title}
        className={cn(
          chip
            ? "menu-select-chip relative flex h-9 max-w-full min-w-0 items-center gap-1 rounded-full pr-2 pl-3 text-left text-sm text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:text-error aria-invalid:ring-1 aria-invalid:ring-error-border data-disabled:cursor-not-allowed data-disabled:opacity-50 data-disabled:hover:bg-transparent data-popup-open:bg-muted data-popup-open:text-foreground narrow:h-11 motion-reduce:transition-none"
            : "menu-select relative flex h-9 w-full min-w-0 items-center rounded-lg border border-border bg-background pr-8 pl-3 text-left text-sm text-foreground outline-none transition-colors hover:bg-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-error-border data-disabled:cursor-not-allowed data-disabled:opacity-50 data-disabled:hover:bg-background data-popup-open:bg-muted narrow:h-11 motion-reduce:transition-none dark:bg-background",
          className,
        )}
      >
        <Select.Value className="flex min-w-0 flex-1 items-center gap-1.5">
          {() => chosen ? (
            <>
              <span className="min-w-0 truncate">{chosen.label}</span>
              {chosen.badge && !chip ? <MenuSelectBadge>{chosen.badge}</MenuSelectBadge> : null}
            </>
          ) : (
            <span className={cn("min-w-0 truncate", invalid ? "text-error" : "text-muted-foreground")}>{fallback ?? placeholder}</span>
          )}
        </Select.Value>
        <Select.Icon className={cn("pointer-events-none flex text-muted-foreground", chip ? "flex-none" : "absolute top-1/2 right-2.5 -translate-y-1/2")}>
          <ChevronDown className={chip ? "size-3.5" : "size-4"} aria-hidden="true" />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Positioner className="isolate z-[100]" side={chip ? "top" : undefined} align={chip ? "start" : undefined} sideOffset={4} alignItemWithTrigger={false}>
          <Select.Popup className={cn(
            "max-h-(--available-height) overflow-y-auto overscroll-contain rounded-lg bg-popover p-1 text-sm text-popover-foreground shadow-float ring-1 ring-foreground/10 outline-hidden scrollbar-thin scrollbar-thumb-input",
            chip ? "w-max min-w-(--anchor-width) max-w-[min(320px,var(--available-width))]" : "w-(--anchor-width)",
          )}>
            {items.map((item) => (
              <Select.Item
                key={item.value}
                value={item.value}
                label={item.label}
                className="grid min-h-9 cursor-default grid-cols-[minmax(0,1fr)_16px] items-center gap-x-2 rounded-md px-2.5 py-1.5 outline-none select-none data-highlighted:bg-muted narrow:min-h-11"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <Select.ItemText className="min-w-0 truncate">{item.label}</Select.ItemText>
                  {item.badge ? <MenuSelectBadge>{item.badge}</MenuSelectBadge> : null}
                </span>
                <Select.ItemIndicator className="col-start-2 row-start-1 flex">
                  <Check className="size-4" aria-hidden="true" />
                </Select.ItemIndicator>
                {item.detail ? <span className="col-start-1 truncate text-xs text-muted-foreground">{item.detail}</span> : null}
              </Select.Item>
            ))}
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
}
