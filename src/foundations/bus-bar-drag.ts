import type { EditV2 } from '@openscd/oscd-api';

import { sldNs } from '../foundations.js';
import { busSections } from './connectivity.js';
import { updateSLDAttributes } from './sld-attribute-edits.js';

import type { Point, Rect } from './geometry.js';

/** The ends of the line through the middle of the cells of a bus bar. */
export const busBarLine = ([x, y, w, h]: Rect): [Point, Point] => [
  [x + 0.5, y + 0.5],
  [x + w - 0.5, y + h - 0.5],
];

/** The cells of a new bus bar dragged out from the cell `anchor` to the cell `cursor`. */
export function draggedBusBarRect(
  [anchorX, anchorY]: Point,
  [cursorX, cursorY]: Point,
): Rect {
  const [dx, dy] = [Math.abs(cursorX - anchorX), Math.abs(cursorY - anchorY)];
  if (dx >= dy) {
    return [Math.min(anchorX, cursorX), anchorY, Math.max(dx + 1, 2), 1];
  }
  return [anchorX, Math.min(anchorY, cursorY), 1, dy + 1];
}

/** Edits that run a freshly made bus bar along the line through the cells `rect`. */
export function busBarLineEdits(
  bay: Element,
  rect: Rect,
  nsp: string,
): EditV2[] {
  const [section] = busSections(bay);
  const vertices = Array.from(section.getElementsByTagNameNS(sldNs, 'Vertex'));
  return busBarLine(rect).map(([x, y], i) =>
    updateSLDAttributes(vertices[i === 0 ? 0 : vertices.length - 1], nsp, {
      x: x.toString(),
      y: y.toString(),
    }),
  );
}
