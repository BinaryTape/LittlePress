import { Mic, MicOff } from "lucide-react";
import { useEffect, useRef } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import type { VoiceLevels, VoiceState } from "./voice/types";

const BARS = 44;
/** One bar per 70 ms: the strip shows about the last three seconds. */
const STEP_MS = 70;

export interface VoiceBarProps {
  state: VoiceState;
  /** "Listening", "Speaking", "Connecting…": the words for `state`. */
  status: string;
  muted: boolean;
  /** Loudness right now, or null when there is nothing to read. Called on every frame. */
  levels: () => VoiceLevels | null;
  onMute: (muted: boolean) => void;
  onEnd: () => void;
  labels: { region: string; mute: string; unmute: string; end: string; muted: string; hint: string };
}

/**
 * The strip shown while a voice conversation is open. The conversation goes on until it is
 * ended: the bars move with the microphone (ink) and with the model's voice (green), so it is
 * plain that the page is hearing and answering. The words next to them say the same thing, so
 * nothing depends on colour or on motion.
 */
export function VoiceBar({ state, status, muted, levels, onMute, onEnd, labels }: VoiceBarProps) {
  const strip = useRef<HTMLDivElement>(null);
  const read = useRef(levels);
  read.current = levels;

  useEffect(() => {
    const bars = strip.current ? [...strip.current.children] as HTMLElement[] : [];
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const history: { level: number; who: "you" | "voice" | "none" }[] = Array.from({ length: BARS }, () => ({ level: 0, who: "none" }));
    let frame = 0, last = 0, peakMic = 0, peakVoice = 0;
    const draw = () => {
      for (let index = 0; index < bars.length; index++) {
        const sample = history[index];
        bars[index].style.height = `${3 + Math.round(sample.level * 25)}px`;
        bars[index].dataset.who = sample.who;
      }
    };
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      const heard = read.current();
      // The loudest moment since the last bar, so a short word between two frames still shows.
      peakMic = Math.max(peakMic, heard?.mic ?? 0);
      peakVoice = Math.max(peakVoice, heard?.voice ?? 0);
      if (now - last < STEP_MS) return;
      last = now;
      const level = Math.max(peakMic, peakVoice);
      const sample = { level, who: level < 0.04 ? "none" as const : peakVoice >= peakMic ? "voice" as const : "you" as const };
      peakMic = peakVoice = 0;
      if (still) history.fill(sample);        // one level for the whole strip, no scrolling
      else { history.shift(); history.push(sample); }
      draw();
    };
    draw();
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <section className="mx-auto mb-2 flex w-full max-w-[720px] flex-none items-center gap-3 px-4" aria-label={labels.region}>
      <div className="flex min-w-0 flex-1 items-center gap-3 rounded-2xl border border-border bg-background px-3 py-2">
        <span
          className={cn("size-2.5 flex-none rounded-full", state === "connecting" ? "animate-pulse bg-muted-foreground" : state === "speaking" ? "bg-ok" : "bg-foreground")}
          aria-hidden="true"
        />
        <span className="flex-none text-sm font-medium" role="status">{muted && state === "listening" ? labels.muted : status}</span>
        <div ref={strip} className="flex h-7 min-w-0 flex-1 items-center justify-end gap-[3px] overflow-hidden" aria-hidden="true">
          {Array.from({ length: BARS }, (_, index) => (
            <i key={index} className="w-[3px] flex-none rounded-full bg-border data-[who=voice]:bg-ok data-[who=you]:bg-foreground" style={{ height: 3 }} />
          ))}
        </div>
        <Button
          variant={muted ? "default" : "ghost"}
          size="icon"
          className="size-9 flex-none rounded-full narrow:size-11"
          aria-pressed={muted}
          aria-label={muted ? labels.unmute : labels.mute}
          title={muted ? labels.unmute : labels.mute}
          onClick={() => onMute(!muted)}
        >
          {muted ? <MicOff className="size-4" aria-hidden="true" /> : <Mic className="size-4" aria-hidden="true" />}
        </Button>
        <Button variant="outline" size="sm" className="h-9 flex-none rounded-full px-3.5 narrow:h-11" onClick={onEnd}>{labels.end}</Button>
      </div>
      <p className="sr-only">{labels.hint}</p>
    </section>
  );
}
