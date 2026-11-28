import { Sparkles } from "lucide-react";
import { cn } from "cn";

/**
 * What the Widget and Report pages show while nothing is open: one icon and one question,
 * centred above the composer. Presets and history stay in the rail. The page sizes it
 * (`className`) so it fills the room above its composer.
 */
export function EmptyStart({ title, className }: { title: string; className?: string }) {
  return (
    <div className={cn("empty-start grid place-content-center justify-items-center gap-3.5 text-center", className)}>
      <span className="grid size-9 place-items-center" aria-hidden="true">
        <Sparkles size={20} />
      </span>
      <h1 className="max-w-[620px] text-3xl leading-tight phone:text-2xl">{title}</h1>
    </div>
  );
}
