#!/usr/bin/env python3
"""Renders a phone photo of the box as the dashboard's LED dot board: square dots on the machine-room ground,
a few brightness steps, one LED colour. The same method the page uses for its verdict and clock, so the photos
and the live numbers read as one board.

usage: ledphoto.py <in.jpg> <out.png> --crop x0,y0,x1,y1 [--cell 7] [--width 1200] [--color amber|green|red|paper]
                   [--mask x0,y0,x1,y1 ...] [--gamma 2.2]

--mask paints a rectangle with the ground colour BEFORE rendering (used to remove the Dell service tag).
The original photos are not committed; only the rendered boards are.
"""
import argparse
from PIL import Image, ImageDraw, ImageOps

GROUND = (15, 18, 17)  # --ground #0f1211
OFF = (32, 37, 35)  # --off #202523, a dark LED
COLORS = {"amber": (240, 160, 48), "green": (98, 210, 111), "red": (229, 72, 58), "paper": (230, 232, 225)}
LEVELS = 6


def box(s):
    return tuple(int(v) for v in s.split(","))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("dst")
    ap.add_argument("--crop", type=box, required=True)
    ap.add_argument("--cell", type=int, default=7)
    ap.add_argument("--width", type=int, default=1200)
    ap.add_argument("--color", default="amber")
    ap.add_argument("--mask", type=box, action="append", default=[])
    ap.add_argument("--gamma", type=float, default=2.2)  # >1 keeps most dots dark, so only the bright parts light up
    a = ap.parse_args()

    im = Image.open(a.src).convert("RGB")
    d = ImageDraw.Draw(im)
    for m in a.mask:
        d.rectangle(m, fill=GROUND)
    im = im.crop(a.crop)
    g = ImageOps.equalize(ImageOps.autocontrast(ImageOps.grayscale(im), cutoff=1))

    cols = a.width // a.cell
    rows = round(cols * g.height / g.width)
    small = g.resize((cols, rows), Image.LANCZOS)
    led = COLORS[a.color]
    dot = a.cell - max(1, a.cell // 4)  # the gap between dots is a quarter of the cell

    out = Image.new("RGB", (cols * a.cell, rows * a.cell), GROUND)
    od = ImageDraw.Draw(out)
    px = small.load()
    for y in range(rows):
        for x in range(cols):
            v = (px[x, y] / 255) ** a.gamma
            lvl = min(LEVELS - 1, int(v * LEVELS))
            t = lvl / (LEVELS - 1)
            c = tuple(round(OFF[i] + (led[i] - OFF[i]) * t) for i in range(3))
            x0, y0 = x * a.cell, y * a.cell
            od.rectangle((x0, y0, x0 + dot - 1, y0 + dot - 1), fill=c)
    out.save(a.dst, optimize=True)
    print(f"{a.dst}: {out.width}x{out.height}, {cols}x{rows} dots")


if __name__ == "__main__":
    main()
