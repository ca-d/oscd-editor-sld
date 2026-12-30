/** Edits turning or mirroring a container with everything in it. */
import type { EditV2 } from '@openscd/oscd-api';
import type { GridTransform } from './grid-transform.js';
import type { Point } from './geometry.js';
import type { FlaggedSection } from './rerouting.js';
/**
 * Edits giving `element` and everything in it the layout of `image`, a turned
 * or mirrored copy of it, shifted by `offset`. Connections are left as they
 * are; see {@link transformEdits}.
 */
export declare function imageEdits(element: Element, image: Element, [dx, dy]: Point, nsp: string): EditV2[];
/**
 * Edits turning or mirroring `container` in place with everything in it. The
 * connections leaving it are routed anew; those that had to run through other
 * elements are added to `fallbacks`.
 */
export declare function transformEdits(container: Element, transform: GridTransform, nsp: string, fallbacks?: FlaggedSection[]): EditV2[];
