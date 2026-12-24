// Where the small labels of empty layers go: near their layer, but never over words that are part of the graphic.

export type Box = { x: number; y: number; width: number; height: number };

/** In CSS pixels, as `.gt-label` in index.css draws them. */
const LETTER = 6.4, SIDES = 14, HEIGHT = 18, GAP = 3;
const STEPS = [0, -1, 1, -2, 2, -3, 3, -4, 4, -5, 5, -6, 6, -7, 7, -8, 8];

const overlap = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** The part of some words that solid strips above them leave in sight, or null when nothing is left. Only strips over their whole width, at their top or bottom, count. */
export function inSight(words: Box, strips: readonly Box[]): Box | null {
  let top = words.y, bottom = words.y + words.height;
  for (const strip of strips) {
    if (strip.x > words.x || strip.x + strip.width < words.x + words.width) continue;
    if (strip.y <= top) top = Math.max(top, strip.y + strip.height);
    if (strip.y + strip.height >= bottom) bottom = Math.min(bottom, strip.y);
  }
  return bottom > top ? { ...words, y: top, height: bottom - top } : null;
}

/** The layer whose label is at this place. A label can sit outside its layer's box. */
export function labelAt(marks: ReadonlyArray<{ id: number }>, places: ReadonlyArray<Box | null>, x: number, y: number): number | null {
  const at = places.findIndex(place => place !== null && x >= place.x && x <= place.x + place.width && y >= place.y && y <= place.y + place.height);
  return at < 0 ? null : marks[at].id;
}

/** All in canvas units. `cssWidth` is how wide the drawing is on the screen. A label without any free place is null: the layer list still names what is missing. */
export function placeLabels(empty: ReadonlyArray<{ box: Box; words: string }>, taken: readonly Box[], width: number, height: number, cssWidth: number): Array<Box | null> {
  const unit = width / Math.max(cssWidth, 1), used = [...taken];
  const place = ({ box, words }: { box: Box; words: string }): Box | null => {
    const size = { width: (words.length * LETTER + SIDES) * unit, height: HEIGHT * unit };
    if (size.width > width) return null;
    const middle = { x: box.x + (box.width - size.width) / 2, y: box.y + (box.height - size.height) / 2 };
    const reach = { x: Math.max(box.width - size.width, 0) / 2, y: Math.max((box.height - size.height) / 2, 0) };
    // From the middle of the layer outward, and for a small layer also right above and below it.
    const downs = STEPS.map(step => (step / 8) * (reach.y + (HEIGHT + GAP) * 2 * unit)), sides = [0, -reach.x, reach.x];
    const free = downs.flatMap(down => sides.map(across => ({ ...size, x: Math.min(Math.max(middle.x + across, 0), width - size.width), y: middle.y + down })))
      .find(spot => spot.y >= 0 && spot.y + spot.height <= height && !used.some(other => overlap(spot, other)));
    if (!free) return null;
    used.push(free);
    return free;
  };
  // Small layers first: a large one has more places to choose from.
  const area = ({ box }: { box: Box }) => box.width * box.height;
  const placed = new Map([...empty].sort((a, b) => area(a) - area(b)).map(mark => [mark, place(mark)]));
  return empty.map(mark => placed.get(mark) ?? null);
}
