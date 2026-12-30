/**
 * Turning and mirroring a container with everything in it.
 *
 * A container is turned or mirrored as a whole: every position and size in it
 * is mapped, equipment and transformers are turned and mirrored along, and
 * labels keep their place next to what they label. Points of wires are mapped
 * where they lie within the container; wires leaving it are left to be routed
 * anew. The outcome is an *image* of the container: a copy of it with the same
 * structure, from which the editor builds its edits and the viewer draws its
 * preview.
 */

import {
  attributes,
  getSLDAttributes,
  setSLDAttributes,
  sldAttributes,
  textLayout,
} from './sld-attributes.js';
import { sldNs } from '../foundations.js';

import type { Point, Rect } from './geometry.js';

/**
 * A rigid map of the area `bounds` of the grid onto itself: a number of quarter
 * turns clockwise, or a mirror image that `reverses` the x or the y direction.
 */
export type GridTransform = {
  bounds: Rect;
  quarters: number;
  reverses?: 'x' | 'y';
  /** Where a point of the grid ends up. */
  point(point: Point): Point;
};

/**
 * `quarters` quarter turns clockwise of `container` that keep its top left
 * corner in place.
 */
export function quarterTurn(container: Element, quarters = 1): GridTransform {
  const {
    pos: [x, y],
    dim: [w, h],
  } = attributes(container);
  const turn = ([px, py]: Point, height: number): Point => [
    x + height - (py - y),
    y + (px - x),
  ];
  return {
    bounds: [x, y, w, h],
    quarters: quarters % 4,
    point: (point) => {
      let turned = point;
      for (let i = 0; i < quarters % 4; i += 1) {
        turned = turn(turned, i % 2 ? w : h);
      }
      return turned;
    },
  };
}

/** The mirror image of `container` in its own place, reversing `direction`. */
export function mirror(container: Element, direction: 'x' | 'y'): GridTransform {
  const {
    pos: [x, y],
    dim: [w, h],
  } = attributes(container);
  return {
    bounds: [x, y, w, h],
    quarters: 0,
    reverses: direction,
    point: ([px, py]) =>
      direction === 'x' ? [2 * x + w - px, py] : [px, 2 * y + h - py],
  };
}

const EPSILON = 1e-6;

/** Whether `point` lies within `rect`, borders included. */
export function within([px, py]: Point, [x, y, w, h]: Rect): boolean {
  return (
    px >= x - EPSILON &&
    px <= x + w + EPSILON &&
    py >= y - EPSILON &&
    py <= y + h + EPSILON
  );
}

/** Where a point of the grid ends up, without floating point residue. */
function mapPoint(transform: GridTransform, point: Point): Point {
  return transform
    .point(point)
    .map(coordinate => Math.round(coordinate * 1e6) / 1e6) as Point;
}

/** The rectangle `rect` is mapped onto by `transform`. */
function transformRect(transform: GridTransform, [x, y, w, h]: Rect): Rect {
  const [ax, ay] = mapPoint(transform, [x, y]);
  const [bx, by] = mapPoint(transform, [x + w, y + h]);
  return [Math.min(ax, bx), Math.min(ay, by), Math.abs(bx - ax), Math.abs(by - ay)];
}

/**
 * The direction an unturned transformer's `flip` reverses: two winding auto
 * and earthing transformers are mirrored left to right, a single winding auto
 * transformer top to bottom, and the others look the same mirrored.
 */
function transformerFlip(transformer: Element): 'x' | 'y' | undefined {
  const { kind } = attributes(transformer);
  const windings = Array.from(transformer.children).filter(
    child => child.tagName === 'TransformerWinding',
  ).length;
  if (kind === 'auto' && windings === 1) {
    return 'y';
  }
  if ((kind === 'auto' || kind === 'earthing') && windings === 2) {
    return 'x';
  }
  return undefined;
}

/**
 * The direction toggling the `flip` of equipment or a transformer reverses as
 * it is drawn now: x (left to right) or y (top to bottom), or nothing for a
 * transformer that looks the same mirrored.
 */
export function flipDirection(element: Element): 'x' | 'y' | undefined {
  const flips =
    element.tagName === 'ConductingEquipment' ? 'x' : transformerFlip(element);
  if (!flips || attributes(element).rot % 2 === 0) {
    return flips;
  }
  return flips === 'x' ? 'y' : 'x';
}

/**
 * The `rot` and `flip` that draw `element` (equipment or a transformer) the way
 * `transform` leaves it. Its drawing is its unturned symbol, optionally
 * flipped, turned `rot` quarters clockwise. Mirroring x of a drawing turned
 * `rot` is mirroring x of the unturned one, turned `-rot`; mirroring y is the
 * same turned half way round.
 */
function orientation(
  element: Element,
  { quarters, reverses }: GridTransform,
): { rot: number; flip: boolean } {
  const { rot, flip } = attributes(element);
  if (!reverses) {
    return { rot: (rot + quarters) % 4, flip };
  }
  const flips =
    element.tagName === 'ConductingEquipment' ? 'x' : transformerFlip(element);
  const halfTurns = (reverses === 'y' ? 2 : 0) + (flips === 'y' ? 2 : 0);
  return { rot: (8 - rot + halfTurns) % 4, flip: flips ? !flip : flip };
}

/** Pairs every element in `element` with the one in the same place in `image`. */
export function counterparts(
  element: Element,
  image: Element,
): Map<Element, Element> {
  const copies = [image, ...Array.from(image.querySelectorAll('*'))];
  return new Map(
    [element, ...Array.from(element.querySelectorAll('*'))].map(
      (original, i) => [original, copies[i]],
    ),
  );
}

/** Gives `copy` the geometry `transform` gives its `original`. */
function transformElement(
  original: Element,
  copy: Element,
  transform: GridTransform,
  nsp: string,
) {
  if (original.localName === 'Vertex' && original.namespaceURI === sldNs) {
    const { pos } = attributes(original);
    if (within(pos, transform.bounds)) {
      const [x, y] = mapPoint(transform, pos);
      setSLDAttributes(copy, nsp, { x: `${x}`, y: `${y}` });
    }
    return;
  }
  if (
    getSLDAttributes(original, 'x') === null ||
    getSLDAttributes(original, 'y') === null
  ) {
    return;
  }

  const {
    pos: [x0, y0],
    dim,
    label: [lx, ly],
    rot,
  } = attributes(original);
  const sized = ['VoltageLevel', 'Bay'].includes(original.tagName);
  const [x, y, w, h] = transformRect(transform, [
    x0,
    y0,
    ...(sized ? dim : [1, 1]),
  ] as Rect);
  const values: Record<string, string> = { x: `${x}`, y: `${y}` };
  if (sized && getSLDAttributes(original, 'w') !== null) {
    values.w = `${w}`;
  }
  if (sized && getSLDAttributes(original, 'h') !== null) {
    values.h = `${h}`;
  }

  // Labels are not turned or mirrored; they keep their place next to what they
  // label, but equipment labelled where it is by default is so after turning, too.
  const shift = [x - x0, y - y0];
  const label = [lx - x0, ly - y0];
  const turned = ['ConductingEquipment', 'PowerTransformer'].includes(
    original.tagName,
  )
    ? orientation(original, transform)
    : undefined;
  const defaultLabel = (r: number) => (r % 2 ? [0, 0] : [1, 1]);
  if (
    original.tagName === 'ConductingEquipment' &&
    turned!.rot % 2 !== rot % 2 &&
    label.every((offset, axis) => offset === defaultLabel(rot)[axis])
  ) {
    label.splice(0, 2, ...defaultLabel(turned!.rot));
  }
  if (getSLDAttributes(original, 'lx') !== null) {
    values.lx = `${x + label[0]}`;
  }
  if (getSLDAttributes(original, 'ly') !== null) {
    values.ly = `${y + label[1]}`;
  }
  const text = textLayout(original);
  const textCopy = textLayout(copy);
  if (text && textCopy) {
    ['lx', 'ly'].forEach((key, axis) => {
      const value = text.getAttributeNS(sldNs, key);
      if (value !== null) {
        textCopy.setAttributeNS(
          sldNs,
          `${nsp}:${key}`,
          `${parseFloat(value) + shift[axis]}`,
        );
      }
    });
  }

  if (turned) {
    if (turned.rot !== rot || getSLDAttributes(original, 'rot') !== null) {
      values.rot = `${turned.rot}`;
    }
    if (turned.flip) {
      values.flip = 'true';
    } else {
      sldAttributes(copy)?.removeAttributeNS(sldNs, 'flip');
    }
  }
  setSLDAttributes(copy, nsp, values);
}

/**
 * A copy of `element` as `transform` leaves it: an image with the same
 * structure, in which only the layout differs.
 */
export function transformedCopy(
  element: Element,
  transform: GridTransform,
  nsp: string,
): Element {
  const image = element.cloneNode(true) as Element;
  counterparts(element, image).forEach((copy, original) =>
    transformElement(original, copy, transform, nsp),
  );
  return image;
}
