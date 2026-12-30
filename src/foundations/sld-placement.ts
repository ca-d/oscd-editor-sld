/**
 * SLD placement and resize validation rules.
 *
 * These encode the domain-specific logic for whether an SCL element can
 * legally occupy a given position or size on the SLD grid. They know about
 * the SLD topology (parent/child containment hierarchy, bus bar exemptions,
 * IED references occupying grid space, etc.).
 */

import { contains } from './geometry.js';
import type { Point, Rect } from './geometry.js';
import { containsRect, overlapsRect } from './element-geometry.js';
import { isBusBar } from './connectivity.js';
import { attributes, getSLDAttributes } from './sld-attributes.js';
import { iedReferences, isIedReferenceElement } from './ied.js';
import { transformerWindingMeasures } from './transformer.js';
import { sldNs } from '../foundations.js';

const parentTags: Partial<Record<string, string[]>> = {
  ConductingEquipment: ['Bay'],
  Bay: ['VoltageLevel'],
  VoltageLevel: ['Substation'],
  PowerTransformer: ['Bay', 'VoltageLevel', 'Substation'],
  Reference: ['Bay', 'VoltageLevel', 'Substation'],
};

/** A VoltageLevel or Bay that has not been sized yet, so it can be dragged out. */
export function isUnsizedContainer(element: Element): boolean {
  return (
    ['Bay', 'VoltageLevel'].includes(element.tagName) &&
    !isBusBar(element) &&
    (!getSLDAttributes(element, 'w') || !getSLDAttributes(element, 'h'))
  );
}

/** A new bus bar that has not been sized yet, so it can be dragged out. */
export function isUnsizedBusBar(element: Element): boolean {
  return isBusBar(element) && !getSLDAttributes(element, 'h');
}

/**
 * Whether `element` may occupy the rectangle at `x`, `y` sized `w` by `h`. It
 * may overlap `self`, the element it stands in for, and what that contains.
 */
export function canPlaceAt(
  root: Element,
  element: Element,
  x: number,
  y: number,
  w: number,
  h: number,
  self: Element = element,
): boolean {
  if (element.tagName === 'Substation') {
    return true;
  }

  const overlappingSibling = Array.from(
    root.querySelectorAll(`${element.localName}, PowerTransformer`),
  )
    .concat(iedReferences(root))
    .find(
      sibling =>
        sibling.closest(self.localName) !== self &&
        overlapsRect(sibling, x, y, w, h) &&
        !isBusBar(sibling),
    );
  if (overlappingSibling && !isBusBar(element)) {
    return false;
  }

  const containingParent =
    element.tagName === 'VoltageLevel' ||
    element.tagName === 'PowerTransformer' ||
    isIedReferenceElement(element)
      ? containsRect(root, x, y, w, h)
      : Array.from(
        root.querySelectorAll(parentTags[element.localName]!.join(',')),
      ).find(parent => !isBusBar(parent) && containsRect(parent, x, y, w, h));
  if (containingParent) {
    return true;
  }
  return false;
}

export function canResizeTo(
  root: Element,
  element: Element,
  w: number,
  h: number,
): boolean {
  const {
    pos: [x, y],
    dim: [oldW, oldH],
  } = attributes(element);

  if (
    !canPlaceAt(root, element, x, y, w, h) &&
    canPlaceAt(root, element, x, y, oldW, oldH)
  ) {
    return false;
  }

  const lostChild = Array.from(element.children)
    .concat(iedReferences(element))
    .find((child) => {
      if (!parentTags[child.localName]?.includes(element.localName)) {
        return false;
      }
      const {
        pos: [cx, cy],
        dim: [cw, ch],
      } = attributes(child);

      return !contains([x, y, w, h], [cx, cy, cw, ch]);
    });
  if (lostChild) {
    return false;
  }

  return true;
}

export function canResizeToTL(
  root: Element,
  element: Element,
  x: number,
  y: number,
  w: number,
  h: number,
): boolean {
  if (!canPlaceAt(root, element, x, y, w, h)) {
    return false;
  }

  const lostChild = Array.from(element.children)
    .concat(iedReferences(element))
    .find((child) => {
      if (!parentTags[child.localName]?.includes(element.localName)) {
        return false;
      }
      const {
        pos: [cx, cy],
        dim: [cw, ch],
      } = attributes(child);

      return !contains([x, y, w, h], [cx, cy, cw, ch]);
    });
  if (lostChild) {
    return false;
  }

  return true;
}

/**
 * The points within `container` that its content takes up: the corners of
 * its bays and bus bars, of the cells of its equipment, transformer windings
 * and IEDs, and the points of its wires that lie within it.
 */
function contentPoints(container: Element): Point[] {
  const {
    pos: [x, y],
    dim: [w, h],
  } = attributes(container);
  const corners = ([cx, cy]: Point, [cw, ch]: Point = [1, 1]): Point[] => [
    [cx, cy],
    [cx + cw, cy + ch],
  ];
  const windingCells = (transformer: Element) => {
    const attrs = attributes(transformer);
    return Array.from(transformer.children)
      .filter(child => child.tagName === 'TransformerWinding')
      .map(winding =>
        transformerWindingMeasures(winding, attrs.pos, attrs, '').center.map(
          Math.floor,
        ) as Point,
      );
  };

  return [
    ...Array.from(container.querySelectorAll('Bay')).flatMap((bay) => {
      const { pos, dim } = attributes(bay);
      return corners(pos, dim);
    }),
    ...[
      ...Array.from(container.querySelectorAll('ConductingEquipment')),
      ...iedReferences(container),
    ].flatMap(element => corners(attributes(element).pos)),
    ...Array.from(container.querySelectorAll('PowerTransformer')).flatMap(
      transformer => windingCells(transformer).flatMap(cell => corners(cell)),
    ),
    ...Array.from(container.getElementsByTagNameNS(sldNs, 'Vertex'))
      .map(vertex => attributes(vertex).pos)
      .filter(([px, py]) => px >= x && px <= x + w && py >= y && py <= y + h),
  ];
}

/**
 * The rectangle `container` shrinks to when fitted to its content, leaving a
 * border of one cell around it. It never grows, and is `undefined` for a
 * container with nothing in it.
 */
export function fittedRect(container: Element): Rect | undefined {
  const points = contentPoints(container);
  if (!points.length) {
    return undefined;
  }
  const {
    pos: [x, y],
    dim: [w, h],
  } = attributes(container);
  const xs = points.map(([px]) => px);
  const ys = points.map(([, py]) => py);
  const left = Math.max(x, Math.floor(Math.min(...xs)) - 1);
  const top = Math.max(y, Math.floor(Math.min(...ys)) - 1);
  const right = Math.min(x + w, Math.ceil(Math.max(...xs)) + 1);
  const bottom = Math.min(y + h, Math.ceil(Math.max(...ys)) + 1);
  return [left, top, right - left, bottom - top];
}