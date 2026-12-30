import type { Point } from './geometry.js';
/**
 * The innermost element of `substation` drawn at `point` (in grid units, as
 * returned by the viewer's `svgCoordinates`) that can be picked as a whole:
 * Conducting Equipment, then a transformer, a bus bar, a Bay and finally a
 * Voltage Level. IED references and `Text` are not pickable.
 */
export declare function elementAt(substation: Element, point: Point): Element | undefined;
