import type { ReactNode } from "react";
import { cn } from "cn";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

export type Segment<T extends string> = { value: T; label: ReactNode; icon?: ReactNode; title?: string };

type SegmentedControlProps<T extends string> = {
  label: string;
  value: T;
  onChange: (value: T) => void;
  segments: readonly Segment<T>[];
  /**
   * Where the switch sits: `pill` centred above a preview, `fill` across the width of a panel
   * with equal segments, `wrap` at the start of a narrow rail.
   */
  look?: "pill" | "fill" | "wrap";
  className?: string;
};

/**
 * One choice out of a few: a shadcn/ui ToggleGroup (Base UI) in its outline style, as it comes.
 * Each segment is a button with `aria-pressed`; arrow keys move between them and Tab leaves the
 * group. Pressing the chosen segment again keeps it chosen.
 */
export function SegmentedControl<T extends string>({ label, value, onChange, segments, look = "pill", className }: SegmentedControlProps<T>) {
  return (
    <ToggleGroup
      aria-label={label}
      value={[value]}
      onValueChange={(next) => {
        const chosen = next[0] as T | undefined;
        if (chosen && chosen !== value) onChange(chosen);
      }}
      variant="outline"
      spacing={0}
      className={cn("max-w-full", look === "pill" ? "mx-auto" : look === "fill" ? "w-full" : null, className)}
    >
      {segments.map((segment) => (
        <ToggleGroupItem key={segment.value} value={segment.value} title={segment.title} className={look === "fill" ? "flex-1" : undefined}>
          {segment.icon}
          {segment.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
