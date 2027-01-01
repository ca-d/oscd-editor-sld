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

import { cleanPath, elbowCorner } from './geometry.js';
import { SparseGrid } from './sparse-grid.js';

import type { Point, Rect } from './geometry.js';
import type { CellBox } from './sparse-grid.js';

const STEP = 0.5;

/** Cost of a bend, in half-grid steps. */
const BEND_COST = 4;

/** Extra cost, in half-grid steps, of crossing an obstacle or wire in a soft router. */
const SOFT_COST = 20;

/**
 * Extra cost, in half-grid steps, of each step onto a bus. Bus bars are
 * commonly crossed by feeders, so this is lower than the cost of crossing a
 * wire: routes cross a bus rather than make a long detour round it.
 */
const BUS_COST = 10;

/**
 * Extra cost, in half-grid steps, of each step onto a wire. A crossing pays it
 * on the way in and out, so routes cross a wire only when going round costs
 * more, but much more readily than they cross equipment.
 */
const WIRE_COST = 30;

/** Extra cost, in half-grid steps, of running along an equipment border in a tight router. */
const BORDER_COST = 3;

/**
 * How far, in half-grid steps, a search may stray beyond everything in its way
 * and its own ends. Beyond those, nothing is in the way, so a route leaving
 * that area can always be drawn along its edge instead, at no extra cost.
 */
const MARGIN = 8;

/**
 * How a router treats what is in its way. A `strict` router stays clear of
 * equipment altogether, borders included, so every route leaves a terminal
 * straight for half a grid step. A `tight` router also lets routes turn on an
 * equipment border, which gets them out of cramped spots, but prefers not to. A
 * `soft` router goes through anything, at a price.
 */
export type RouterMode = 'strict' | 'tight' | 'soft';

/** 0 = travelling horizontally, 1 = travelling vertically. */
type Axis = 0 | 1;

type GridNode = { ix: number; iy: number; axis: Axis };

/** A route a search found, as the states it passes, and what it costs. */
type Found = { nodes: GridNode[]; cost: number };

type NetGoals = {
  /** Goal state ids and bounding boxes of the wires' interiors. */
  ids: number[];
  boxes: CellBox[];
  /** Goal state ids of the connectable bends and ends, by cell key. */
  vertices: Map<number, number[]>;
  /** Goal state ids along bus bars, by cell key. */
  bus: Map<number, number>;
};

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

const FREE = 0;
const ON_HORIZONTAL_WIRE = 1;
const ON_VERTICAL_WIRE = 2;
const CLOSED = 3;
/** A bend or free end of a wire that a route may end on, but not pass. */
const VERTEX = 4;

/** The state a route to a net ends in, reached from any of the net's goal states. */
const GOAL_ID = -1;

type Goal =
  | { kind: 'point'; ix: number; iy: number; axis?: Axis }
  | { kind: 'net'; ids: number[]; boxes: CellBox[] };

/**
 * The states a search has reached, by slot, and those still to expand, the
 * cheapest first. A state whose cost improves is queued again; its outdated
 * entries are skipped when they come up.
 */
class SearchStates {
  private readonly slots = new Map<number, number>();

  readonly ids: number[] = [];

  readonly nodes: GridNode[] = [];

  readonly cost: number[] = [];

  readonly estimate: number[] = [];

  readonly parent: number[] = [];

  readonly closed: boolean[] = [];

  /** The queue: a binary heap of slots with the estimates they were queued with. */
  private readonly heap: number[] = [];

  private readonly queued: number[] = [];

  /** The slot of the state `id`, of the cell `ix`, `iy` in `axis`, added when new. */
  slot(id: number, ix: number, iy: number, axis: Axis): number {
    let slot = this.slots.get(id);
    if (slot === undefined) {
      slot = this.ids.length;
      this.slots.set(id, slot);
      this.ids.push(id);
      this.nodes.push({ ix, iy, axis });
      this.cost.push(Infinity);
      this.estimate.push(Infinity);
      this.parent.push(-1);
      this.closed.push(false);
    }
    return slot;
  }

  /** Whether heap entry `a` comes before `b`: lower estimate, then the one further along. */
  private before(a: number, b: number): boolean {
    return (
      this.queued[a] < this.queued[b] ||
      (this.queued[a] === this.queued[b] &&
        this.cost[this.heap[a]] > this.cost[this.heap[b]])
    );
  }

  private swap(a: number, b: number): void {
    const slot = this.heap[a];
    this.heap[a] = this.heap[b];
    this.heap[b] = slot;
    const queued = this.queued[a];
    this.queued[a] = this.queued[b];
    this.queued[b] = queued;
  }

  push(slot: number): void {
    this.heap.push(slot);
    this.queued.push(this.estimate[slot]);
    let i = this.heap.length - 1;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (!this.before(i, up)) {
        break;
      }
      this.swap(i, up);
      i = up;
    }
  }

  /** The next slot to expand, or `undefined` once there is none. */
  pop(): number | undefined {
    while (this.heap.length) {
      const slot = this.heap[0];
      const estimate = this.queued[0];
      this.swap(0, this.heap.length - 1);
      this.heap.pop();
      this.queued.pop();
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let first = i;
        if (l < this.heap.length && this.before(l, first)) {
          first = l;
        }
        if (r < this.heap.length && this.before(r, first)) {
          first = r;
        }
        if (first === i) {
          break;
        }
        this.swap(i, first);
        i = first;
      }
      if (!this.closed[slot] && estimate === this.estimate[slot]) {
        return slot;
      }
    }
    return undefined;
  }
}

export class ConnectionRouter {
  private readonly cols: number;

  private readonly rows: number;

  /** What lies where: obstacles, wires and their bends and ends. */
  private readonly marks: SparseGrid;

  /** What routes can pass where; a soft router can pass anything. */
  private readonly cells: SparseGrid;

  /** Extra cost of reaching a node, by node. */
  private readonly penalty: SparseGrid;

  /** The wires of each net. */
  private readonly wiresOf = new Map<unknown, Wire[]>();

  /** Where routes can meet each net, once a route is to meet it. */
  private readonly netGoals = new Map<unknown, NetGoals>();

  /** The directions of the wires meeting at each end of a bus segment, and whether they are all bus segments. */
  private readonly busEnds = new Map<number, { axes: Axis[]; bus: boolean }>();

  private readonly reserved = new Set<number>();

  /**
   * @param width - routing area width in grid units
   * @param height - routing area height in grid units
   * @param obstacles - rectangles routes may not enter or touch
   * @param wires - existing wires that routes must not overlap or touch
   * @param mode - how strictly to keep clear of what is in the way
   */
  constructor(
    width: number,
    height: number,
    obstacles: Rect[],
    wires: Wire[] = [],
    mode: RouterMode = 'strict',
  ) {
    this.cols = Math.round(width / STEP) + 1;
    this.rows = Math.round(height / STEP) + 1;
    this.marks = new SparseGrid(this.cols);
    const penalty = new SparseGrid(this.cols);

    obstacles.forEach(([x, y, w, h]) => {
      const ix0 = Math.max(0, Math.ceil(x / STEP));
      const ix1 = Math.min(this.cols - 1, Math.floor((x + w) / STEP));
      const iy0 = Math.max(0, Math.ceil(y / STEP));
      const iy1 = Math.min(this.rows - 1, Math.floor((y + h) / STEP));
      for (let iy = iy0; iy <= iy1; iy += 1) {
        for (let ix = ix0; ix <= ix1; ix += 1) {
          const border = ix === ix0 || ix === ix1 || iy === iy0 || iy === iy1;
          if (mode === 'tight' && border) {
            penalty.set(ix, iy, BORDER_COST);
          } else {
            this.marks.set(ix, iy, CLOSED);
          }
        }
      }
    });

    this.markWires(wires, penalty);
    this.markVertices(wires);
    this.findBusEnds(wires);
    wires.forEach((wire) => {
      const netWires = this.wiresOf.get(wire.net);
      if (netWires) {
        netWires.push(wire);
      } else {
        this.wiresOf.set(wire.net, [wire]);
      }
    });
    if (mode === 'soft') {
      this.marks.forEach((ix, iy) =>
        penalty.set(ix, iy, Math.max(penalty.get(ix, iy), SOFT_COST)),
      );
    }
    this.cells = mode === 'soft' ? new SparseGrid(this.cols) : this.marks;
    this.penalty = penalty;
  }

  private inside(ix: number, iy: number): boolean {
    return ix >= 0 && iy >= 0 && ix < this.cols && iy < this.rows;
  }

  private key(ix: number, iy: number): number {
    return iy * this.cols + ix;
  }

  private id(ix: number, iy: number, axis: Axis): number {
    return this.key(ix, iy) * 2 + axis;
  }

  private cell(ix: number, iy: number): number {
    return this.inside(ix, iy) ? this.cells.get(ix, iy) : CLOSED;
  }

  private mark(ix: number, iy: number): number {
    return this.inside(ix, iy) ? this.marks.get(ix, iy) : CLOSED;
  }

  private hasState(ix: number, iy: number, axis: Axis): boolean {
    const cell = this.cell(ix, iy);
    return (
      cell === FREE ||
      cell === VERTEX ||
      (cell === ON_HORIZONTAL_WIRE && axis === 1) ||
      (cell === ON_VERTICAL_WIRE && axis === 0)
    );
  }

  /** Calls `visit` for each node strictly inside the orthogonal segment. */
  private interior(
    [x1, y1]: Point,
    [x2, y2]: Point,
    visit: (ix: number, iy: number, horizontal: boolean) => void,
  ): void {
    if (y1 === y2) {
      const iy = Math.round(y1 / STEP);
      const hi = Math.max(x1, x2);
      for (let ix = Math.floor(Math.min(x1, x2) / STEP) + 1; ix * STEP < hi; ix += 1) {
        visit(ix, iy, true);
      }
    } else if (x1 === x2) {
      const ix = Math.round(x1 / STEP);
      const hi = Math.max(y1, y2);
      for (let iy = Math.floor(Math.min(y1, y2) / STEP) + 1; iy * STEP < hi; iy += 1) {
        visit(ix, iy, false);
      }
    }
  }

  /**
   * Marks the wires' interiors, which can only be crossed, and where wires
   * cross or overlap, which cannot be passed at all.
   */
  private markWires(wires: Wire[], penalty: SparseGrid): void {
    wires.forEach(({ points, bus = false }) => {
      points.slice(1).forEach((point, i) => {
        this.interior(points[i], point, (ix, iy, horizontal) => {
          if (!this.inside(ix, iy)) {
            return;
          }
          const kind = horizontal ? ON_HORIZONTAL_WIRE : ON_VERTICAL_WIRE;
          const cell = this.marks.get(ix, iy);
          if (cell === FREE || cell === kind) {
            this.marks.set(ix, iy, kind);
            penalty.set(
              ix,
              iy,
              Math.max(penalty.get(ix, iy), bus ? BUS_COST : WIRE_COST),
            );
          } else {
            this.marks.set(ix, iy, CLOSED);
          }
        });
      });
    });
  }

  /**
   * Marks the wires' bends and free ends, which can only be ended on, and
   * only by their own net. Attachments, junctions and anything on another
   * wire cannot be touched.
   */
  private markVertices(wires: Wire[]): void {
    const vertexNet = new Map<number, unknown>();
    wires.forEach(({ net, points, terminals = [] }) => {
      points.forEach((point) => {
        const [ix, iy] = cellOf(point);
        if (!this.inside(ix, iy)) {
          return;
        }
        const key = this.key(ix, iy);
        const cell = this.marks.get(ix, iy);
        const free =
          cell === FREE || (cell === VERTEX && vertexNet.get(key) === net);
        const attached = terminals.some(
          ([tx, ty]) => tx === point[0] && ty === point[1],
        );
        if (free && !attached) {
          this.marks.set(ix, iy, VERTEX);
          vertexNet.set(key, net);
        } else {
          this.marks.set(ix, iy, CLOSED);
        }
      });
    });
  }

  /**
   * Notes the directions of the wire segments meeting at each end of a bus
   * segment, and whether they are all bus segments.
   */
  private findBusEnds(wires: Wire[]): void {
    const keyOf = (point: Point) => {
      const [ix, iy] = cellOf(point);
      return this.key(ix, iy);
    };
    const ends = new Set<number>();
    wires.forEach(({ points, bus = false }) => {
      if (bus) {
        points.forEach(point => ends.add(keyOf(point)));
      }
    });
    wires.forEach(({ points, bus = false }) =>
      points.slice(1).forEach((point, i) => {
        const axis: Axis = points[i][1] === point[1] ? 0 : 1;
        [points[i], point].forEach((end) => {
          const key = keyOf(end);
          if (!ends.has(key)) {
            return;
          }
          const meeting = this.busEnds.get(key);
          if (meeting) {
            meeting.axes.push(axis);
            meeting.bus &&= bus;
          } else {
            this.busEnds.set(key, { axes: [axis], bus });
          }
        });
      }),
    );
  }

  /**
   * Where a route can meet the net `net`, worked out the first time a route is
   * to meet it.
   */
  private goalsOf(net: unknown): NetGoals | undefined {
    const wires = this.wiresOf.get(net);
    if (!wires || this.netGoals.has(net)) {
      return this.netGoals.get(net);
    }
    const goals: NetGoals = {
      ids: [],
      boxes: [],
      vertices: new Map(),
      bus: new Map(),
    };
    this.netGoals.set(net, goals);
    wires.forEach(({ points, bus = false }) => {
      points.slice(1).forEach((point, i) => {
        let [minX, maxX, minY, maxY] = [Infinity, -Infinity, Infinity, -Infinity];
        this.interior(points[i], point, (ix, iy, horizontal) => {
          const kind = horizontal ? ON_HORIZONTAL_WIRE : ON_VERTICAL_WIRE;
          if (this.mark(ix, iy) === kind) {
            const goal = this.id(ix, iy, horizontal ? 1 : 0);
            goals.ids.push(goal);
            if (bus) {
              goals.bus.set(this.key(ix, iy), goal);
            }
            [minX, maxX] = [Math.min(minX, ix), Math.max(maxX, ix)];
            [minY, maxY] = [Math.min(minY, iy), Math.max(maxY, iy)];
          }
        });
        if (minX <= maxX) {
          goals.boxes.push([minX, minY, maxX, maxY]);
        }
      });
      points.forEach((point) => {
        const [ix, iy] = cellOf(point);
        const cellKey = this.key(ix, iy);
        if (this.mark(ix, iy) === VERTEX && !goals.vertices.has(cellKey)) {
          // A free end of a bus is met straight on, along its own direction.
          const meeting = this.busEnds.get(cellKey);
          const axes: Axis[] =
            meeting?.bus && meeting.axes.length === 1 ? meeting.axes : [0, 1];
          goals.vertices.set(
            cellKey,
            axes.map(axis => this.id(ix, iy, axis)),
          );
        }
      });
    });
    goals.boxes = mergeLines(goals.boxes);
    return goals;
  }

  /** Positions along the committed legs of the route being drawn. */
  private occupied(own: Point[]): Set<number> {
    const keys = new Set<number>();
    own.forEach((point, i) => {
      const [ix, iy] = cellOf(point);
      keys.add(this.key(ix, iy));
      if (i === 0) {
        return;
      }
      const [px, py] = cellOf(own[i - 1]);
      for (let x = Math.min(ix, px); x <= Math.max(ix, px); x += 1) {
        keys.add(this.key(x, py));
      }
      for (let y = Math.min(iy, py); y <= Math.max(iy, py); y += 1) {
        keys.add(this.key(px, y));
      }
    });
    return keys;
  }

  /**
   * Keeps all later routes off the given polyline, crossings included.
   * @returns a function that lifts the reservation again
   */
  reserve(points: Point[]): () => void {
    const added = Array.from(this.occupied(points)).filter(
      key => !this.reserved.has(key),
    );
    added.forEach(key => this.reserved.add(key));
    return () => added.forEach(key => this.reserved.delete(key));
  }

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
  route(
    from: Point,
    heading: Point,
    to: Point,
    own: Point[] = [],
    [ax, ay]: Point = [0, 0],
  ): Point[] | undefined {
    const [ix, iy] = cellOf(to);
    const goal: Goal = {
      kind: 'point',
      ix,
      iy,
      axis: ax !== 0 ? 0 : ay !== 0 ? 1 : undefined,
    };
    if (this.cell(ix, iy) !== FREE) {
      return undefined;
    }
    return this.plan(from, heading, goal, own);
  }

  /**
   * Routes to the nearest place where the connection can meet the wires of
   * `net` (never along them) and ends there. Which point on the net that is
   * depends only on the route, so it is the same wherever on the net the user
   * pointed. The exceptions are pointing at one of its bends or free ends
   * (`at`), and at a bus bar, which are met there when they can be reached.
   */
  routeToNet(
    from: Point,
    heading: Point,
    net: unknown,
    own: Point[] = [],
    at?: Point,
  ): Point[] | undefined {
    const goals = this.goalsOf(net);
    if (!goals) {
      return undefined;
    }
    const atVertex = at ? this.routeToVertex(from, heading, net, at, own) : undefined;
    if (atVertex || !goals.ids.length) {
      return atVertex;
    }
    const onBus = at ? this.routeToBus(from, heading, net, at, own) : undefined;
    if (onBus) {
      return onBus;
    }
    return this.plan(
      from,
      heading,
      { kind: 'net', ids: goals.ids, boxes: goals.boxes },
      own,
    );
  }

  /** Routes to the bus bar of `net` at `at`, arriving straight on, or returns `undefined`. */
  routeToBus(
    from: Point,
    heading: Point,
    net: unknown,
    at: Point,
    own: Point[] = [],
  ): Point[] | undefined {
    const [ix, iy] = cellOf(at);
    const id = this.goalsOf(net)?.bus.get(this.key(ix, iy));
    return id === undefined
      ? undefined
      : this.plan(
        from,
        heading,
        { kind: 'net', ids: [id], boxes: [[ix, iy, ix, iy]] },
        own,
      );
  }

  /**
   * Routes to a bend or free end of `net` and ends exactly there (free ends
   * straight on), or returns `undefined`.
   */
  routeToVertex(
    from: Point,
    heading: Point,
    net: unknown,
    at: Point,
    own: Point[] = [],
  ): Point[] | undefined {
    const [ix, iy] = cellOf(at);
    const ids = this.goalsOf(net)?.vertices.get(this.key(ix, iy));
    return ids
      ? this.plan(
        from,
        heading,
        { kind: 'net', ids, boxes: [[ix, iy, ix, iy]] },
        own,
      )
      : undefined;
  }

  /**
   * The cells a search from `start` to `goal` keeps to: those around
   * everything in its way, its ends and the cells it must not enter.
   */
  private searchArea(start: Point, goal: Goal, occupied: Set<number>): CellBox {
    const area: CellBox = [start[0], start[1], start[0], start[1]];
    const include = (x0: number, y0: number, x1 = x0, y1 = y0) => {
      area[0] = Math.min(area[0], x0);
      area[1] = Math.min(area[1], y0);
      area[2] = Math.max(area[2], x1);
      area[3] = Math.max(area[3], y1);
    };
    if (goal.kind === 'point') {
      include(goal.ix, goal.iy);
    } else {
      goal.boxes.forEach(box => include(...box));
    }
    [this.marks.bounds(), this.penalty.bounds()].forEach(
      box => box && include(...box),
    );
    occupied.forEach((key) => {
      const iy = Math.floor(key / this.cols);
      include(key - iy * this.cols, iy);
    });
    return [
      Math.max(0, area[0] - MARGIN),
      Math.max(0, area[1] - MARGIN),
      Math.min(this.cols - 1, area[2] + MARGIN),
      Math.min(this.rows - 1, area[3] + MARGIN),
    ];
  }

  /**
   * Finds the cheapest route from `from` to `goal` that leaves `from` in the
   * `heading` direction, if any, and keeps clear of `own` and reserved cells.
   */
  private plan(
    from: Point,
    heading: Point,
    goal: Goal,
    own: Point[],
  ): Point[] | undefined {
    const [hx, hy] = heading;
    const [startIx, startIy] = cellOf(from);

    // A start on an obstacle's boundary (a terminal) can only be left along the
    // heading.
    const startFree = this.cell(startIx, startIy) !== CLOSED;
    const [ix, iy] = startFree
      ? [startIx, startIy]
      : [startIx + Math.sign(hx), startIy + Math.sign(hy)];
    if (
      (!startFree && hx === 0 && hy === 0) ||
      !this.inside(ix, iy)
    ) {
      return undefined;
    }

    const occupied = this.occupied(own);
    this.reserved.forEach(key => occupied.add(key));
    occupied.delete(this.key(startIx, startIy));
    occupied.delete(this.key(ix, iy));
    const area = this.searchArea([startIx, startIy], goal, occupied);

    // Without a heading, try starting in either direction, and take the cheaper.
    const axes: Axis[] = hx !== 0 ? [0] : hy !== 0 ? [1] : [1, 0];
    const [best] = axes
      .map(axis =>
        this.search(
          { ix, iy, axis },
          goal,
          startFree ? [hx, hy] : [0, 0],
          occupied,
          area,
        ),
      )
      .filter((found): found is Found => !!found)
      .sort((a, b) => a.cost - b.cost);
    if (!best) {
      return undefined;
    }

    const points: Point[] = best.nodes.reduce((acc, node) => {
      const point: Point = [node.ix * STEP, node.iy * STEP];
      const last = acc[acc.length - 1];
      if (!last || last[0] !== point[0] || last[1] !== point[1]) {
        acc.push(point);
      }
      return acc;
    }, [] as Point[]);
    if (!startFree) {
      points.unshift([startIx * STEP, startIy * STEP]);
    }
    cleanPath(points);
    return points;
  }

  /**
   * Calls `visit` for each state next to the state of `ix`, `iy` in `axis`
   * within `area`, with the cost of getting there: the other direction of a
   * free cell, at the cost of a bend, and the cells either side along `axis`
   * that can be passed in it, at the cost of a step and the higher penalty of
   * the two cells.
   */
  private moves(
    ix: number,
    iy: number,
    axis: Axis,
    [x0, y0, x1, y1]: CellBox,
    visit: (nx: number, ny: number, nAxis: Axis, cost: number) => void,
  ): void {
    if (this.cell(ix, iy) === FREE) {
      visit(ix, iy, axis === 0 ? 1 : 0, BEND_COST);
    }
    const penalty = this.penalty.get(ix, iy);
    for (let step = -1; step <= 1; step += 2) {
      const nx = axis === 0 ? ix + step : ix;
      const ny = axis === 0 ? iy : iy + step;
      if (
        nx >= x0 &&
        nx <= x1 &&
        ny >= y0 &&
        ny <= y1 &&
        this.hasState(nx, ny, axis)
      ) {
        visit(nx, ny, axis, 1 + Math.max(penalty, this.penalty.get(nx, ny)));
      }
    }
  }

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
  private search(
    start: GridNode,
    goal: Goal,
    noReverse: Point,
    occupied: Set<number>,
    area: CellBox,
  ): Found | undefined {
    if (!this.hasState(start.ix, start.iy, start.axis)) {
      return undefined;
    }
    const startId = this.id(start.ix, start.iy, start.axis);
    const [hx, hy] = noReverse;
    const reverseId =
      hx !== 0 || hy !== 0
        ? this.id(start.ix - hx, start.iy - hy, start.axis)
        : undefined;

    // A route to a point ends in the state of the point it is to arrive in,
    // where arriving across costs a bend that is cut off again below, or else
    // in either of its states. A route to a net ends in a state reached from
    // every place the net can be met.
    const reached = (id: number, { ix, iy, axis }: GridNode) =>
      goal.kind === 'point'
        ? ix === goal.ix && iy === goal.iy && (goal.axis ?? axis) === axis
        : id === GOAL_ID;
    const goalIds = new Set<number>(goal.kind === 'net' ? goal.ids : []);

    // Bends and free ends can only be ended on, unless a route starts there.
    const enterable = (nx: number, ny: number, next: number) =>
      (this.cell(nx, ny) !== VERTEX || goalIds.has(next) || next === startId) &&
      !occupied.has(this.key(nx, ny));

    const flood = this.goalFlood(goal, startId, area, enterable);
    const states = new SearchStates();
    const reach = (
      from: number,
      id: number,
      ix: number,
      iy: number,
      axis: Axis,
      cost: number,
    ) => {
      const slot = states.slot(id, ix, iy, axis);
      if (states.closed[slot] || cost >= states.cost[slot]) {
        return;
      }
      states.cost[slot] = cost;
      states.parent[slot] = from;
      states.estimate[slot] =
        cost + (id === GOAL_ID ? 0 : estimate(states.nodes[slot], goal));
      states.push(slot);
    };
    reach(-1, startId, start.ix, start.iy, start.axis, 0);

    for (let current = states.pop(); current !== undefined; current = states.pop()) {
      const id = states.ids[current];
      if (reached(id, states.nodes[current])) {
        return { nodes: this.path(states, current, goal), cost: states.cost[current] };
      }
      if (!flood.step()) {
        return undefined;
      }
      states.closed[current] = true;

      const { ix, iy, axis } = states.nodes[current];
      const cost = states.cost[current];

      // A route meets a net where it has stepped onto one of the net's
      // wires, paying that wire's penalty like any other; meeting a bus bar is
      // thus cheaper than meeting a wire.
      if (goalIds.has(id)) {
        reach(current, GOAL_ID, -1, -1, 0, cost);
      }
      if (this.cell(ix, iy) === VERTEX && id !== startId) {
        continue;
      }
      this.moves(ix, iy, axis, area, (nx, ny, nAxis, step) => {
        const next = this.id(nx, ny, nAxis);
        const reversing =
          reverseId !== undefined &&
          ((next === startId && id === reverseId) ||
            (next === reverseId && id === startId));
        if (enterable(nx, ny, next) && next !== startId && !reversing) {
          reach(current, next, nx, ny, nAxis, cost + step);
        }
      });
    }
    return undefined;
  }

  /**
   * A flood of the states in `area` that the goal can be reached from, one
   * state at a time. Its `step` tells whether the start may still be among
   * them: it returns `false` only once the flood has run out without meeting
   * the start. Where a route can turn is left aside, so the flood reaches at
   * least every state a route could pass.
   */
  private goalFlood(
    goal: Goal,
    startId: number,
    area: CellBox,
    enterable: (nx: number, ny: number, id: number) => boolean,
  ): { step(): boolean } {
    const seen = new Set<number>();
    const queue: GridNode[] = [];
    const visit = (ix: number, iy: number, axis: Axis) => {
      const id = this.id(ix, iy, axis);
      if (!seen.has(id)) {
        seen.add(id);
        queue.push({ ix, iy, axis });
      }
    };
    if (goal.kind === 'point') {
      visit(goal.ix, goal.iy, 0);
      visit(goal.ix, goal.iy, 1);
    } else {
      goal.ids.forEach((id) => {
        const axis = (id % 2) as Axis;
        const key = (id - axis) / 2;
        const iy = Math.floor(key / this.cols);
        visit(key - iy * this.cols, iy, axis);
      });
    }

    let next = 0;
    let met = seen.has(startId);
    return {
      step: () => {
        if (met) {
          return true;
        }
        const node = queue[next];
        if (!node) {
          return false;
        }
        next += 1;
        this.moves(node.ix, node.iy, node.axis, area, (nx, ny, nAxis) => {
          const id = this.id(nx, ny, nAxis);
          if (enterable(nx, ny, id)) {
            met ||= id === startId;
            visit(nx, ny, nAxis);
          }
        });
        return true;
      },
    };
  }

  /** The nodes from the start of a search to its goal, reached in `slot`. */
  private path(states: SearchStates, slot: number, goal: Goal): GridNode[] {
    const nodes: GridNode[] = [];
    for (let at = slot; at >= 0; at = states.parent[at]) {
      nodes.push(states.nodes[at]);
    }
    nodes.reverse();
    if (goal.kind === 'net') {
      nodes.pop();
      return nodes;
    }
    const [last, beforeLast] = [nodes[nodes.length - 1], nodes[nodes.length - 2]];
    if (beforeLast && beforeLast.ix === last.ix && beforeLast.iy === last.iy) {
      nodes.pop();
    }
    return nodes;
  }
}

/** The half-grid cell nearest to `point`. */
function cellOf([x, y]: Point): [number, number] {
  return [Math.round(x / STEP), Math.round(y / STEP)];
}

/**
 * A lower bound of the cost from `node` to `goal`: the steps there and, on the
 * way to a point, the bend that is needed when both directions are to be
 * covered or the point lies across the current direction.
 */
function estimate({ ix, iy, axis }: GridNode, goal: Goal): number {
  if (goal.kind === 'net') {
    let least = Infinity;
    for (const [x0, y0, x1, y1] of goal.boxes) {
      least = Math.min(
        least,
        Math.max(x0 - ix, 0, ix - x1) + Math.max(y0 - iy, 0, iy - y1),
      );
    }
    return least;
  }
  const dx = Math.abs(ix - goal.ix);
  const dy = Math.abs(iy - goal.iy);
  const needsBend =
    (dx > 0 && dy > 0) ||
    (axis === 0 && dx === 0 && dy > 0) ||
    (axis === 1 && dy === 0 && dx > 0);
  return dx + dy + (needsBend ? BEND_COST : 0);
}

/**
 * The boxes of the cells along lines in `boxes`, with those on the same line
 * that overlap or are one cell apart (such as the sections of a bus bar either
 * side of a junction) merged into one. Estimating the distance to the merged
 * boxes is quicker, and no estimate is more than one step short.
 */
function mergeLines(boxes: CellBox[]): CellBox[] {
  const lines = new Map<string, CellBox[]>();
  const others: CellBox[] = [];
  boxes.forEach((box) => {
    const [x0, y0, x1, y1] = box;
    const key = y0 === y1 ? `y${y0}` : x0 === x1 ? `x${x0}` : undefined;
    if (!key) {
      others.push(box);
      return;
    }
    const line = lines.get(key);
    if (line) {
      line.push(box);
    } else {
      lines.set(key, [box]);
    }
  });
  return Array.from(lines).flatMap(([key, line]) => {
    const along = key.startsWith('y') ? 0 : 1;
    const merged: CellBox[] = [];
    line
      .sort((a, b) => a[along] - b[along])
      .forEach((box) => {
        const last = merged[merged.length - 1];
        if (last && box[along] <= last[along + 2] + 2) {
          last[along + 2] = Math.max(last[along + 2], box[along + 2]);
        } else {
          merged.push([...box]);
        }
      });
    return merged;
  }).concat(others);
}

/**
 * Where a route for the connection being drawn begins: its last anchor, or, for
 * a connection only just started, the point where it leaves its terminal's
 * equipment, which lies outside any larger area the terminal sits in.
 */
export function connectAnchor(path: Point[]): Point {
  return path.length === 2 ? path[1] : path[path.length - 2];
}

/**
 * The direction in which a connection path is currently travelling at its last
 * committed point (its second-to-last point). The final point is provisional
 * and only reveals that direction; as in {@link elbowCorner}, a segment is
 * vertical when both of its points share an x.
 */
export function connectHeading(path: Point[]): Point {
  const [anchor, next] = path.slice(-2);
  return anchor[0] === next[0]
    ? [0, Math.sign(next[1] - anchor[1])]
    : [Math.sign(next[0] - anchor[0]), 0];
}

/**
 * The point half a grid step in front of a snap target's terminal edge (`far`),
 * on the side facing away from the equipment (`near` is the terminal end, which
 * lies inside it). A route ends here, then runs from `far` to `near`.
 */
export function snapApproachPoint(snap: { near: Point; far: Point }): Point {
  const { near, far } = snap;
  return [
    far[0] + Math.sign(far[0] - near[0]) * STEP,
    far[1] + Math.sign(far[1] - near[1]) * STEP,
  ];
}

/** The direction a route arrives at a snap target in, to run straight on into its terminal. */
export function snapArrival({ near, far }: { near: Point; far: Point }): Point {
  return [Math.sign(near[0] - far[0]), Math.sign(near[1] - far[1])];
}

/**
 * Completes a connection path with a route (followed by optional `tail`
 * points) replacing the provisional last point.
 */
export function finishRoute(
  path: Point[],
  route: Point[],
  ...tail: Point[]
): Point[] {
  const next: Point[] = [...path.slice(0, -1), ...route, ...tail];
  cleanPath(next);
  return next;
}

/**
 * The path without the anchors that going to `target` would fold back over.
 * Going back onto a leg already drawn, or past its anchor, takes the anchors
 * after that point away instead of drawing over the way already drawn. The path
 * then carries on in the direction it was travelling at the point it is cut.
 */
export function backtrackPath(path: Point[], target: Point): Point[] {
  const committed = path.slice(0, -1);
  if (committed.length < 2) {
    return path;
  }
  const same = (a: Point, b: Point) => a[0] === b[0] && a[1] === b[1];
  const carryOn = (kept: Point[], from: Point, to: Point): Point[] => {
    const end = kept[kept.length - 1];
    return [
      ...kept,
      [
        end[0] + Math.sign(to[0] - from[0]) * STEP,
        end[1] + Math.sign(to[1] - from[1]) * STEP,
      ],
    ];
  };

  // Onto a leg already drawn (the latest first), or back to one of its anchors.
  for (let i = committed.length - 2; i >= 0; i -= 1) {
    const [a, b] = [committed[i], committed[i + 1]];
    const onLeg =
      (a[0] === b[0] && target[0] === a[0] ||
        a[1] === b[1] && target[1] === a[1]) &&
      (target[0] - a[0]) * (target[0] - b[0]) <= 0 &&
      (target[1] - a[1]) * (target[1] - b[1]) <= 0;
    if (onLeg && !same(target, b)) {
      return same(target, a)
        ? carryOn(
          committed.slice(0, i + 1),
          ...((i > 0 ? [committed[i - 1], a] : [a, b]) as [Point, Point]),
        )
        : carryOn([...committed.slice(0, i + 1), target], a, b);
    }
    if (onLeg) {
      break;
    }
  }

  // Past the last anchor, along the way it was reached.
  const [anchor, heading] = [committed[committed.length - 1], connectHeading(path)];
  const behind =
    (target[0] - anchor[0]) * heading[0] + (target[1] - anchor[1]) * heading[1];
  if (behind >= 0) {
    return path;
  }

  const folded: Point[] = [...committed, elbowCorner(path, target), target];
  for (let size = 0; size !== folded.length; ) {
    size = folded.length;
    cleanPath(folded);
  }
  let keep = 0;
  while (
    keep + 1 < committed.length &&
    folded[keep + 1] &&
    same(folded[keep + 1], committed[keep + 1])
  ) {
    keep += 1;
  }
  if (keep === committed.length - 1) {
    return path;
  }
  return carryOn(
    committed.slice(0, keep + 1),
    ...((keep > 0 ? [committed[keep - 1], committed[keep]] : committed) as [
      Point,
      Point,
    ]),
  );
}

/**
 * Commits a route into a connection that carries on: the route's end becomes
 * the new anchor, and a provisional point just ahead of it keeps the direction
 * of travel for the next route.
 */
export function extendRoute(path: Point[], route: Point[]): Point[] {
  const next = finishRoute(path, route);
  const [previous, last] = next.slice(-2);
  next.push([
    last[0] + Math.sign(last[0] - previous[0]) * STEP,
    last[1] + Math.sign(last[1] - previous[1]) * STEP,
  ]);
  return next;
}
