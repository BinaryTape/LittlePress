import { useRef, useState, type ReactNode } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";

const actionWidth = 44;

/** Pointer gestures stay local to history; storage and opening remain owned by the library. */
export function HistoryRow({ id, revealed, onReveal, deleteLabel, onDelete, children }: {
  id: string; revealed: boolean; onReveal: (open: boolean) => void;
  deleteLabel: string; onDelete: () => void; children: ReactNode;
}) {
  const gesture = useRef<{ pointer: number; x: number; y: number; start: number; axis?: "x" | "y" } | null>(null);
  const suppressClick = useRef(false);
  const [drag, setDrag] = useState<number | null>(null);
  const [keyboardFocus, setKeyboardFocus] = useState(false);
  const offset = drag ?? (revealed || keyboardFocus ? -actionWidth : 0);
  return <div data-history-id={id} data-revealed={revealed} className="history-row relative isolate overflow-clip rounded-lg"
    onFocusCapture={(event) => setKeyboardFocus(event.target.matches(":focus-visible"))}
    onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setKeyboardFocus(false); }}
    onKeyDown={(event) => {
      if (event.key === "Escape") {
        event.currentTarget.querySelector<HTMLButtonElement>(".chat-history-entry")?.focus();
        setKeyboardFocus(false);
        onReveal(false);
      }
    }}>
    <div className="history-track relative w-full touch-pan-y select-none motion-safe:transition-transform motion-safe:duration-150"
      style={{ transform: `translateX(${offset}px)`, transition: drag === null ? undefined : "none" }}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        setKeyboardFocus(false);
        suppressClick.current = false;
        gesture.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, start: revealed ? -actionWidth : 0 };
      }}
      onPointerMove={(event) => {
        const current = gesture.current;
        if (!current || current.pointer !== event.pointerId) return;
        const dx = event.clientX - current.x;
        const dy = event.clientY - current.y;
        if (!current.axis && Math.max(Math.abs(dx), Math.abs(dy)) > 8) {
          current.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
          suppressClick.current = true;
          if (current.axis === "x") {
            event.currentTarget.setPointerCapture(event.pointerId);
          }
        }
        if (current.axis === "x") {
          event.preventDefault();
          setDrag(Math.max(-actionWidth, Math.min(0, current.start + dx)));
        }
      }}
      onPointerUp={(event) => {
        const current = gesture.current;
        if (!current || current.pointer !== event.pointerId) return;
        if (current.axis === "x") onReveal(current.start + event.clientX - current.x < -actionWidth / 2);
        gesture.current = null;
        setDrag(null);
      }}
      onPointerCancel={() => { gesture.current = null; setDrag(null); }}
      onLostPointerCapture={(event) => {
        // Touch starts with implicit capture on the nested button; ignore its transfer here.
        if (event.target === event.currentTarget) { gesture.current = null; setDrag(null); }
      }}
      onClickCapture={(event) => {
        // A drag can still produce a compatibility click; keyboard activation has detail 0.
        if (suppressClick.current && event.detail !== 0) { event.preventDefault(); event.stopPropagation(); }
      }}>
      <div className="rounded-lg bg-background">{children}</div>
      <Button variant="ghost" size="icon" aria-label={deleteLabel} onClick={onDelete}
        className="absolute inset-y-0 left-full my-auto size-11 text-destructive [transition-property:background-color,color,box-shadow]">
        <Trash2 size={16} aria-hidden="true" />
      </Button>
    </div>
  </div>;
}
