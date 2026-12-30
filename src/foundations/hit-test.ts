import { isBusBar } from './connectivity.js';
import { obstacleRects } from './obstacles.js';
import { attributes } from './sld-attributes.js';

import type { Point, Rect } from './geometry.js';

function covers([x, y, w, h]: Rect, [px, py]: Point): boolean {
  return px >= x && px < x + w && py >= y && py < y + h;
}

function area(element: Element): Rect[] {
  const {
    pos: [x, y],
    dim: [w, h],
  } = attributes(element);
  return [[x, y, w, h]];
}

function cell(element: Element): Rect[] {
  const {
    pos: [x, y],
  } = attributes(element);
  return [[x, y, 1, 1]];
}

const all = (selector: string) => (substation: Element) =>
  Array.from(substation.querySelectorAll(selector));

const bays = (busBars: boolean) => (substation: Element) =>
  all('Bay')(substation).filter(bay => isBusBar(bay) === busBars);

/** The pickable kinds of element, innermost first, with the areas they cover. */
const pickables: [
  (substation: Element) => Element[],
  (element: Element) => Rect[],
][] = [
  [all('ConductingEquipment'), cell],
  [all('PowerTransformer'), element => obstacleRects(element)],
  [bays(true), area],
  [bays(false), area],
  [all('VoltageLevel'), area],
];

/**
 * The innermost element of `substation` drawn at `point` (in grid units, as
 * returned by the viewer's `svgCoordinates`) that can be picked as a whole:
 * Conducting Equipment, then a transformer, a bus bar, a Bay and finally a
 * Voltage Level. IED references and `Text` are not pickable.
 */
export function elementAt(
  substation: Element,
  point: Point,
): Element | undefined {
  for (const [candidates, rects] of pickables) {
    const hit = candidates(substation).find(element =>
      rects(element).some(rect => covers(rect, point)),
    );
    if (hit) {
      return hit;
    }
  }
  return undefined;
}
