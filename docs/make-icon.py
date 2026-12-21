"""Render the plugin icon at storefront sizes (180x180) from the vector source.

The curated list only accepts raster icons, so this draws the same document mark
with Pillow instead of depending on an SVG rasterizer. Drawn on a 4x canvas and
downsampled for clean antialiased edges.
"""
from PIL import Image, ImageDraw

OUT = 180
SS = 4                      # supersample factor
SIZE = OUT * SS
SCALE = SIZE / 36.0
BG = (255, 255, 255, 255)
BLUE = (75, 123, 236, 255)
GREY = (127, 140, 155, 255)

img = Image.new("RGBA", (SIZE, SIZE), BG)
d = ImageDraw.Draw(img)

stroke = round(1.8 * SCALE)

# Page outline as one closed path: the body, then the folded corner on top.
page = [
    (9.0, 6.5),
    (20.2, 6.5),
    (27.0, 13.3),
    (27.0, 29.5),
    (9.0, 29.5),
    (9.0, 6.5),
]
pts = [(x * SCALE, y * SCALE) for x, y in page]
d.line(pts, fill=BLUE, width=stroke, joint="curve")
# Round the four body corners so joins do not leave notches at this weight.
r = stroke / 2
for x, y in ((9.0, 6.5), (27.0, 29.5), (9.0, 29.5)):
    d.ellipse([x * SCALE - r, y * SCALE - r, x * SCALE + r, y * SCALE + r], fill=BLUE)

# Folded corner
fold = [(20.2, 6.5), (20.2, 13.3), (27.0, 13.3)]
fpts = [(x * SCALE, y * SCALE) for x, y in fold]
d.line(fpts, fill=BLUE, width=stroke, joint="curve")
for x, y in fold:
    d.ellipse([x * SCALE - r, y * SCALE - r, x * SCALE + r, y * SCALE + r], fill=BLUE)

# Text lines
tw = round(1.6 * SCALE)
tr = tw / 2
for y, x2 in ((17.5, 22.0), (21.0, 22.0), (24.5, 18.5)):
    y0, x0, x1 = y * SCALE, 13 * SCALE, x2 * SCALE
    d.rectangle([x0, y0 - tr, x1, y0 + tr], fill=GREY)
    d.ellipse([x0 - tr, y0 - tr, x0 + tr, y0 + tr], fill=GREY)
    d.ellipse([x1 - tr, y0 - tr, x1 + tr, y0 + tr], fill=GREY)

img = img.resize((OUT, OUT), Image.LANCZOS)
img.save("docs/icon-180.png")
print("wrote docs/icon-180.png", img.size)
