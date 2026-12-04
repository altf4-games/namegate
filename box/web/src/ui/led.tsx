// The site's one method is the machine room's: a dot-matrix LED sign for each page's answer, flat colours, no glow.
// A lit sign means the thing happened on chain; an unlit one (dim dots) means it has not. Small working text never goes
// through it. The dot renderer is the dashboard's own dots.js, so both builds draw the same signs.
import { useLayoutEffect, useRef, type CSSProperties } from "react";
import { draw, sample } from "../../../dashboard/dots.js";

export const TONE = { saffron: "#62d26f", amber: "#f0a030", vermilion: "#e5483a", sand: "#cfd3cb", rust: "#4a524d", dust: "#8d938a" } as const;
export type Tone = keyof typeof TONE;
const OFF = "#202523";
const UNLIT = "#3a413d";

/** Kept so chart marks can name a filter; flat colours only, so both are pass-throughs. */
export function SignDefs() {
  return (
    <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden focusable="false">
      <defs>
        {["spray", "spray-s"].map((id) => (
          <filter key={id} id={id}>
            <feMerge><feMergeNode in="SourceGraphic" /></feMerge>
          </filter>
        ))}
      </defs>
    </svg>
  );
}

/**
 * An LED sign. Height comes from the className (for example h-24 or h-[16vh]); it shrinks to fit the parent's width.
 * bare: the sign is there but unlit, for something that has not happened.
 */
export function Sign({ text, tone = "saffron", bare = false, className = "", label, style, rows = 11 }: { text: string; tone?: Tone; bare?: boolean; className?: string; label?: string; style?: CSSProperties; rows?: number }) {
  const wrap = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const render = () => {
      const w = wrap.current, c = cv.current;
      if (!w || !c) return;
      const h = w.clientHeight || 60;
      const avail = w.parentElement?.clientWidth || 800;
      const cols = sample(text, rows)[0].length;
      const cell = Math.max(2, Math.floor(Math.min(h / rows, avail / cols)));
      draw(c, text, { rows, cell, dot: Math.max(2, Math.round(cell * 0.86)), on: bare ? UNLIT : TONE[tone], off: OFF, label: label ?? text });
      // A narrow screen makes the sign shorter than its box: give the unused height back to the page
      // (a margin, so the box's own height, which this reads, stays the same).
      w.style.marginBottom = `${-Math.max(0, Math.floor(h - c.getBoundingClientRect().height))}px`;
    };
    render();
    const ro = new ResizeObserver(render);
    if (wrap.current?.parentElement) ro.observe(wrap.current.parentElement);
    return () => ro.disconnect();
  }, [text, tone, bare, rows, label]);
  return (
    <div ref={wrap} className={`inline-block max-w-full ${className}`} style={style}>
      <canvas ref={cv} className="block" />
    </div>
  );
}

/** A row of LED cells: the line every page follows. */
export function LedRow({ tone = "saffron", className = "", bare = false }: { tone?: Tone; className?: string; bare?: boolean }) {
  const c = bare ? UNLIT : TONE[tone];
  return <div className={className} style={{ background: `repeating-linear-gradient(90deg, ${c} 0 7px, transparent 7px 10px)` }} aria-hidden />;
}
