import { Search } from "lucide-react";
import type { ComponentProps } from "react";
import { cn } from "cn";
import { Input } from "@/components/ui/input";

/**
 * The app's search box: a magnifier at the start, a light border and the soft shadow the
 * composer uses, so every search (Playground presets, Atlas components) looks the same. It
 * is always `type="search"`; pass the label, placeholder, value and handler as to `Input`.
 */
export function SearchField({ className, ...props }: Omit<ComponentProps<typeof Input>, "type">) {
  return (
    <div className="relative">
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        type="search"
        className={cn("h-9 border-border bg-background pl-9 shadow-float narrow:h-11 dark:bg-background", className)}
        {...props}
      />
    </div>
  );
}
