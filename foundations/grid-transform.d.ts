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
export declare function quarterTurn(container: Element, quarters?: number): GridTransform;
/** The mirror image of `container` in its own place, reversing `direction`. */
export declare function mirror(container: Element, direction: 'x' | 'y'): GridTransform;
/** Whether `point` lies within `rect`, borders included. */
export declare function within([px, py]: Point, [x, y, w, h]: Rect): boolean;
/**
 * The direction toggling the `flip` of equipment or a transformer reverses as
 * it is drawn now: x (left to right) or y (top to bottom), or nothing for a
 * transformer that looks the same mirrored.
 */
export declare function flipDirection(element: Element): 'x' | 'y' | undefined;
/** Pairs every element in `element` with the one in the same place in `image`. */
export declare function counterparts(element: Element, image: Element): Map<Element, Element>;
/**
 * A copy of `element` as `transform` leaves it: an image with the same
 * structure, in which only the layout differs.
 */
export declare function transformedCopy(element: Element, transform: GridTransform, nsp: string): Element;
