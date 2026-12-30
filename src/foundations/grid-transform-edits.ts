/** Edits turning or mirroring a container with everything in it. */

import { counterparts, transformedCopy } from './grid-transform.js';
import { rerouteEdits } from './rerouting.js';
import { getSLDAttributes, sldAttributes } from './sld-attributes.js';
import { updateSLDAttributes } from './sld-attribute-edits.js';

import type { EditV2 } from '@openscd/oscd-api';
import type { GridTransform } from './grid-transform.js';
import type { Point } from './geometry.js';
import type { FlaggedSection } from './rerouting.js';

const layoutKeys = ['x', 'y', 'w', 'h', 'lx', 'ly', 'rot', 'flip'];

/**
 * Edits giving `element` and everything in it the layout of `image`, a turned
 * or mirrored copy of it, shifted by `offset`. Connections are left as they
 * are; see {@link transformEdits}.
 */
export function imageEdits(
  element: Element,
  image: Element,
  [dx, dy]: Point,
  nsp: string,
): EditV2[] {
  const shifts: Record<string, number> = { x: dx, lx: dx, y: dy, ly: dy };
  const updated = new Set<Element>();

  return Array.from(counterparts(element, image)).flatMap(
    ([original, copy]) => {
      // The texts of an element share their layout, which is updated once.
      const source =
        original.localName === 'Vertex' ? original : sldAttributes(original);
      if (!source || updated.has(source)) {
        return [];
      }
      updated.add(source);

      const values = Object.fromEntries(
        layoutKeys.flatMap((key) => {
          const before = getSLDAttributes(original, key);
          const value = getSLDAttributes(copy, key);
          const after =
            value === null || !(key in shifts)
              ? value
              : `${parseFloat(value) + shifts[key]}`;
          return before === after ? [] : [[key, after]];
        }),
      );
      return Object.keys(values).length
        ? [updateSLDAttributes(original, nsp, values)]
        : [];
    },
  );
}

/**
 * Edits turning or mirroring `container` in place with everything in it. The
 * connections leaving it are routed anew; those that had to run through other
 * elements are added to `fallbacks`.
 */
export function transformEdits(
  container: Element,
  transform: GridTransform,
  nsp: string,
  fallbacks: FlaggedSection[] = [],
): EditV2[] {
  const image = transformedCopy(container, transform, nsp);
  return [
    ...imageEdits(container, image, [0, 0], nsp),
    ...rerouteEdits(
      container.ownerDocument,
      { kind: 'move', element: container, dx: 0, dy: 0, image },
      nsp,
      fallbacks,
    ),
  ];
}
