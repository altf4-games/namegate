// The dot display. A thermal print head and an LED sign both put a character on a grid of dots; this samples text from a
// font onto a grid and draws each cell as a flat square, lit or unlit. No gradients, no glow: a cell is on or it is off.

const FAMILY = 'ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace';

/** The lit cells of `text` on a grid `rows` cells high, as an array of strings of 0/1 (one string per row). */
export function sample(text, rows = 11, weight = 800) {
  const c = document.createElement("canvas");
  const ctx = c.getContext("2d", { willReadFrequently: true });
  const px = rows * 1.05;
  ctx.font = `${weight} ${px}px ${FAMILY}`;
  const w = Math.ceil(ctx.measureText(text).width) + 2;
  c.width = w;
  c.height = rows;
  ctx.font = `${weight} ${px}px ${FAMILY}`;
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#000";
  ctx.fillText(text, 1, Math.round(rows * 0.84));
  const data = ctx.getImageData(0, 0, w, rows).data;
  const out = [];
  for (let y = 0; y < rows; y++) {
    let row = "";
    for (let x = 0; x < w; x++) row += data[(y * w + x) * 4 + 3] > 110 ? "1" : "0";
    out.push(row);
  }
  return out;
}

/** Draws sampled text into a canvas. `cell` is the pitch in CSS pixels, `dot` the lit square's side. */
export function draw(canvas, text, o) {
  const rows = o.rows ?? 11;
  const grid = sample(text, rows, o.weight ?? 800);
  const cols = grid[0].length;
  const cell = o.fit ? Math.max(3, Math.floor(o.fit / cols)) : o.cell;
  const dot = o.fit ? Math.max(2, Math.round(cell * 0.86)) : (o.dot ?? cell - 1);
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(cols * cell * ratio);
  canvas.height = Math.round(rows * cell * ratio);
  canvas.style.width = `${cols * cell}px`;
  canvas.style.height = `${rows * cell}px`;
  const ctx = canvas.getContext("2d");
  ctx.scale(ratio, ratio);
  ctx.clearRect(0, 0, cols * cell, rows * cell);
  const inset = (cell - dot) / 2;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const on = grid[y][x] === "1";
      if (!on && !o.off) continue;
      ctx.fillStyle = on ? o.on : o.off;
      ctx.fillRect(x * cell + inset, y * cell + inset, dot, dot);
    }
  }
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", o.label ?? text);
  return { cols, rows };
}
