/**
 * SLD placement and resize validation rules.
 *
 * These encode the domain-specific logic for whether an SCL element can
 * legally occupy a given position or size on the SLD grid. They know about
 * the SLD topology (parent/child containment hierarchy, bus bar exemptions,
 * IED references occupying grid space, etc.).
 */
import type { Rect } from './geometry.js';
/** A VoltageLevel or Bay that has not been sized yet, so it can be dragged out. */
export declare function isUnsizedContainer(element: Element): boolean;
/** A new bus bar that has not been sized yet, so it can be dragged out. */
export declare function isUnsizedBusBar(element: Element): boolean;
/**
 * Whether `element` may occupy the rectangle at `x`, `y` sized `w` by `h`. It
 * may overlap `self`, the element it stands in for, and what that contains.
 */
export declare function canPlaceAt(root: Element, element: Element, x: number, y: number, w: number, h: number, self?: Element): boolean;
export declare function canResizeTo(root: Element, element: Element, w: number, h: number): boolean;
export declare function canResizeToTL(root: Element, element: Element, x: number, y: number, w: number, h: number): boolean;
/**
 * The rectangle `container` shrinks to when fitted to its content, leaving a
 * border of one cell around it. It never grows, and is `undefined` for a
 * container with nothing in it.
 */
export declare function fittedRect(container: Element): Rect | undefined;
