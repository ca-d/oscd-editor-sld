import type { EditV2 } from '@openscd/oscd-api';
import type { Point, Rect } from './geometry.js';
/** The cells of a new bus bar dragged out from the cell `anchor` to the cell `cursor`. */
export declare function draggedBusBarRect([anchorX, anchorY]: Point, [cursorX, cursorY]: Point): Rect;
/** Edits that run a freshly made bus bar along the line through the cells `rect`. */
export declare function busBarLineEdits(bay: Element, rect: Rect, nsp: string): EditV2[];
