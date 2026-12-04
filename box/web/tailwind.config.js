/** @type {import('tailwindcss').Config} */
// The machine room: a dark flat ground, flat colours only, and the only bright things are LEDs.
//   saffron (the green LED) = done, paid, accepted, proven     amber = a live value, a price
//   vermilion (the red LED) = refused, missed, offline          rust  = an unlit LED, not yet
const MONO = ['ui-monospace', '"SF Mono"', "Menlo", "Consolas", '"Liberation Mono"', "monospace"];
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        night: "#0f1211",
        soot: "#171b19",
        umber: "#2a302d",
        sand: "#cfd3cb",
        dust: "#8d938a",
        rust: "#4a524d",
        saffron: "#62d26f",
        amber: "#f0a030",
        vermilion: "#e5483a",
        paper: "#e6e8e1",
        ink: "#191b18",
      },
      fontFamily: { stencil: MONO, text: MONO, mono: MONO },
    },
  },
  plugins: [],
};
