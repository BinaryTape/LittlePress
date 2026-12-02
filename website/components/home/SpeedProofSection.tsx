"use client";

import { useEffect, useRef, useState } from "react";
import type { HomeCopy } from "./copy";

interface SpeedProofSectionProps {
  copy: HomeCopy["speed"];
}

const VIDEO_SRC = "/media/littlepress-demo-35s.mp4?v=2";
const POSTER_SRC = "/media/littlepress-demo-35s-poster.jpg";

type WebKitVideoElement = HTMLVideoElement & {
  webkitDisplayingFullscreen?: boolean;
};

export function SpeedProofSection({ copy }: SpeedProofSectionProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const pendingSeekRef = useRef<(() => void) | null>(null);
  const [activeId, setActiveId] = useState(copy.chapters[0]!.id);
  const [muted, setMuted] = useState(true);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = muted;
  }, [muted]);

  useEffect(() => {
    const video = videoRef.current as WebKitVideoElement | null;
    if (!video) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    let wasInView = false;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const inView = entry.isIntersecting && entry.intersectionRatio >= 0.25;
          if (inView && !wasInView) {
            wasInView = true;
            void video.play().catch(() => {});
          } else if (!entry.isIntersecting) {
            wasInView = false;
            const isFullscreen =
              document.fullscreenElement === video ||
              Boolean(video.webkitDisplayingFullscreen);
            if (!isFullscreen) {
              video.pause();
            }
          }
        }
      },
      { threshold: [0, 0.25] },
    );
    observer.observe(video);
    return () => {
      observer.disconnect();
      if (pendingSeekRef.current) {
        video.removeEventListener("loadedmetadata", pendingSeekRef.current);
        pendingSeekRef.current = null;
      }
    };
  }, []);

  const handleTimeUpdate = () => {
    const video = videoRef.current;
    if (!video) return;
    const t = video.currentTime;
    let current = copy.chapters[0]!.id;
    for (const ch of copy.chapters) {
      if (t >= ch.timeSec - 0.5) current = ch.id;
    }
    setActiveId(current);
  };

  const handleVolumeChange = () => {
    const video = videoRef.current;
    if (!video) return;
    setMuted(video.muted || video.volume === 0);
  };

  const jumpTo = (timeSec: number, id: string) => {
    const video = videoRef.current;
    setActiveId(id);
    if (!video) return;
    if (pendingSeekRef.current) {
      video.removeEventListener("loadedmetadata", pendingSeekRef.current);
      pendingSeekRef.current = null;
    }
    if (video.readyState >= 1) {
      video.currentTime = timeSec;
    } else {
      const onMeta = () => {
        video.removeEventListener("loadedmetadata", onMeta);
        pendingSeekRef.current = null;
        video.currentTime = timeSec;
      };
      pendingSeekRef.current = onMeta;
      video.addEventListener("loadedmetadata", onMeta);
      if (video.networkState === HTMLMediaElement.NETWORK_EMPTY) {
        video.load();
      }
    }
    void video.play().catch(() => {});
  };

  const toggleMute = () => {
    const video = videoRef.current;
    const next = !muted;
    setMuted(next);
    if (video) {
      video.muted = next;
      if (!next) void video.play().catch(() => {});
    }
  };

  return (
    <section
      id="speed"
      className="relative py-24 sm:py-28"
    >
      <div className="mx-auto max-w-7xl px-6">
        <div className="max-w-3xl">
          <h2 className="text-3xl font-bold tracking-tight text-slate-950 sm:text-4xl lg:text-[42px] lg:leading-[1.15]">
            {copy.heading}
          </h2>
          <p className="mt-4 text-lg leading-relaxed text-slate-600">
            {copy.lead}
          </p>
        </div>

        <div className="mt-12 grid items-start gap-8 lg:grid-cols-12">
          {/* Cinema frame */}
          <div className="lg:col-span-7">
            <div className="relative overflow-hidden rounded-3xl border border-slate-200/90 bg-slate-950 shadow-[0_28px_72px_-24px_rgba(15,23,42,0.28)]">
              <video
                ref={videoRef}
                className="block aspect-video w-full object-cover"
                poster={POSTER_SRC}
                muted={muted}
                loop
                playsInline
                controls
                preload="metadata"
                onTimeUpdate={handleTimeUpdate}
                onVolumeChange={handleVolumeChange}
              >
                <source src={VIDEO_SRC} type="video/mp4" />
                <track
                  src="/media/littlepress-demo-35s.vtt"
                  kind="captions"
                  srcLang="en"
                  label="English"
                />
              </video>
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 bg-slate-950/95 px-5 py-3.5 text-sm text-slate-300">
                <span>{copy.attribution}</span>
                <button
                  type="button"
                  onClick={toggleMute}
                  className="lp-spring-btn inline-flex min-h-[44px] items-center rounded-full border border-slate-600 bg-slate-900 px-4 text-sm font-medium text-white hover:border-slate-400 hover:bg-slate-800"
                >
                  {muted ? copy.playWithSound : copy.muteSound}
                </button>
              </div>
            </div>
          </div>

          {/* Interactive synced chapter cards */}
          <div className="grid gap-4 lg:col-span-5">
            {copy.chapters.map((chapter) => {
              const active = chapter.id === activeId;
              return (
                <button
                  key={chapter.id}
                  type="button"
                  onClick={() => jumpTo(chapter.timeSec, chapter.id)}
                  className={`lp-spring-btn group w-full rounded-2xl border p-5 text-left transition-all ${
                    active
                      ? "border-blue-600 bg-white shadow-[0_18px_40px_-16px_rgba(37,99,235,0.24)] ring-1 ring-blue-600/20"
                      : "border-slate-200/90 bg-white/80 hover:border-slate-300 hover:bg-white"
                  }`}
                >
                  <div className="flex items-baseline justify-between gap-4">
                    <h3 className="text-lg font-semibold text-slate-950">
                      {chapter.title}
                    </h3>
                    <span
                      className={`font-mono text-2xl font-bold tabular-nums ${
                        active ? "lp-prism-text" : "text-slate-900"
                      }`}
                    >
                      {chapter.metric}
                    </span>
                  </div>
                  <p className="mt-2 text-base leading-relaxed text-slate-600">
                    {chapter.prompt}
                  </p>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
