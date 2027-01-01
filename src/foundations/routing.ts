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
  | { kind: 'point'; ix: number; iy: number }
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

  slot(id: number, node: GridNode): number {
    let slot = this.slots.get(id);
    if (slot === undefined) {
      slot = this.ids.length;
      this.slots.set(id, slot);
      this.ids.push(id);
      this.nodes.push(node);
      this.cost.push(Infinity);
      this.estimate.push(Infinity);
      this.parent.push(-1);
      this.closed.push(false);
    }
    return slot;
  }

  /** Whether heap entry `a` comes before `b`: lower estimate, then the one further along. */
  private before(a: number, b: number): boolean {
    const [sa, sb] = [this.heap[a], this.heap[b]];
    return (
      this.queued[a] < this.queued[b] ||
      (this.queued[a] === this.queued[b] && this.cost[sa] > this.cost[sb])
    );
  }

  private swap(a: number, b: number): void {
    [this.heap[a], this.heap[b]] = [this.heap[b], this.heap[a]];
    [this.queued[a], this.queued[b]] = [this.queued[b], this.queued[a]];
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
      const [slot, estimate] = [this.heap[0], this.queued[0]];
      const last = this.heap.length - 1;
      this.swap(0, last);
      this.heap.pop();
      this.queued.pop();
      let i = 0;
      for (;;) {
        const [l, r] = [2 * i + 1, 2 * i + 2];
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

  private readonly cells: SparseGrid;

  /** Extra cost of reaching a node, by node. */
  private readonly penalty: SparseGrid;

  private readonly netGoals = new Map<unknown, NetGoals>();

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
    this.cells = new SparseGrid(this.cols);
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
            this.cells.set(ix, iy, CLOSED);
          }
        }
      }
    });

    this.markWires(wires, penalty);
    if (mode === 'soft') {
      this.cells.forEach((ix, iy) =>
        penalty.set(ix, iy, Math.max(penalty.get(ix, iy), SOFT_COST)),
      );
      this.cells = new SparseGrid(this.cols);
    }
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

  private markWires(wires: Wire[], penalty: SparseGrid): void {
    const setCell = (ix: number, iy: number, kind: number) => {
      if (!this.inside(ix, iy)) {
        return;
      }
      const cell = this.cells.get(ix, iy);
      this.cells.set(ix, iy, cell === FREE || cell === kind ? kind : CLOSED);
    };

    wires.forEach(({ points, bus = false }) => {
      points.slice(1).forEach((point, i) => {
        this.interior(points[i], point, (ix, iy, horizontal) => {
          setCell(ix, iy, horizontal ? ON_HORIZONTAL_WIRE : ON_VERTICAL_WIRE);
          if (this.cell(ix, iy) !== CLOSED) {
            penalty.set(
              ix,
              iy,
              Math.max(penalty.get(ix, iy), bus ? BUS_COST : WIRE_COST),
            );
          }
        });
      });
    });
    // Bends and free ends can only be ended on, and only by their own net;
    // attachments, junctions and anything on another wire cannot be touched.
    const vertexNet = new Map<number, unknown>();
    wires.forEach(({ net, points, terminals = [] }) => {
      points.forEach(([x, y]) => {
        const [ix, iy] = [Math.round(x / STEP), Math.round(y / STEP)];
        if (!this.inside(ix, iy)) {
          return;
        }
        const key = this.key(ix, iy);
        const cell = this.cells.get(ix, iy);
        const free =
          cell === FREE || (cell === VERTEX && vertexNet.get(key) === net);
        if (!free || terminals.some(([tx, ty]) => tx === x && ty === y)) {
          this.cells.set(ix, iy, CLOSED);
        } else {
          this.cells.set(ix, iy, VERTEX);
          vertexNet.set(key, net);
        }
      });
    });

    // Directions of the wire segments meeting at each position, and whether
    // they are all bus segments.
    const incident = new Map<number, { axes: Axis[]; bus: boolean }>();
    wires.forEach(({ points, bus = false }) =>
      points.slice(1).forEach((point, i) => {
        const axis: Axis = points[i][1] === point[1] ? 0 : 1;
        [points[i], point].forEach(([x, y]) => {
          const key = this.key(Math.round(x / STEP), Math.round(y / STEP));
          const meeting = incident.get(key) ?? { axes: [], bus: true };
          incident.set(key, {
            axes: [...meeting.axes, axis],
            bus: meeting.bus && bus,
          });
        });
      }),
    );

    wires.forEach(({ net, points, bus = false }) => {
      const goals: NetGoals = this.netGoals.get(net) ?? {
        ids: [],
        boxes: [],
        vertices: new Map(),
        bus: new Map(),
      };
      this.netGoals.set(net, goals);
      points.slice(1).forEach((point, i) => {
        let [minX, maxX, minY, maxY] = [Infinity, -Infinity, Infinity, -Infinity];
        this.interior(points[i], point, (ix, iy, horizontal) => {
          const kind = horizontal ? ON_HORIZONTAL_WIRE : ON_VERTICAL_WIRE;
          if (this.cell(ix, iy) === kind) {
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
      points.forEach(([x, y]) => {
        const [ix, iy] = [Math.round(x / STEP), Math.round(y / STEP)];
        const cellKey = this.key(ix, iy);
        if (this.cell(ix, iy) === VERTEX && !goals.vertices.has(cellKey)) {
          // A free end of a bus is met straight on, along its own direction.
          const meeting = incident.get(cellKey);
          const axes: Axis[] =
            meeting?.bus && meeting.axes.length === 1 ? meeting.axes : [0, 1];
          goals.vertices.set(
            cellKey,
            axes.map(axis => this.id(ix, iy, axis)),
          );
        }
      });
    });
  }

  /** Positions along the committed legs of the route being drawn. */
  private occupied(own: Point[]): Set<number> {
    const keys = new Set<number>();
    const add = (ix: number, iy: number) => keys.add(this.key(ix, iy));
    own.forEach(([x, y], i) => {
      const [ix, iy] = [Math.round(x / STEP), Math.round(y / STEP)];
      add(ix, iy);
      if (i > 0) {
        const [px, py] = own[i - 1];
        const [pix, piy] = [Math.round(px / STEP), Math.round(py / STEP)];
        for (let a = Math.min(ix, pix); a <= Math.max(ix, pix); a += 1) {
          add(a, iy === piy ? iy : piy);
        }
        for (let b = Math.min(iy, piy); b <= Math.max(iy, piy); b += 1) {
          add(ix === pix ? ix : pix, b);
        }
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
   * @returns the route's corner points from `from` to `to`, or `undefined`
   *   when no route exists
   */
  route(
    from: Point,
    heading: Point,
    to: Point,
    own: Point[] = [],
  ): Point[] | undefined {
    const goal: Goal = {
      kind: 'point',
      ix: Math.round(to[0] / STEP),
      iy: Math.round(to[1] / STEP),
    };
    if (this.cell(goal.ix, goal.iy) !== FREE) {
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
    const goals = this.netGoals.get(net);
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
    const [ix, iy] = [Math.round(at[0] / STEP), Math.round(at[1] / STEP)];
    const id = this.netGoals.get(net)?.bus.get(this.key(ix, iy));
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
    const [ix, iy] = [Math.round(at[0] / STEP), Math.round(at[1] / STEP)];
    const ids = this.netGoals.get(net)?.vertices.get(this.key(ix, iy));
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
    const boxes: CellBox[] = [
      [start[0], start[1], start[0], start[1]],
      ...(goal.kind === 'point'
        ? [[goal.ix, goal.iy, goal.ix, goal.iy] as CellBox]
        : goal.boxes),
      ...[this.cells.bounds(), this.penalty.bounds()].filter(
        (box): box is CellBox => !!box,
      ),
      ...Array.from(occupied, (key): CellBox => {
        const iy = Math.floor(key / this.cols);
        const ix = key - iy * this.cols;
        return [ix, iy, ix, iy];
      }),
    ];
    return [
      Math.max(0, Math.min(...boxes.map(([x]) => x)) - MARGIN),
      Math.max(0, Math.min(...boxes.map(([, y]) => y)) - MARGIN),
      Math.min(this.cols - 1, Math.max(...boxes.map(([, , x]) => x)) + MARGIN),
      Math.min(this.rows - 1, Math.max(...boxes.map(([, , , y]) => y)) + MARGIN),
    ];
  }

  private plan(
    from: Point,
    heading: Point,
    goal: Goal,
    own: Point[],
  ): Point[] | undefined {
    const [hx, hy] = heading;
    const startIx = Math.round(from[0] / STEP);
    const startIy = Math.round(from[1] / STEP);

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

    // Without a heading, try starting in either direction.
    const axes: Axis[] = hx !== 0 ? [0] : hy !== 0 ? [1] : [1, 0];
    const best = axes
      .map(axis =>
        this.search(
          { ix, iy, axis },
          goal,
          startFree ? [hx, hy] : [0, 0],
          occupied,
          area,
        ),
      )
      .filter((nodes): nodes is GridNode[] => !!nodes)
      .sort((a, b) => pathCost(a) - pathCost(b))[0];
    if (!best) {
      return undefined;
    }

    const points: Point[] = best.reduce((acc, node) => {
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
   * A* over the states of the cells in `area`, from `start` to `goal`, not
   * doubling back along `noReverse` from the start and not entering
   * `occupied` cells.
   */
  private search(
    start: GridNode,
    goal: Goal,
    noReverse: Point,
    occupied: Set<number>,
    [x0, y0, x1, y1]: CellBox,
  ): GridNode[] | undefined {
    if (!this.hasState(start.ix, start.iy, start.axis)) {
      return undefined;
    }
    const startId = this.id(start.ix, start.iy, start.axis);
    const [hx, hy] = noReverse;
    const reverseId =
      hx !== 0 || hy !== 0
        ? this.id(start.ix - hx, start.iy - hy, start.axis)
        : undefined;

    // A route to a point ends in the horizontal state of the point, where
    // arriving vertically costs a bend that is cut off again below. A route to
    // a net ends in a state reached from every place the net can be met.
    const goalId =
      goal.kind === 'point' ? this.id(goal.ix, goal.iy, 0) : GOAL_ID;
    const goalIds = new Set<number>(goal.kind === 'net' ? goal.ids : []);

    const heuristic = ({ ix, iy, axis }: GridNode) => {
      if (goal.kind === 'net') {
        return Math.min(
          ...goal.boxes.map(
            ([bx0, by0, bx1, by1]) =>
              Math.max(bx0 - ix, 0, ix - bx1) + Math.max(by0 - iy, 0, iy - by1),
          ),
        );
      }
      const dx = Math.abs(ix - goal.ix);
      const dy = Math.abs(iy - goal.iy);
      // At least one bend is needed when both directions must be covered,
      // or when the remaining distance lies across the current direction.
      const needsBend =
        (dx > 0 && dy > 0) ||
        (axis === 0 && dx === 0 && dy > 0) ||
        (axis === 1 && dy === 0 && dx > 0);
      return dx + dy + (needsBend ? BEND_COST : 0);
    };

    const states = new SearchStates();
    const reach = (from: number, id: number, node: GridNode, cost: number) => {
      const slot = states.slot(id, node);
      if (states.closed[slot] || cost >= states.cost[slot]) {
        return;
      }
      states.cost[slot] = cost;
      states.parent[slot] = from;
      states.estimate[slot] = cost + (id === GOAL_ID ? 0 : heuristic(node));
      states.push(slot);
    };
    reach(-1, startId, start, 0);

    for (let current = states.pop(); current !== undefined; current = states.pop()) {
      const id = states.ids[current];
      if (id === goalId) {
        return this.path(states, current, goal);
      }
      states.closed[current] = true;

      const { ix, iy, axis } = states.nodes[current];
      const cell = this.cell(ix, iy);
      const penalty = this.penalty.get(ix, iy);
      const cost = states.cost[current];
      const onGoal = goalIds.has(id);
      // Arriving on the net is free of its wire cost; so is leaving it again.
      const price = (raw: number) =>
        onGoal ? raw - Math.min(penalty, raw - 1) : raw;

      if (onGoal) {
        reach(current, GOAL_ID, { ix: -1, iy: -1, axis: 0 }, cost + price(0));
      }
      // Bends and free ends can only be ended on, unless a route starts there.
      if (cell === VERTEX && id !== startId) {
        continue;
      }

      const enter = (nx: number, ny: number, nAxis: Axis, raw: number) => {
        const next = this.id(nx, ny, nAxis);
        if (
          (this.cell(nx, ny) === VERTEX && !goalIds.has(next)) ||
          occupied.has(this.key(nx, ny)) ||
          (reverseId !== undefined &&
            ((next === startId && id === reverseId) ||
              (next === reverseId && id === startId)))
        ) {
          return;
        }
        reach(current, next, { ix: nx, iy: ny, axis: nAxis }, cost + price(raw));
      };

      if (cell === FREE) {
        enter(ix, iy, axis === 0 ? 1 : 0, BEND_COST);
      }
      [-1, 1].forEach((step) => {
        const [nx, ny] = axis === 0 ? [ix + step, iy] : [ix, iy + step];
        if (
          nx >= x0 &&
          nx <= x1 &&
          ny >= y0 &&
          ny <= y1 &&
          this.hasState(nx, ny, axis)
        ) {
          enter(nx, ny, axis, 1 + Math.max(penalty, this.penalty.get(nx, ny)));
        }
      });
    }
    return undefined;
  }

  /** The nodes from the start of a search to its goal, reached in `slot`. */
  private path(states: SearchStates, slot: number, goal: Goal): GridNode[] {
    const nodes: GridNode[] = [];
    for (let at = slot; at >= 0; at = states.parent[at]) {
      nodes.unshift(states.nodes[at]);
    }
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

function pathCost(nodes: GridNode[]): number {
  return nodes.slice(1).reduce((cost, node, i) => {
    const previous = nodes[i];
    const bend = previous.ix === node.ix && previous.iy === node.iy;
    return cost + (bend ? BEND_COST : 1);
  }, 0);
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
