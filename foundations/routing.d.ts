/**
 * Automatic ortholinear routing for connections that are being drawn.
 *
 * The routing space is a half-grid of nodes (every 0.5 grid units, the
 * resolution the cursor snaps to). Each position holds up to two search states,
 * one per direction of travel, so A* can charge a penalty for every bend and so
 * prefers few-bend routes over staircases.
 *
 * Existing wires are never overlapped or touched. A route may only cross a
 * wire's interior straight and perpendicular, because a bend, an end or a
 * parallel run there would look like a connection (or hide one) in the diagram.
 * Its one exception is ending on the wire it connects to, at its interior or at
 * a bend or free end.
 *
 * Nothing is built ahead of a search: what is in the way is kept in sparse
 * grids, and the search states are derived from them as the search reaches
 * them. Beyond everything in the way, the routing space is empty, and a route
 * never needs to leave it by more than a few steps, so each search keeps to
 * the area around what is in the way, its ends and the ways taken already.
 * Routing thus costs what a route explores, not what the substation measures.
 */
import type { Point, Rect } from './geometry.js';
/**
 * How a router treats what is in its way. A `strict` router stays clear of
 * equipment altogether, borders included, so every route leaves a terminal
 * straight for half a grid step. A `tight` router also lets routes turn on an
 * equipment border, which gets them out of cramped spots, but prefers not to. A
 * `soft` router goes through anything, at a price.
 */
export type RouterMode = 'strict' | 'tight' | 'soft';
/**
 * An existing orthogonal polyline belonging to the net `net`. Its `terminals`
 * are the points where it is attached to equipment, which cannot be connected
 * to. A `bus` is thicker than a wire and is met straight on at its ends.
 */
export type Wire = {
    net: unknown;
    points: Point[];
    terminals?: Point[];
    bus?: boolean;
};
export declare class ConnectionRouter {
    private readonly cols;
    private readonly rows;
    /** What lies where: obstacles, wires and their bends and ends. */
    private readonly marks;
    /** What routes can pass where; a soft router can pass anything. */
    private readonly cells;
    /** Extra cost of reaching a node, by node. */
    private readonly penalty;
    /** The wires of each net. */
    private readonly wiresOf;
    /** Where routes can meet each net, once a route is to meet it. */
    private readonly netGoals;
    /** The directions of the wires meeting at each end of a bus segment, and whether they are all bus segments. */
    private readonly busEnds;
    private readonly reserved;
    /**
     * @param width - routing area width in grid units
     * @param height - routing area height in grid units
     * @param obstacles - rectangles routes may not enter or touch
     * @param wires - existing wires that routes must not overlap or touch
     * @param mode - how strictly to keep clear of what is in the way
     */
    constructor(width: number, height: number, obstacles: Rect[], wires?: Wire[], mode?: RouterMode);
    private inside;
    private key;
    private id;
    private cell;
    private mark;
    private hasState;
    /** Calls `visit` for each node strictly inside the orthogonal segment. */
    private interior;
    /**
     * Marks the wires' interiors, which can only be crossed, and where wires
     * cross or overlap, which cannot be passed at all.
     */
    private markWires;
    /**
     * Marks the wires' bends and free ends, which can only be ended on, and
     * only by their own net. Attachments, junctions and anything on another
     * wire cannot be touched.
     */
    private markVertices;
    /**
     * Notes the directions of the wire segments meeting at each end of a bus
     * segment, and whether they are all bus segments.
     */
    private findBusEnds;
    /**
     * Where a route can meet the net `net`, worked out the first time a route is
     * to meet it.
     */
    private goalsOf;
    /** Positions along the committed legs of the route being drawn. */
    private occupied;
    /**
     * Keeps all later routes off the given polyline, crossings included.
     * @returns a function that lifts the reservation again
     */
    reserve(points: Point[]): () => void;
    /**
     * Routes an orthogonal path to a free point, avoiding obstacles and wires.
     *
     * @param from - where the route begins; snapped to the half-grid
     * @param heading - direction the connection is already travelling at `from`
     *   (components -1, 0 or 1). The route never doubles back along it. A zero
     *   heading leaves the initial direction free.
     * @param to - where the route ends; snapped to the half-grid
     * @param own - the legs already drawn for this connection, which the route
     *   must not touch
     * @param arriving - direction the route is to be travelling in as it reaches
     *   `to`, such as into a terminal beyond it. Reaching `to` across it costs a
     *   bend. A zero direction, the default, leaves it free.
     * @returns the route's corner points from `from` to `to`, or `undefined`
     *   when no route exists
     */
    route(from: Point, heading: Point, to: Point, own?: Point[], [ax, ay]?: Point): Point[] | undefined;
    /**
     * Routes to the nearest place where the connection can meet the wires of
     * `net` (never along them) and ends there. Which point on the net that is
     * depends only on the route, so it is the same wherever on the net the user
     * pointed. The exceptions are pointing at one of its bends or free ends
     * (`at`), and at a bus bar, which are met there when they can be reached.
     */
    routeToNet(from: Point, heading: Point, net: unknown, own?: Point[], at?: Point): Point[] | undefined;
    /** Routes to the bus bar of `net` at `at`, arriving straight on, or returns `undefined`. */
    routeToBus(from: Point, heading: Point, net: unknown, at: Point, own?: Point[]): Point[] | undefined;
    /**
     * Routes to a bend or free end of `net` and ends exactly there (free ends
     * straight on), or returns `undefined`.
     */
    routeToVertex(from: Point, heading: Point, net: unknown, at: Point, own?: Point[]): Point[] | undefined;
    /**
     * The cells a search from `start` to `goal` keeps to: those around
     * everything in its way, its ends and the cells it must not enter.
     */
    private searchArea;
    /**
     * Finds the cheapest route from `from` to `goal` that leaves `from` in the
     * `heading` direction, if any, and keeps clear of `own` and reserved cells.
     */
    private plan;
    /**
     * Calls `visit` for each state next to the state of `ix`, `iy` in `axis`
     * within `area`, with the cost of getting there: the other direction of a
     * free cell, at the cost of a bend, and the cells either side along `axis`
     * that can be passed in it, at the cost of a step and the higher penalty of
     * the two cells.
     */
    private moves;
    /**
     * A* over the states of the cells in `area`, from `start` to `goal`, not
     * doubling back along `noReverse` from the start and not entering
     * `occupied` cells.
     *
     * Where the goal cannot be reached, A* would only find out once it has
     * reached everything else. So the states the goal can be reached from are
     * flooded alongside, one for each state A* expands, and the search stops as
     * soon as that flood runs out without meeting the start.
     */
    private search;
    /**
     * A flood of the states in `area` that the goal can be reached from, one
     * state at a time. Its `step` tells whether the start may still be among
     * them: it returns `false` only once the flood has run out without meeting
     * the start. Where a route can turn is left aside, so the flood reaches at
     * least every state a route could pass.
     */
    private goalFlood;
    /** The nodes from the start of a search to its goal, reached in `slot`. */
    private path;
}
/**
 * Where a route for the connection being drawn begins: its last anchor, or, for
 * a connection only just started, the point where it leaves its terminal's
 * equipment, which lies outside any larger area the terminal sits in.
 */
export declare function connectAnchor(path: Point[]): Point;
/**
 * The direction in which a connection path is currently travelling at its last
 * committed point (its second-to-last point). The final point is provisional
 * and only reveals that direction; as in {@link elbowCorner}, a segment is
 * vertical when both of its points share an x.
 */
export declare function connectHeading(path: Point[]): Point;
/**
 * The point half a grid step in front of a snap target's terminal edge (`far`),
 * on the side facing away from the equipment (`near` is the terminal end, which
 * lies inside it). A route ends here, then runs from `far` to `near`.
 */
export declare function snapApproachPoint(snap: {
    near: Point;
    far: Point;
}): Point;
/** The direction a route arrives at a snap target in, to run straight on into its terminal. */
export declare function snapArrival({ near, far }: {
    near: Point;
    far: Point;
}): Point;
/**
 * Completes a connection path with a route (followed by optional `tail`
 * points) replacing the provisional last point.
 */
export declare function finishRoute(path: Point[], route: Point[], ...tail: Point[]): Point[];
/**
 * The path without the anchors that going to `target` would fold back over.
 * Going back onto a leg already drawn, or past its anchor, takes the anchors
 * after that point away instead of drawing over the way already drawn. The path
 * then carries on in the direction it was travelling at the point it is cut.
 */
export declare function backtrackPath(path: Point[], target: Point): Point[];
/**
 * Commits a route into a connection that carries on: the route's end becomes
 * the new anchor, and a provisional point just ahead of it keeps the direction
 * of travel for the next route.
 */
export declare function extendRoute(path: Point[], route: Point[]): Point[];
