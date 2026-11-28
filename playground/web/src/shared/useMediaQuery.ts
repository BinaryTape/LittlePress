import { useEffect, useState } from "react";

/** Whether a media query matches now; follows changes such as a window resize. */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);
  return matches;
}

/** The workspace navigation's narrow layout: rails become drawers at this width and below. */
export const NARROW_QUERY = "(max-width: 900px)";
