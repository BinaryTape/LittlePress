import { Select } from "@base-ui/react/select";
import { Check, ChevronsUpDown, FileText, MessageSquareText, MessagesSquare, Shield, type LucideIcon } from "lucide-react";
import type { PlaygroundRouteId } from "./playgroundRoutes";
import { playgroundRoutes } from "./playgroundRoutes";
import { useUiText } from "../shared/useInterfaceLanguage";
import { navigateWorkspace } from "../shared/navigation";

const icons: Record<PlaygroundRouteId, LucideIcon> = {
  widget: MessageSquareText,
  answer: MessagesSquare,
  report: FileText,
  aegis: Shield,
};

const items = playgroundRoutes.map((route) => ({ value: route.id, label: route.label }));

/**
 * The page picker at the top of the Playground rail: one level of pages, in a field drawn like the
 * preset search at the foot of the rail, with each page's icon beside its name.
 */
export function PlaygroundNavigation({ current }: { current: PlaygroundRouteId }) {
  const t = useUiText();
  const CurrentIcon = icons[current];
  return (
    <nav className="border-b border-border px-2 pt-2 pb-3" aria-label={t("Playground sections", "Playground 分类")}>
      <Select.Root
        items={items}
        value={current}
        onValueChange={(value) => {
          const route = playgroundRoutes.find((entry) => entry.id === value);
          if (route && route.id !== current) navigateWorkspace(route.path);
        }}
      >
        <Select.Trigger
          aria-label={t("Choose page", "选择页面")}
          className="relative flex h-9 w-full items-center gap-2 rounded-lg border border-border bg-background pr-8 pl-3 text-left text-sm text-foreground shadow-float outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 narrow:h-11 dark:bg-background"
        >
          <CurrentIcon aria-hidden="true" className="size-4 flex-none text-muted-foreground" />
          <Select.Value className="min-w-0 flex-1 truncate" />
          <Select.Icon className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-muted-foreground">
            <ChevronsUpDown className="size-4" aria-hidden="true" />
          </Select.Icon>
        </Select.Trigger>
        <Select.Portal>
          <Select.Positioner className="isolate z-[100]" sideOffset={4} alignItemWithTrigger={false}>
            <Select.Popup className="w-(--anchor-width) rounded-lg bg-popover p-1 text-sm text-popover-foreground shadow-float ring-1 ring-foreground/10 outline-hidden">
              {playgroundRoutes.map((route) => {
                const Icon = icons[route.id];
                return (
                  <Select.Item
                    key={route.id}
                    value={route.id}
                    className="flex h-9 cursor-default items-center gap-2 rounded-md px-2.5 outline-none select-none data-highlighted:bg-muted narrow:h-11"
                  >
                    <Icon aria-hidden="true" className="size-4 flex-none text-muted-foreground" />
                    <Select.ItemText className="flex-1">{route.label}</Select.ItemText>
                    <Select.ItemIndicator>
                      <Check className="size-4" aria-hidden="true" />
                    </Select.ItemIndicator>
                  </Select.Item>
                );
              })}
            </Select.Popup>
          </Select.Positioner>
        </Select.Portal>
      </Select.Root>
    </nav>
  );
}
