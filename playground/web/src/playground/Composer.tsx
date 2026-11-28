import { ArrowUp, ChevronRight, Square } from "lucide-react";
import { cloneElement, useRef, type KeyboardEvent, type ReactElement, type ReactNode, type RefObject } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { useUiText } from "../shared/useInterfaceLanguage";
import { OptionsTrigger, type OptionsPanelState } from "./flow/options/OptionsPanel";

/** The rounded box that floats over the result; also the look of Report's folded one-line composer. */
export const composerBox = "grid rounded-3xl border border-border bg-background shadow-float transition-[border-color] focus-within:border-input motion-reduce:transition-none";
/** Where text sits in the text box; `ComposerExample` draws its example at the same place. */
const composerTextInset = "px-4 pt-3.5 pb-2 text-base leading-normal";
/** The borderless text box at the top of the box. */
export const composerText = `max-h-[132px] min-h-[58px] w-full resize-none border-0 bg-transparent ${composerTextInset} placeholder:text-muted-foreground focus-visible:outline-none`;
/** The round Options button at the start of the row: `<Button variant="ghost" size="icon">`, as big as send. */
export const composerIcon = "size-9 rounded-full text-muted-foreground narrow:size-11";

/**
 * A plain Tab in the empty box: it puts the example in the box instead of moving focus. With text
 * in the box Tab moves focus as usual, so the box never keeps focus twice in a row.
 */
export function takesExample(event: KeyboardEvent<HTMLTextAreaElement>, value: string) {
  return value === "" && event.key === "Tab" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && !event.nativeEvent.isComposing;
}

/**
 * The empty box's example question, ready to use (decided 2026-10-26): drawn where the
 * placeholder is, it ends in a small key that puts it in the box: a Tab keycap on a computer,
 * where Tab does the same, and an underlined "Use" on a touch screen. It only fills the box;
 * sending stays the user's own press, since a run calls a paid model.
 *
 * Put it in the text box's grid cell, after the text box: both take the first cell, so the cell
 * grows if the example wraps to more lines than the box shows. The box keeps the same text as
 * its `placeholder` for screen readers, drawn transparent (`exampleShown`), so it is said once.
 */
export function ComposerExample({ text, onUse }: { text: string; onUse: () => void }) {
  const t = useUiText();
  return (
    <p className={cn("composer-example pointer-events-none col-start-1 row-start-1 text-muted-foreground [overflow-wrap:anywhere]", composerTextInset)}>
      <span aria-hidden="true">{text}</span>
      <button
        type="button"
        // Tab in the box already does this, so the key is no second stop on the way through the page.
        tabIndex={-1}
        className="composer-example-use pointer-events-auto relative ml-1.5 inline-flex h-5 items-center rounded-md border border-border bg-background px-1.5 align-[1px] text-xs leading-none text-muted-foreground transition-colors before:absolute before:-inset-2 before:content-[''] hover:text-foreground pointer-coarse:ml-1 pointer-coarse:inline pointer-coarse:h-auto pointer-coarse:rounded-none pointer-coarse:border-0 pointer-coarse:bg-transparent pointer-coarse:px-0 pointer-coarse:align-baseline pointer-coarse:text-base pointer-coarse:leading-normal pointer-coarse:text-foreground pointer-coarse:underline pointer-coarse:underline-offset-4 pointer-coarse:before:-inset-x-2 pointer-coarse:before:-inset-y-3 motion-reduce:transition-none"
        aria-label={t("Use the example", "填入示例")}
        aria-keyshortcuts="Tab"
        // Keeps focus in the box when it already is there; the click puts it there otherwise.
        onPointerDown={(event) => event.preventDefault()}
        onClick={onUse}
      >
        <kbd className="font-sans pointer-coarse:hidden">Tab</kbd>
        <span className="hidden pointer-coarse:inline">{t("Use", "填入")}</span>
      </button>
    </p>
  );
}

/** For the text box while `ComposerExample` is shown: its own placeholder is not drawn. */
export const exampleShown = "placeholder:text-transparent";

/**
 * Puts the example in the box. Focus comes first, while still in the press, so a touch screen
 * opens its keyboard; the caret then ends after the example.
 */
export function putExample(box: RefObject<HTMLTextAreaElement | null>, text: string, setValue: (value: string) => void) {
  box.current?.focus();
  setValue(text);
}

type Send = {
  /** Run, Generate. */
  label: string;
  title: string;
  onClick: () => void;
  /** Off and out of the tab order (the Widget page: an empty box). */
  disabled?: boolean;
  /** Stays focusable so a click can say why it cannot run (the Report page). */
  unavailable?: boolean;
  className?: string;
};

/**
 * The composer at the bottom of the Widget and Report pages, so the two look and work the same
 * (decided 2026-10-24). Each page places it (`className`) and puts its own text box in it
 * (`children`); everything else is drawn here:
 *
 * - one line above the box: why send is unavailable when a run setting is the cause (`note`, in
 *   red; send and the Options button point `aria-describedby` at it), otherwise how the run is
 *   going or how it ended (`status`), with the run's elapsed time on the right (`timer`).
 *   Progress stays on one line. A blocking setting wraps so its reason remains readable;
 *   if Options can fix it, the note opens that panel directly.
 * - the box: the text box, then one row with the round Options button and the model (`model`,
 *   a `ComposerModel`) at the start and the round send button at the end. While a run is going
 *   send turns into Stop in the same place, so focus stays on it when the run ends.
 *
 * `box` replaces the box element (a `<section>`), so the Report page can make it the panel of
 * its fold; `folded` is shown above it while the box is folded away.
 */
export function Composer({ className, box, boxLabel, children, folded, options, optionsAttention, onOpenSettings, model, running, send, onStop, note, noteId, status, statusClassName, statusLang, timer }: {
  className?: string;
  box?: ReactElement<{ className?: string; children?: ReactNode }>;
  boxLabel?: string;
  children: ReactNode;
  folded?: ReactNode;
  options: OptionsPanelState;
  /** A dot on Options: the run setting that keeps send unavailable is fixed there. */
  optionsAttention: boolean;
  /** Opens Options on its Run tab, where the blocking setting is explained. */
  onOpenSettings: () => void;
  model?: ReactNode;
  running: boolean;
  send: Send;
  onStop: () => void;
  note: string | null;
  noteId: string;
  status?: string;
  statusClassName?: string;
  statusLang?: string;
  timer?: string | null;
}) {
  const t = useUiText();
  const stopLabel = t("Stop", "停止");
  // Stop and send share one button, so a press meant for Stop can finish just after the run ends
  // and become a click on send (a mouse released late, a Space released late, a held Enter). A
  // click whose press began while the run was going is dropped, so it cannot start (and pay for)
  // another run; a key held down counts as one press.
  const pressedWhileRunning = useRef(false);
  const notePress = () => { pressedWhileRunning.current = running; };
  const sendAfterRun = () => {
    const meantForStop = pressedWhileRunning.current;
    pressedWhileRunning.current = false;
    if (!meantForStop) send.onClick();
  };
  const shownNote = running ? null : note;
  const lineEmpty = !shownNote && !status && !timer;
  const element = box ?? <section />;
  return (
    <div className={cn("composer pointer-events-none grid min-w-0 grid-cols-[minmax(0,1fr)]", className)}>
      {/* With nothing to say the line takes no room. Blocking settings remain readable on touch
          screens; progress keeps its single line beside the timer. */}
      <div className={cn("composer-line flex min-w-0 items-baseline gap-3 px-4 text-xs leading-5", !lineEmpty && "pb-1.5", shownNote && "rounded-xl bg-background")}>
        {/* Always present, so a screen reader hears the reason when it appears. */}
        <p id={noteId} className="run-settings-note pointer-events-auto min-w-0 text-error [overflow-wrap:anywhere] empty:hidden" role="status">
          {shownNote && optionsAttention ? (
            <Button variant="link" className="h-auto min-h-9 max-w-full min-w-0 justify-start px-0 py-1 text-left text-xs leading-5 whitespace-normal text-error narrow:min-h-11" onClick={onOpenSettings} aria-haspopup={options.narrow ? "dialog" : undefined} aria-expanded={options.open}>
              <span className="min-w-0 [overflow-wrap:anywhere]">{shownNote}</span>
              <ChevronRight className="size-3.5" aria-hidden="true" />
            </Button>
          ) : shownNote ?? ""}
        </p>
        {status !== undefined ? (
          <p
            className={cn("composer-status pointer-events-auto min-w-0 truncate text-ink-soft empty:hidden", shownNote && "hidden", statusClassName)}
            role="status"
            aria-live="polite"
            lang={statusLang}
            title={status || undefined}
          >{status}</p>
        ) : null}
        {timer ? <span className="composer-timer ml-auto flex-none text-muted-foreground tabular-nums" aria-hidden="true">{timer}</span> : null}
      </div>
      {folded}
      {cloneElement(element, {
        className: cn(composerBox, "pointer-events-auto relative", element.props.className),
        ...(boxLabel ? { "aria-label": boxLabel } : {}),
        children: (
          <>
            {children}
            <div className="composer-row flex min-h-[46px] min-w-0 items-center gap-1 px-2 pt-0.5 pb-2">
              <OptionsTrigger options={options} attention={optionsAttention} describedBy={noteId} />
              {model}
              <Button
                size="icon"
                className={cn(
                  "composer-send ml-auto size-9 flex-none rounded-full aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-primary narrow:size-11",
                  send.className,
                )}
                aria-label={running ? stopLabel : send.label}
                title={running ? stopLabel : send.title}
                onPointerDown={notePress}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  // A held key repeats; a repeat is not a new press and must not press the button
                  // again (Enter would click once per repeat), so the press keeps its first intent.
                  if (event.repeat) { event.preventDefault(); return; }
                  notePress();
                }}
                onClick={running ? () => { pressedWhileRunning.current = false; onStop(); } : sendAfterRun}
                disabled={!running && send.disabled}
                aria-disabled={!running && send.unavailable ? true : undefined}
                aria-describedby={!running && note ? noteId : undefined}
              >
                {running
                  ? <Square className="size-3.5 fill-current" aria-hidden="true" />
                  : <ArrowUp className="size-5" aria-hidden="true" />}
              </Button>
            </div>
          </>
        ),
      })}
    </div>
  );
}
