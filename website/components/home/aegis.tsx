"use client";

import { useRef } from "react";
import type { HomeCopy } from "./copy";
import styles from "./home.module.css";
import { SectionHeader } from "./margins";
import { useInView } from "./motion";

/*
 * Aegis: mini apps that run inside the conversation, in a web sandbox. Two real
 * screenshots from the Playground lie on the page like prints, one a little over the other (the
 * Kyoto city walk from the Aegis examples and the Pelican Rider game), with three short points
 * beside them: sealed off, on your terms, made for real use. The copy stays modest on purpose.
 * The prints sit far down the page, so they load only as the reader nears them: without
 * `loading="lazy"`, React lists every image of the page as a preload in its head.
 */
export function AegisScene({ copy }: { copy: HomeCopy["aegis"] }) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = useInView(ref, "0px 0px -12% 0px", true);
  const reveal = `${styles.reveal} ${shown ? styles.revealIn : ""}`;
  return (
    <section className="relative px-6 py-[clamp(96px,16vh,160px)] max-md:px-3">
      <SectionHeader heading={copy.heading} lead={copy.lead} />
      <div ref={ref} className="mx-auto mt-[clamp(40px,7vh,72px)] grid max-w-[1240px] grid-cols-12 items-center gap-x-6 gap-y-12 max-md:grid-cols-1">
        <div className={`${reveal} relative col-span-7 pb-[18%] pr-[14%] max-md:col-span-1`}>
          <figure className={`${styles.paper} overflow-hidden -rotate-[1deg]`}>
            <img src="/home/aegis-city-walk.webp" alt={copy.cityWalk} width={760} height={470} loading="lazy" decoding="async" className="relative block h-auto w-full" />
          </figure>
          {/* The paper style sets its own position, so the overlap is placed by a wrapper. */}
          <div className="absolute right-0 bottom-0 w-[62%]">
            <figure className={`${styles.paper} overflow-hidden rotate-[1.6deg]`}>
              <img src="/home/aegis-pelican.webp" alt={copy.pelican} width={879} height={493} loading="lazy" decoding="async" className="relative block h-auto w-full" />
            </figure>
          </div>
        </div>
        <ul className="col-span-4 col-start-9 grid gap-7 max-md:col-span-1 max-md:col-start-auto">
          {copy.points.map((point, index) => (
            <li key={point.title} className={`${reveal} border-t border-[var(--rule)] pt-5`} style={{ transitionDelay: `${180 + index * 80}ms` }}>
              <h3 className={`${styles.heading} text-[19px] font-medium tracking-[-0.01em]`}>{point.title}</h3>
              <p className="mt-2 text-[15px] leading-[1.75] text-[var(--ink-mid)]">{point.text}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
