/**
 * Keeps connections attached when equipment or containers are moved or rotated.
 *
 * A connection is a section of vertices. Where it ends on equipment its end
 * vertex carries the terminal's uuid and must sit on the terminal; its other end
 * is a junction on the connectivity node's wires (or on more equipment). When
 * a change leaves a terminal vertex off its terminal, the section is routed
 * anew between its ends, around everything else and without touching other
 * wires. Where no such route exists it is routed through whatever is in the way
 * instead, so a connection is never lost to a move; those sections are reported
 * as fallbacks.
 */

import { busLine, busSections, connectionPointsAt } from './connectivity.js';
import { counterparts, within } from './grid-transform.js';
import { iedReferences } from './ied.js';
import { leaveRects, obstacleRects, windingPort } from './obstacles.js';
import { transformerWindingMeasures } from './transformer.js';
import { cleanPath } from './geometry.js';
import { ConnectionRouter } from './routing.js';
import { updateSLDAttributes } from './sld-attribute-edits.js';
import {
  attributes,
  getSLDAttributes,
  isFlipped,
  positionOf,
  rotationOf,
  setSLDAttributes,
  xmlBoolean,
} from './sld-attributes.js';
import { sldNs } from '../foundations.js';

import type { EditV2 } from '@openscd/oscd-api';
import type { Point, Rect } from './geometry.js';

/**
 * What the user is changing: moving an element (and all it contains), turning
 * equipment a quarter, mirroring a transformer, routing a wire through a point
 * running a bus bar (the `element`) along a new line from `start` to `end`,
 * moving where wires join the bus bar `element` at `from` along it to `to`, or
 * moving a junction of the connectivity node `element` from `from` to `to`.
 *
 * A moved element may also be turned or mirrored as a whole: then `image` is a
 * copy of it with the same structure, holding the geometry everything in it
 * has before the shift by `dx` and `dy`.
 */
export type LayoutChange =
  | { kind: 'move'; element: Element; dx: number; dy: number; image?: Element }
  | { kind: 'rotate'; element: Element }
  | { kind: 'flip'; element: Element }
  | { kind: 'section'; element: Element; via: Point }
  | { kind: 'bus'; element: Element; start: Point; end: Point }
  | { kind: 'busJoin'; element: Element; from: Point; to: Point }
  | { kind: 'junction'; element: Element; from: Point; to: Point };

/** Where a section meets its end: the point, the first point of a route there and the direction leaving it. */
export type Port = { point: Point; approach: Point; outward: Point };

export type End = {
  vertex: Element;
  port?: Port;
  terminal?: Element;
  /** The terminal's vertex is not where its terminal now is. */
  detached: boolean;
  /** Neither at a terminal nor joined to another wire. */
  free: boolean;
};

const STEP = 0.5;
const EPSILON = 1e-6;

const sameAs = (a: Point, b: Point) =>
  Math.abs(a[0] - b[0]) < EPSILON && Math.abs(a[1] - b[1]) < EPSILON;

const heading = (from: Point, to: Point): Point => [
  Math.sign(to[0] - from[0]),
  Math.sign(to[1] - from[1]),
];

/** The point on the half-grid just beyond `point` in the direction `outward`. */
const snapOutward = (point: Point, outward: Point): Point => {
  const axis = outward[0] !== 0 ? 0 : 1;
  const snapped: Point = [...point];
  const scaled = point[axis] / STEP;
  snapped[axis] =
    (outward[axis] > 0 ? Math.ceil(scaled - EPSILON) : Math.floor(scaled + EPSILON)) *
    STEP;
  return snapped;
};

/** A quarter turn clockwise (the way `rot` increases), in a y-down plane. */
const quarterTurn = ([x, y]: Point): Point => [-y, x];

function layoutOf(change: LayoutChange) {
  const move = change.kind === 'move' ? change : undefined;
  const images = move?.image
    ? counterparts(move.element, move.image)
    : new Map<Element, Element>();
  const shifts = (element: Element) => !!move?.element.contains(element);
  const turns = (element: Element) =>
    change.kind === 'rotate' && change.element === element;
  const flips = (element: Element) =>
    change.kind === 'flip' && change.element === element;

  /** The element whose attributes `element` will have, but for the shift. */
  const imageOf = (element: Element) =>
    (shifts(element) && images.get(element)) || element;

  const moved = move?.image ? attributes(move.element) : undefined;
  const bounds: Rect | undefined = moved && [...moved.pos, ...moved.dim];

  // The connectivity nodes of the terminals a move, turn or mirror image takes along.
  let carried: Set<string> | undefined;
  const carries = (cNode: Element) => {
    carried ??= new Set(
      Array.from(
        change.element.querySelectorAll('Terminal, NeutralPoint'),
        terminal => terminal.getAttribute('connectivityNode') ?? '',
      ),
    );
    return carried.has(cNode.getAttribute('pathName') ?? '');
  };

  return {
    /** Where `element`, or a vertex, will be. */
    position(element: Element): Point {
      const [x, y] = positionOf(imageOf(element));
      return shifts(element) ? [x + move!.dx, y + move!.dy] : [x, y];
    },
    rotation(element: Element): 0 | 1 | 2 | 3 {
      const rot = rotationOf(imageOf(element));
      return turns(element) ? (((rot + 1) % 4) as 0 | 1 | 2 | 3) : rot;
    },
    mirrored(element: Element): boolean {
      const flip = isFlipped(imageOf(element));
      return flips(element) ? !flip : flip;
    },
    turns,
    /**
     * Whether a section of `cNode` can be changed at all by a move, turn or
     * mirror image: it is moved along, or ends on a terminal that is.
     */
    touches(cNode: Element): boolean {
      return (
        (change.kind === 'move' ||
          change.kind === 'rotate' ||
          change.kind === 'flip') &&
        (change.element.contains(cNode) || carries(cNode))
      );
    },
    /** Whether a wire runs out of an element being turned or mirrored, and so has to be routed anew. */
    leaves(vertices: Element[]): boolean {
      const inside = (vertex: Element) => within(positionOf(vertex), bounds!);
      return (
        !!bounds &&
        shifts(vertices[0]) &&
        vertices.some(inside) &&
        !vertices.every(inside)
      );
    },
  };
}

type Layout = ReturnType<typeof layoutOf>;

/** Where a transformer terminal is once `layout` is applied, as drawn. */
function measuredPort(
  terminal: Element,
  transformer: Element,
  layout: Layout,
): Port | undefined {
  const winding = terminal.closest('TransformerWinding');
  if (!winding) {
    return undefined;
  }

  // Without terminals, all of the winding's terminal positions are measured.
  const windingsOf = (element: Element) =>
    Array.from(element.children).filter(c => c.tagName === 'TransformerWinding');
  const copy = transformer.cloneNode(true) as Element;
  copy.querySelectorAll('Terminal, NeutralPoint').forEach(t => t.remove());
  const attrs = attributes(transformer);
  const { center, terminals } = transformerWindingMeasures(
    windingsOf(copy)[windingsOf(transformer).indexOf(winding)],
    layout.position(transformer),
    {
      rot: layout.rotation(transformer),
      kind: attrs.kind,
      flip: layout.mirrored(transformer),
    },
    '',
  );
  const point = terminals[terminal.getAttribute('name') as 'T1'];
  return point ? windingPort(center, point) : undefined;
}

/** Where a transformer terminal would be once its transformer is mirrored. */
export function flippedTerminalPort(terminal: Element): Port | undefined {
  const transformer = terminal.closest('PowerTransformer');
  return transformer
    ? measuredPort(terminal, transformer, layoutOf({ kind: 'flip', element: transformer }))
    : undefined;
}

/** Where a terminal is with its equipment or transformer at the given `positions`, unturned. */
export function terminalPortAt(
  terminal: Element,
  positions: Map<Element, Point>,
): Port | undefined {
  const at = (element: Element): Point =>
    positions.get(element) ?? positionOf(element);
  return terminalPort(terminal, [0, 0], [0, 1], {
    position: at,
    rotation: rotationOf,
    mirrored: isFlipped,
    turns: () => false,
    touches: () => false,
    leaves: () => false,
  });
}

function terminalPort(
  terminal: Element,
  oldVertex: Point,
  oldLeg: Point,
  layout: Layout,
): Port | undefined {
  const equipment = terminal.parentElement!;

  if (equipment.tagName === 'ConductingEquipment') {
    const name = terminal.getAttribute('name');
    if (name !== 'T1' && name !== 'T2') {
      return undefined;
    }
    const [close, far] = connectionPointsAt(
      layout.position(equipment),
      layout.rotation(equipment),
    )[name];
    return { point: close, approach: far, outward: heading(close, far) };
  }

  const transformer = terminal.closest('PowerTransformer');
  if (!transformer) {
    return undefined;
  }
  const measured = measuredPort(terminal, transformer, layout);
  if (measured) {
    return measured;
  }

  // Otherwise the whole transformer drawing moves and turns rigidly about its centre.
  const pos = positionOf(transformer);
  const centre: Point = [pos[0] + 0.5, pos[1] + 0.5];
  const turned = layout.turns(transformer);
  const offset: Point = [oldVertex[0] - centre[0], oldVertex[1] - centre[1]];
  const [rx, ry] = turned ? quarterTurn(offset) : offset;
  const [x, y] = layout.position(transformer);
  const point: Point = [x + 0.5 + rx, y + 0.5 + ry];

  // Leave away from the transformer, along the direction the wire used to.
  const leg = turned ? quarterTurn(oldLeg) : oldLeg;
  const away = offset[0] * oldLeg[0] + offset[1] * oldLeg[1] >= 0 ? 1 : -1;
  const outward: Point = [leg[0] * away, leg[1] * away];
  if (outward[0] === 0 && outward[1] === 0) {
    return undefined;
  }
  return { point, approach: snapOutward(point, outward), outward };
}

function describeEnd(
  vertices: Element[],
  index: number,
  layout: Layout,
  terminalOf: (uuid: string) => Element | undefined,
  joined: (vertex: Element) => boolean,
): End {
  const vertex = vertices[index];
  const inner = vertices[index === 0 ? 1 : vertices.length - 2];
  const oldVertex = positionOf(vertex);
  const oldLeg = heading(oldVertex, positionOf(inner));

  const uuid = getSLDAttributes(vertex, 'uuid');
  const terminal = uuid ? terminalOf(uuid) : undefined;
  const vertexNow = layout.position(vertex);

  if (!terminal) {
    return {
      vertex,
      port: {
        point: vertexNow,
        approach: vertexNow,
        outward: heading(vertexNow, layout.position(inner)),
      },
      detached: false,
      free: !joined(vertex),
    };
  }

  const port = terminalPort(terminal, oldVertex, oldLeg, layout);
  return {
    vertex,
    terminal,
    port,
    detached: !port || !sameAs(vertexNow, port.point),
    free: false,
  };
}

/**
 * A section of the connectivity node `cNode`. How its ends are held under a
 * layout is only worked out when asked for, as that takes a while and most
 * sections are not affected by a change.
 */
class Wire {
  private described = false;

  private held?: [End, End];

  constructor(
    readonly cNode: Element,
    readonly section: Element,
    readonly vertices: Element[],
    private readonly describe: (wire: Wire) => [End, End],
  ) {}

  /** The ends, when the section has two. */
  get ends(): [End, End] | undefined {
    if (!this.described) {
      this.described = true;
      this.held =
        this.vertices.length > 1 ? this.describe(this) : undefined;
    }
    return this.held;
  }
}

/**
 * Finds the terminals connected to a connectivity node, by uuid. The uuid
 * alone is not enough: bays copied by other tools keep the uuids of their
 * terminals, so the same uuid can occur in several bays. The terminals are
 * grouped by node the first time any are asked for, and their uuids are only
 * read for the nodes asked for.
 */
function terminalIndex(
  substation: Element,
): (cNode: Element) => Map<string, Element> {
  let byNode: Map<string, Element[]> | undefined;
  const byUuid = new Map<Element, Map<string, Element>>();
  return (cNode) => {
    let terminals = byUuid.get(cNode);
    if (terminals) {
      return terminals;
    }
    if (!byNode) {
      const grouped = new Map<string, Element[]>();
      substation.querySelectorAll('Terminal, NeutralPoint').forEach((terminal) => {
        const node = terminal.getAttribute('connectivityNode');
        if (node) {
          const terminals = grouped.get(node);
          if (terminals) {
            terminals.push(terminal);
          } else {
            grouped.set(node, [terminal]);
          }
        }
      });
      byNode = grouped;
    }
    terminals = new Map<string, Element>();
    (byNode.get(cNode.getAttribute('pathName') ?? '') ?? []).forEach(
      (terminal) => {
        const uuid = getSLDAttributes(terminal, 'uuid');
        if (uuid) {
          terminals!.set(uuid, terminal);
        }
      },
    );
    byUuid.set(cNode, terminals);
    return terminals;
  };
}

/**
 * The sections of a substation, of the connectivity nodes that pass `only`,
 * with the ends they have under `layout`.
 */
function collectWires(
  substation: Element,
  layout: Layout,
  only: (cNode: Element) => boolean = () => true,
): Wire[] {
  const terminalsOf = terminalIndex(substation);
  return Array.from(substation.querySelectorAll('ConnectivityNode')).filter(only).flatMap(
    (cNode) => {
      const sections = Array.from(
        cNode.getElementsByTagNameNS(sldNs, 'Section'),
      );
      const verticesOf = (section: Element) =>
        Array.from(section.getElementsByTagNameNS(sldNs, 'Vertex'));

      // Worked out for the first section of the node whose ends are described.
      let sectionsAt: Map<string, Set<Element>> | undefined;
      const key = (vertex: Element) => positionOf(vertex).join(',');
      const describe = (wire: Wire): [End, End] => {
        const terminals = terminalsOf(cNode);
        if (!sectionsAt) {
          const at = new Map<string, Set<Element>>();
          sections.forEach(section =>
            verticesOf(section).forEach((vertex) => {
              const here = at.get(key(vertex)) ?? new Set<Element>();
              at.set(key(vertex), here.add(section));
            }),
          );
          sectionsAt = at;
        }
        const joined = (vertex: Element) =>
          Array.from(sectionsAt!.get(key(vertex)) ?? []).some(
            other => other !== wire.section,
          );
        const { vertices } = wire;
        return [0, vertices.length - 1].map(index =>
          describeEnd(
            vertices,
            index,
            layout,
            uuid => terminals.get(uuid),
            joined,
          ),
        ) as [End, End];
      };

      return sections.map(
        section => new Wire(cNode, section, verticesOf(section), describe),
      );
    },
  );
}

/** How the ends of `section` are held; a free end is held by nothing. */
export function sectionEnds(section: Element): [End, End] | undefined {
  const substation = section.closest('Substation');
  return substation
    ? collectWires(
      substation,
      layoutOf({ kind: 'section', element: section, via: [0, 0] }),
      cNode => cNode.contains(section),
    ).find(wire => wire.section === section)?.ends
    : undefined;
}

/**
 * A route from one end of a section to the other. A `tight` router may turn on
 * an equipment border, so a route then ends on the border instead of in front
 * of it.
 */
function connect(
  router: ConnectionRouter,
  cNode: Element,
  from: End,
  to: End,
  tight: boolean,
  clear: (end: End, point: Point, outward: Point) => Point,
): Point[] | undefined {
  const { port: start } = from;
  const { port: end } = to;
  if (!start || !end) {
    return undefined;
  }
  const origin = clear(from, start.approach, start.outward);

  // A terminal reaches a junction on a wire like any other connection to it,
  // from whichever side is free.
  const viaVertex =
    from.terminal && !to.terminal
      ? router.routeToVertex(origin, start.outward, cNode, end.point)
      : undefined;
  if (viaVertex) {
    const points = [start.point, ...viaVertex];
    cleanPath(points);
    return points;
  }

  const route = router.route(
    origin,
    start.outward,
    tight && to.terminal
      ? end.approach
      : clear(to, stubOf(end), end.outward),
    [],
    inward(end),
  );
  if (!route) {
    return undefined;
  }
  const points = [start.point, ...route, end.approach, end.point];
  cleanPath(points);
  return points;
}

/** The first free point in front of a port. */
const stubOf = ({ approach, outward }: Port): Point => [
  approach[0] + outward[0] * STEP,
  approach[1] + outward[1] * STEP,
];

/** The direction a route arrives at a port in to carry straight on into it. */
const inward = ({ outward }: Port): Point => [-outward[0], -outward[1]];

/** The direction a route arrives in, or `otherwise` when it is a single point. */
const arrival = (route: Point[], otherwise: Point): Point =>
  route.length > 1
    ? heading(route[route.length - 2], route[route.length - 1])
    : otherwise;

/** The route from one end of a section to the other that passes through `via`. */
function connectVia(
  router: ConnectionRouter,
  cNode: Element,
  from: End,
  to: End,
  via: Point,
  tight: boolean,
  clear: (end: End, point: Point, outward: Point) => Point,
): Point[] | undefined {
  const { port: start } = from;
  const { port: end } = to;
  if (!start || !end) {
    return undefined;
  }

  const origin = from.terminal
    ? clear(from, start.approach, start.outward)
    : start.point;
  const first = router.route(origin, start.outward, via);
  if (!first) {
    return undefined;
  }
  const own: Point[] = [start.point, ...first];
  const turned = arrival(first, start.outward);
  const last = to.terminal
    ? router.route(
      via,
      turned,
      tight ? end.approach : clear(to, stubOf(end), end.outward),
      own,
      inward(end),
    )
    : router.routeToVertex(via, turned, cNode, end.point, own);
  if (!last) {
    return undefined;
  }
  const points = [
    start.point,
    ...first,
    ...last,
    ...(to.terminal ? [end.approach, end.point] : []),
  ];
  cleanPath(points);
  return points;
}

/** A route through `via` that goes through whatever is in the way when it has to. */
function connectThroughVia(
  soft: ConnectionRouter,
  start: Port,
  end: Port,
  via: Point,
): Point[] {
  const elbow = (from: Point, outward: Point, to: Point): Point[] => [
    from,
    outward[0] !== 0 ? [to[0], from[1]] : [from[0], to[1]],
    to,
  ];
  const routed = soft.route(start.point, start.outward, via);
  const first = routed
    ? [start.point, ...routed]
    : elbow(start.point, start.outward, via);
  const turned = arrival(first, start.outward);
  const last =
    soft.route(via, turned, stubOf(end), [], inward(end)) ??
    elbow(via, turned, stubOf(end));
  const points = [...first, ...last, end.approach, end.point];
  cleanPath(points);
  return points;
}

/** A route that goes through whatever is in the way when it has to. */
function connectThrough(soft: ConnectionRouter, start: Port, end: Port): Point[] {
  const route = soft.route(start.point, start.outward, stubOf(end), [], inward(end));
  const points = route
    ? [start.point, ...route, end.approach, end.point]
    : directPath(start, end);
  cleanPath(points);
  return points;
}

/** An elbow between the two ports' stubs; it ignores everything else. */
function directPath(start: Port, end: Port): Point[] {
  const [sx, sy] = stubOf(start);
  const [ex, ey] = stubOf(end);
  const corner: Point = start.outward[0] !== 0 ? [ex, sy] : [sx, ey];
  return [
    start.point,
    start.approach,
    [sx, sy],
    corner,
    [ex, ey],
    end.approach,
    end.point,
  ];
}

/** A section's new geometry. A `fallback` runs through other elements. */
export type PlannedRoute = {
  section: Element;
  cNode: Element;
  points: Point[];
  fallback: boolean;
  vertices: Element[];
  ends: [End, End];
};

/** Compares a section's geometry, e.g. to tell whether it has changed since it was planned. */
export function pointsSignature(points: Point[]): string {
  return points.map(([x, y]) => `${x},${y}`).join(' ');
}

export function sectionSignature(section: Element): string {
  return pointsSignature(
    Array.from(section.getElementsByTagNameNS(sldNs, 'Vertex')).map(
      vertex => positionOf(vertex),
    ),
  );
}

/** Whether two routes run along each other over more than a point. */
function runAlong(a: Point[], b: Point[]): boolean {
  const legs = (points: Point[]) =>
    points.slice(1).map((end, i): [Point, Point] => [points[i], end]);
  return legs(a).some(([p, q]) =>
    legs(b).some(([r, t]) =>
      ([0, 1] as const).some((axis) => {
        const across = 1 - axis;
        return (
          [q, r, t].every(point => point[across] === p[across]) &&
          Math.max(Math.min(p[axis], q[axis]), Math.min(r[axis], t[axis])) <
            Math.min(Math.max(p[axis], q[axis]), Math.max(r[axis], t[axis]))
        );
      }),
    ),
  );
}

/** A section that runs through other elements, with the geometry it has. */
export type FlaggedSection = Pick<PlannedRoute, 'section' | 'points'>;

/** Sections not in `skip` that `change` leaves running through equipment, one of them having moved. */
export function overlappedSections(
  doc: XMLDocument,
  change: LayoutChange,
  skip: Set<Element>,
): FlaggedSection[] {
  const substation = changedSubstation(doc, change);
  if (!substation) {
    return [];
  }
  const layout = layoutOf(change);
  const moves = (element: Element) =>
    change.kind === 'move' && change.element.contains(element);

  const boxes = [
    ...Array.from(
      substation.querySelectorAll('ConductingEquipment, PowerTransformer'),
    ),
    ...iedReferences(substation),
  ].flatMap(element =>
    obstacleRects(element, layout.position(element)).map(rect => ({
      element,
      moved: moves(element),
      rect,
    })),
  );
  // A section that stays where it is can only run through what moved.
  const movedBoxes = boxes.filter(({ moved }) => moved);
  const terminalsAt = terminalIndex(substation);
  const crosses = (points: Point[], [x, y, w, h]: Rect) =>
    points.slice(1).some((end, i) => {
      const start = points[i];
      return (
        Math.max(start[0], end[0]) > x &&
        Math.min(start[0], end[0]) < x + w &&
        Math.max(start[1], end[1]) > y &&
        Math.min(start[1], end[1]) < y + h
      );
    });

  return Array.from(substation.querySelectorAll('ConnectivityNode'))
    .flatMap(cNode =>
      Array.from(cNode.getElementsByTagNameNS(sldNs, 'Section')).map(
        section => ({ cNode, section }),
      ),
    )
    .filter(({ section }) => !skip.has(section))
    .flatMap(({ cNode, section }): FlaggedSection[] => {
      const candidates = moves(section) ? boxes : movedBoxes;
      if (!candidates.length) {
        return [];
      }
      const vertices = Array.from(
        section.getElementsByTagNameNS(sldNs, 'Vertex'),
      );
      const points = vertices.map(vertex => layout.position(vertex));
      const crossed = candidates.filter(({ rect }) => crosses(points, rect));
      if (!crossed.length) {
        return [];
      }
      const attached = new Set(
        vertices.map((vertex) => {
          const uuid = getSLDAttributes(vertex, 'uuid');
          return uuid
            ? terminalsAt(cNode)
              .get(uuid)
              ?.closest('ConductingEquipment, PowerTransformer')
            : undefined;
        }),
      );
      const through = crossed.some(({ element }) => !attached.has(element));
      return through ? [{ section, points }] : [];
    });
}

type Segment = [Point, Point];

/** Whether `point` lies on or between the ends of an axis-aligned segment. */
const alongSegment = ([x, y]: Point, [[x0, y0], [x1, y1]]: Segment) =>
  x >= Math.min(x0, x1) - EPSILON &&
  x <= Math.max(x0, x1) + EPSILON &&
  y >= Math.min(y0, y1) - EPSILON &&
  y <= Math.max(y0, y1) + EPSILON;

/** A section joining a bus bar at the end `join` of its vertices. */
type BusFeeder = { wire: Wire; join: 0 | 1 };

type BusPlan = {
  net: Element;
  /** The sections of the bus bar as they are. */
  old: Wire[];
  /** Where the bus bar will run. */
  line: Segment;
  /** The sections that no longer meet it the way they should. */
  moving: BusFeeder[];
  /** Where along the line they are all to join it, if that is given. */
  at?: number;
};

/**
 * The sections that join a bus bar and must be routed to it anew when it runs
 * along `line` instead: those joining it where it will not be any more, or
 * running along it where they would now overlap it.
 */
function busFeeders(
  wires: Wire[],
  bay: Element,
  line: Segment,
): BusPlan | undefined {
  const net = busSections(bay)[0]?.closest('ConnectivityNode');
  if (!net) {
    return undefined;
  }
  const isBus = (wire: Wire) =>
    xmlBoolean(getSLDAttributes(wire.section, 'bus'));
  const inNet = wires.filter(wire => wire.cNode === net);
  const old = inNet.filter(isBus);
  const busPoints = old.flatMap(wire =>
    wire.vertices.map(vertex => positionOf(vertex)),
  );
  const previous: Segment = [
    [
      Math.min(...busPoints.map(([x]) => x)),
      Math.min(...busPoints.map(([, y]) => y)),
    ],
    [
      Math.max(...busPoints.map(([x]) => x)),
      Math.max(...busPoints.map(([, y]) => y)),
    ],
  ];
  const axis = line[0][1] === line[1][1] ? 0 : 1;

  const moving = inNet
    .filter(wire => !isBus(wire) && wire.ends)
    .flatMap((wire): BusFeeder[] => {
      const ends = wire.ends!;
      const last = wire.vertices.length - 1;
      const positions = [0, last].map(i => positionOf(wire.vertices[i]));
      const joins = ([0, 1] as const).filter(
        i => !ends[i].terminal && alongSegment(positions[i], previous),
      );
      if (joins.length !== 1) {
        return [];
      }
      const [join] = joins;
      const far = ends[1 - join];
      if (!far.port || far.detached) {
        return [];
      }
      const inner = positionOf(wire.vertices[join === 0 ? 1 : last - 1]);
      const leg = heading(positions[join], inner);
      const stays = alongSegment(positions[join], line) && leg[axis] === 0;
      return stays ? [] : [{ wire, join }];
    });
  return { net, old, line, moving };
}

/**
 * The sections that join the bus bar `bay` at `from`, to be routed to join it
 * at `to` instead, further along it. Only plain wires can be moved, where no
 * terminal is attached, and only between the ends of the bus bar.
 */
function busJoinFeeders(
  wires: Wire[],
  bay: Element,
  from: Point,
  to: Point,
): BusPlan | undefined {
  const net = busSections(bay)[0]?.closest('ConnectivityNode');
  const line = busLine(bay);
  if (!net || !line || sameAs(from, to)) {
    return undefined;
  }
  const axis = line[0][1] === line[1][1] ? 0 : 1;
  const inside = (point: Point) =>
    alongSegment(point, line) &&
    point[axis] > line[0][axis] + EPSILON &&
    point[axis] < line[1][axis] - EPSILON;
  if (!inside(from) || !inside(to)) {
    return undefined;
  }
  const isBus = (wire: Wire) =>
    xmlBoolean(getSLDAttributes(wire.section, 'bus'));
  const inNet = wires.filter(wire => wire.cNode === net);
  const moving = inNet
    .filter(wire => !isBus(wire) && wire.ends)
    .flatMap(wire =>
      ([0, 1] as const)
        .filter((join) => {
          const [near, far] = [wire.ends![join], wire.ends![1 - join]];
          return (
            !near.terminal &&
            sameAs(positionOf(near.vertex), from) &&
            !!far.port &&
            !far.detached
          );
        })
        .map(join => ({ wire, join })),
    );
  return moving.length
    ? { net, old: inNet.filter(isBus), line, moving, at: to[axis] }
    : undefined;
}

/**
 * Where the sections in `wires` of the net of a bus bar meet the inside of its
 * new line, and which sides of it (-1 or 1) they come from.
 */
function busJoins({ net, line }: BusPlan, wires: Wire[]): Map<number, Set<number>> {
  const [start, end] = line;
  const axis = start[1] === end[1] ? 0 : 1;
  const across = 1 - axis;
  const joins = new Map<number, Set<number>>();
  wires
    .filter(
      wire =>
        wire.cNode === net && !xmlBoolean(getSLDAttributes(wire.section, 'bus')),
    )
    .forEach(({ vertices }) => {
      const points = vertices.map(vertex => positionOf(vertex));
      points.forEach((point, i) => {
        if (
          !alongSegment(point, line) ||
          point[axis] <= start[axis] + EPSILON ||
          point[axis] >= end[axis] - EPSILON
        ) {
          return;
        }
        const from = joins.get(point[axis]) ?? new Set<number>();
        [points[i - 1], points[i + 1]]
          .filter(next => next)
          .forEach((next) => {
            const side = Math.sign(next[across] - point[across]);
            (side ? [side] : [-1, 1]).forEach(s => from.add(s));
          });
        joins.set(point[axis], from);
      });
    });
  return joins;
}

/**
 * Routes each section of `bus.moving` from its far end to the bus bar,
 * arriving straight on. A section joins where it is told to (`bus.at`), or
 * else where its far end lies along the bus bar when it can, and otherwise at
 * the nearest place not already joined, so that several of them spread out
 * along its length.
 */
function planBus({
  bus,
  routers: [strict, tight],
  soft,
  reserve,
  clear,
  kept,
}: {
  bus: BusPlan;
  routers: [ConnectionRouter, ConnectionRouter];
  soft: () => ConnectionRouter;
  reserve: (points: Point[]) => () => void;
  clear: (end: End, point: Point, outward: Point) => Point;
  kept: Wire[];
}): PlannedRoute[] {
  const {
    net,
    line: [start, end],
    moving,
  } = bus;
  const axis = start[1] === end[1] ? 0 : 1;
  const pointAt = (t: number): Point =>
    axis === 0 ? [t, start[1]] : [start[0], t];

  const across = 1 - axis;
  const sideOf = (point: Point) => Math.sign(point[across] - start[across]);

  // Joining where another feeder joins from the other side is as good as anywhere.
  const sides = busJoins(bus, kept);
  const cuts = new Set(sides.keys());
  const slots: number[] = [];
  for (
    let i = Math.round(start[axis] / STEP) + 1;
    i < Math.round(end[axis] / STEP);
    i += 1
  ) {
    slots.push(i * STEP);
  }
  const open = (t: number, side: number) =>
    !sides.get(t)?.has(side) && !(side === 0 && sides.has(t));
  const centred = (t: number) =>
    Math.abs(t - start[axis] - Math.round(t - start[axis])) < EPSILON;

  const projection = ({ wire, join }: BusFeeder) =>
    wire.ends![1 - join].port!.point[axis];
  const order = [...moving].sort((a, b) => projection(a) - projection(b));
  const guards = order.map(({ wire, join }) =>
    reserve([stubOf(wire.ends![1 - join].port!)]),
  );

  return order.map((feeder, index): PlannedRoute => {
    guards[index]();
    const { wire, join } = feeder;
    const far = wire.ends![1 - join];
    const port = far.port!;
    const target = projection(feeder);
    const nearest =
      bus.at !== undefined
        ? [bus.at]
        : slots
          .filter(t => open(t, sideOf(port.point)))
          .map(t => ({
            t,
            cost: Math.abs(t - target) + (centred(t) ? 0 : 0.3),
          }))
          .sort((a, b) => a.cost - b.cost)
          .map(({ t }) => t);
    const origin = clear(far, port.approach, port.outward);
    const routeTo = (router: ConnectionRouter, slot: number) =>
      cuts.has(slot)
        ? router.routeToVertex(origin, port.outward, net, pointAt(slot))
        : router.routeToBus(origin, port.outward, net, pointAt(slot));
    const arrivalSide = (route: Point[]) =>
      sideOf(route.length > 1 ? route[route.length - 2] : origin);

    // The simplest of the clean routes to the best few places wins.
    const routesVia = (router: ConnectionRouter) =>
      nearest.slice(0, 6).flatMap((candidate) => {
        const route = routeTo(router, candidate);
        return route && open(candidate, arrivalSide(route))
          ? [
            {
              route,
              slot: candidate,
              score:
                  route
                    .slice(1)
                    .reduce(
                      (sum, [x, y], i) =>
                        sum + Math.abs(x - route[i][0]) + Math.abs(y - route[i][1]),
                      0,
                    ) +
                  2 * (route.length - 2) +
                  Math.abs(candidate - target) / 2,
            },
          ]
          : [];
      });
    const strictRoutes = routesVia(strict);
    const [found] = (strictRoutes.length ? strictRoutes : routesVia(tight)).sort(
      (a, b) => a.score - b.score,
    );

    // Through whatever is in the way, at the best place, when there is no clean route.
    const slot = found?.slot ?? nearest[0];
    const at = slot === undefined ? end : pointAt(slot);
    const routed =
      found?.route ??
      (slot === undefined ? undefined : routeTo(soft(), slot));
    const corner: Point =
      port.outward[0] !== 0
        ? [at[0], port.approach[1]]
        : [port.approach[0], at[1]];
    const points: Point[] = routed
      ? [port.point, ...routed]
      : [port.point, port.approach, corner, at];
    cleanPath(points);
    const [before] = points.slice(-2);
    const side = sideOf(before);
    if (slot !== undefined) {
      sides.set(slot, (sides.get(slot) ?? new Set<number>()).add(side));
    }
    // The bus bar itself stays free, so that another feeder can join right opposite.
    const last: Point = [...at];
    last[across] += side * STEP;
    reserve([...points.slice(0, -1), last]);

    return {
      section: wire.section,
      cNode: wire.cNode,
      vertices: wire.vertices,
      ends: wire.ends!.map((end2, i) =>
        i === join ? { ...end2, detached: true } : end2,
      ) as [End, End],
      points: join === 0 ? [...points].reverse() : points,
      fallback: !found,
    };
  });
}

/** A section ending at a junction that is being moved; `join` is the index of that end. */
type JunctionWire = { wire: Wire; join: 0 | 1 };

/**
 * The sections of `cNode` that meet at the junction at `at`, or nothing when
 * there is no junction of plain wires there.
 */
function junctionWires(
  wires: Wire[],
  cNode: Element,
  at: Point,
): JunctionWire[] | undefined {
  const meeting = wires
    .filter(wire => wire.cNode === cNode && wire.ends)
    .flatMap((wire): JunctionWire[] =>
      ([0, 1] as const)
        .filter(i => !wire.ends![i].terminal && sameAs(positionOf(wire.ends![i].vertex), at))
        .map(join => ({ wire, join })),
    );
  const touching = wires.filter(
    wire =>
      wire.cNode === cNode &&
      wire.vertices.some(vertex => sameAs(positionOf(vertex), at)),
  );
  return meeting.length >= 3 &&
    touching.length === meeting.length &&
    touching.every(wire => !xmlBoolean(getSLDAttributes(wire.section, 'bus'))) &&
    meeting.every(({ wire, join }) => wire.ends![1 - join].port)
    ? meeting
    : undefined;
}

/**
 * Routes each section meeting at a junction from its other end to the new
 * place `to` of the junction, each arriving there from another side.
 */
function planJunction({
  wires,
  to,
  routers,
  soft,
  reserve,
  clear,
}: {
  wires: JunctionWire[];
  to: Point;
  routers: [ConnectionRouter, ConnectionRouter];
  soft: () => ConnectionRouter;
  reserve: (points: Point[]) => () => void;
  clear: (end: End, point: Point, outward: Point) => Point;
}): PlannedRoute[] {
  const farOf = ({ wire, join }: JunctionWire) => wire.ends![1 - join];
  const order = [...wires].sort((a, b) => {
    const distance = (j: JunctionWire) => {
      const [x, y] = farOf(j).port!.point;
      return Math.abs(x - to[0]) + Math.abs(y - to[1]);
    };
    return distance(a) - distance(b);
  });
  const guards = order.map(j =>
    farOf(j).terminal ? reserve([stubOf(farOf(j).port!)]) : () => {},
  );

  return order.map((j, index): PlannedRoute => {
    guards[index]();
    const { wire, join } = j;
    const far = farOf(j);
    const port = far.port!;
    const [origin, heading]: [Point, Point] = far.terminal
      ? [clear(far, port.approach, port.outward), port.outward]
      : [port.point, [0, 0]];
    const found = routers
      .map(router => router.route(origin, heading, to))
      .find(route => route);
    const route = found ?? soft().route(origin, heading, to);
    const points: Point[] = route
      ? [port.point, ...route]
      : [port.point, port.approach, [to[0], port.approach[1]], to];
    cleanPath(points);
    // The junction itself stays free for the others to arrive at.
    const [before] = points.slice(-2);
    const last: Point = [
      to[0] + Math.sign(before[0] - to[0]) * STEP,
      to[1] + Math.sign(before[1] - to[1]) * STEP,
    ];
    reserve([...points.slice(0, -1), last]);

    return {
      section: wire.section,
      cNode: wire.cNode,
      vertices: wire.vertices,
      ends: wire.ends!.map((end, i) =>
        i === join ? { ...end, detached: true } : end,
      ) as [End, End],
      points: join === 0 ? [...points].reverse() : points,
      fallback: !found,
    };
  });
}

/**
 * The substation `change` happens in, when there are sections in it that the
 * change may leave off their terminals.
 */
function changedSubstation(
  doc: XMLDocument,
  change: LayoutChange,
): Element | undefined {
  const substation = change.element.closest('Substation');
  return substation &&
    change.element.getRootNode() === doc &&
    change.element.localName !== 'Vertex'
    ? substation
    : undefined;
}

/**
 * Whether `wire` no longer ends where its terminals will be, or runs out of
 * an element being turned or mirrored, while both its ends are known. Only
 * the sections the change touches can be left off: one that was off its
 * terminal already stays as it is.
 */
const leftOff = (layout: Layout) => (wire: Wire) =>
  layout.touches(wire.cNode) &&
  (!!wire.ends?.some(end => end.detached) || layout.leaves(wire.vertices)) &&
  !!wire.ends?.every(end => end.port);

/**
 * The sections a move, turn or mirror image leaves off their terminals, each
 * as a straight line between where its ends will be. This is a quick stand-in
 * for the routes of {@link planReroutes} while the change is under way.
 */
export function straightReroutes(
  doc: XMLDocument,
  change: LayoutChange,
): PlannedRoute[] {
  const substation = changedSubstation(doc, change);
  if (!substation) {
    return [];
  }
  const layout = layoutOf(change);
  return collectWires(substation, layout, layout.touches)
    .filter(leftOff(layout))
    .map(({ cNode, section, vertices, ends }) => ({
      section,
      cNode,
      vertices,
      ends: ends!,
      points: ends!.map(end => end.port!.point),
      fallback: false,
    }));
}

/**
 * Where the sections left off their terminals by `change` would run
 * afterwards. Nothing is changed in the document.
 */
export function planReroutes(
  doc: XMLDocument,
  change: LayoutChange,
): PlannedRoute[] {
  const substation = changedSubstation(doc, change);
  if (!substation) {
    return [];
  }
  const layout = layoutOf(change);
  const wires = collectWires(substation, layout);

  const bus =
    change.kind === 'bus'
      ? busFeeders(wires, change.element, [change.start, change.end])
      : change.kind === 'busJoin'
        ? busJoinFeeders(wires, change.element, change.from, change.to)
        : undefined;
  const junction =
    change.kind === 'junction'
      ? junctionWires(wires, change.element, change.from)
      : undefined;
  const affected = bus
    ? bus.moving.map(({ wire }) => wire)
    : junction
      ? junction.map(({ wire }) => wire)
      : change.kind === 'section'
        ? wires.filter(
          wire =>
            wire.section === change.element &&
          !xmlBoolean(getSLDAttributes(wire.section, 'bus')) &&
          wire.ends?.every(end => end.port && !end.free),
        )
        : wires.filter(leftOff(layout));
  if (!affected.length) {
    return [];
  }

  const unchanged = wires.filter(
    wire => !affected.includes(wire) && !bus?.old.includes(wire),
  );
  const obstacles = [
    ...Array.from(
      substation.querySelectorAll('ConductingEquipment, PowerTransformer'),
    ),
    ...iedReferences(substation),
  ].flatMap(element =>
    obstacleRects(element, layout.position(element), layout.rotation(element)),
  );
  /** Moves a port's point out of the areas of the transformer it belongs to. */
  const clearOfOwn = (end: End, point: Point, outward: Point): Point => {
    const transformer = end.terminal?.closest('PowerTransformer');
    return transformer
      ? leaveRects(
        point,
        outward,
        obstacleRects(
          transformer,
          layout.position(transformer),
          layout.rotation(transformer),
        ),
      )
      : point;
  };
  const {
    dim: [width, height],
  } = attributes(substation);
  const existing = unchanged.map(({ cNode, section, vertices }) => {
    const points = vertices.map(vertex => layout.position(vertex));
    return {
      net: cNode,
      bus: xmlBoolean(getSLDAttributes(section, 'bus')),
      points,
      terminals: points.filter((_, i) =>
        getSLDAttributes(vertices[i], 'uuid'),
      ),
    };
  });
  if (bus) {
    // Cut where feeders join, so that others can join right opposite them.
    const [start, end] = bus.line;
    const axis = start[1] === end[1] ? 0 : 1;
    const stops = [
      start[axis],
      ...[...busJoins(bus, unchanged).keys()].sort((a, b) => a - b),
      end[axis],
    ].map((t): Point => (axis === 0 ? [t, start[1]] : [start[0], t]));
    stops.slice(1).forEach((stop, i) =>
      existing.push({
        net: bus.net,
        bus: true,
        points: [stops[i], stop],
        terminals: [],
      }),
    );
  }
  const router = new ConnectionRouter(width, height, obstacles, existing);
  const tightRouter = new ConnectionRouter(
    width,
    height,
    obstacles,
    existing,
    'tight',
  );
  let softRouter: ConnectionRouter | undefined;
  const soft = () => {
    softRouter ??= new ConnectionRouter(
      width,
      height,
      obstacles,
      existing,
      'soft',
    );
    return softRouter;
  };
  const through = (start: Port, end: Port) =>
    change.kind === 'section'
      ? connectThroughVia(soft(), start, end, change.via)
      : connectThrough(soft(), start, end);
  const reserve = (points: Point[]) => {
    const releases = [router.reserve(points), tightRouter.reserve(points)];
    return () => releases.forEach(release => release());
  };

  if (junction && change.kind === 'junction') {
    return planJunction({
      wires: junction,
      to: change.to,
      routers: [router, tightRouter],
      soft,
      reserve,
      clear: clearOfOwn,
    });
  }

  if (bus) {
    return planBus({
      bus,
      routers: [router, tightRouter],
      soft,
      reserve,
      clear: clearOfOwn,
      kept: unchanged,
    });
  }

  /** Plans every wire of a group in order; routes that keep clear reserve their way. */
  const planGroup = (group: Wire[]) => {
    const releases: (() => void)[] = [];

    // The access to every end is kept free until its own section is routed.
    const access = group.map(({ ends }) =>
      ends!.map(({ port }) => reserve([stubOf(port!)])),
    );

    const routes = group.map(
      ({ cNode, section, vertices, ends }, index): PlannedRoute => {
        access[index].forEach(release => release());
        const [first, last] = ends!;

        // Turning on an equipment border is only for when there is no room
        // to leave straight.
        let points: Point[] | undefined;
        [
          [router, false],
          [tightRouter, true],
        ].some(([candidate, tight]) =>
          [
            [first, last],
            [last, first],
          ].some(([from, to], attempt) => {
            const found =
              change.kind === 'section'
                ? connectVia(
                  candidate as ConnectionRouter,
                  cNode,
                  from,
                  to,
                  change.via,
                  tight as boolean,
                  clearOfOwn,
                )
                : connect(
                  candidate as ConnectionRouter,
                  cNode,
                  from,
                  to,
                  tight as boolean,
                  clearOfOwn,
                );
            if (found) {
              points = attempt === 0 ? found : found.reverse();
            }
            return !!found;
          }),
        );
        if (points) {
          releases.push(reserve(points));
        }
        return {
          section,
          cNode,
          vertices,
          ends: ends!,
          points: points ?? through(first.port!, last.port!),
          fallback: !points,
        };
      },
    );

    access.flat().forEach(release => release());
    return {
      routes,
      fallbacks: routes.filter(route => route.fallback).length,
      release: () => releases.forEach(release => release()),
    };
  };

  const plans = Array.from(new Set(affected.map(wire => wire.cNode))).flatMap(
    (cNode) => {
      const group = affected.filter(wire => wire.cNode === cNode);

      // The access to ends of other connections stays free while this one is routed.
      const guards = affected
        .filter(wire => !group.includes(wire))
        .flatMap(({ ends }) => ends!.map(({ port }) => reserve([stubOf(port!)])));
      let plan = planGroup(group);

      // Sections that meet are routed one after the other, so the order can
      // decide whether each of them finds room.
      if (plan.fallbacks && group.length > 1) {
        const forward = plan.fallbacks;
        plan.release();
        const reverse = planGroup([...group].reverse());
        reverse.release();
        plan = planGroup(reverse.fallbacks < forward ? [...group].reverse() : group);
      }
      guards.forEach(release => release());
      return plan.routes;
    },
  );

  // A route that runs along one going through other elements is just as
  // ambiguous, whichever of them was planned first.
  let spreading = true;
  while (spreading) {
    spreading = false;
    plans.forEach((route) => {
      if (
        !route.fallback &&
        plans.some(
          other => other.fallback && runAlong(route.points, other.points),
        )
      ) {
        route.fallback = true;
        spreading = true;
      }
    });
  }
  return plans;
}

/**
 * Edits that keep every connection attached after `change`, rerouting the
 * sections whose terminals are no longer where their wires end. Sections that
 * had to run through other elements, or that the change leaves running through
 * equipment, are added to `fallbacks`.
 */
export function rerouteEdits(
  doc: XMLDocument,
  change: LayoutChange,
  nsp: string,
  fallbacks: FlaggedSection[] = [],
): EditV2[] {
  const routes = planReroutes(doc, change);
  fallbacks.push(
    ...overlappedSections(doc, change, new Set(routes.map(r => r.section))),
  );
  return routeEdits(doc, routes, nsp, fallbacks);
}

/** Edits that give the sections of `routes` their planned geometry; the fallbacks among them are added to `fallbacks`. */
export function routeEdits(
  doc: XMLDocument,
  routes: PlannedRoute[],
  nsp: string,
  fallbacks: FlaggedSection[] = [],
): EditV2[] {
  return routes.flatMap((route) => {
    const { section, vertices, ends, points } = route;
    if (route.fallback) {
      fallbacks.push(route);
    }

    const edits: EditV2[] = [];
    ends.forEach((end, i) => {
      if (end.detached) {
        const [x, y] = points[i === 0 ? 0 : points.length - 1];
        edits.push(
          updateSLDAttributes(end.vertex, nsp, {
            x: x.toString(),
            y: y.toString(),
          }),
        );
      }
    });
    vertices.slice(1, -1).forEach(vertex => edits.push({ node: vertex }));
    points.slice(1, -1).forEach(([x, y]) => {
      const vertex = doc.createElementNS(sldNs, `${nsp}:Vertex`);
      setSLDAttributes(vertex, nsp, { x: x.toString(), y: y.toString() });
      edits.push({
        parent: section,
        node: vertex,
        reference: vertices[vertices.length - 1],
      });
    });
    return edits;
  });
}
