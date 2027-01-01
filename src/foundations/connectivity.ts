import { privType, sldNs } from '../foundations.js';
import { attributes, getSLDAttributes, setSLDAttributes } from './sld-attributes.js';

import type { Point } from './geometry.js';
import type { Terminal } from './interaction-mode.js';

/** The SLD sections in the layout privates inside `element`. */
function sections(element: Element): Element[] {
  return Array.from(element.getElementsByTagNameNS(sldNs, 'Section')).filter(
    (section) => {
      const parent = section.parentElement;
      return (
        parent !== element &&
        parent?.localName === 'Private' &&
        parent.getAttribute('type') === privType
      );
    },
  );
}

const isBusSection = (section: Element) =>
  getSLDAttributes(section, 'bus') === 'true';

/** Returns the SLD sections in an element that are marked as busbar geometry. */
export function busSections(element: Element): Element[] {
  return sections(element).filter(isBusSection);
}

/** Checks whether a Bay element is represented as an SLD busbar. */
export function isBusBar(element: Element) {
  return element.tagName === 'Bay' && sections(element).some(isBusSection);
}

/**
 * The ends of the straight line the bus bar of `bay` runs along, the top or
 * left one first, unless its sections do not run along one straight line.
 */
export function busLine(bay: Element): [Point, Point] | undefined {
  const points = busSections(bay).flatMap(section =>
    Array.from(section.getElementsByTagNameNS(sldNs, 'Vertex')).map(
      vertex => attributes(vertex).pos,
    ),
  );
  if (!points.length) {
    return undefined;
  }
  const [[x, y]] = points;
  const axis = points.every(point => point[1] === y)
    ? 0
    : points.every(point => point[0] === x)
      ? 1
      : undefined;
  if (axis === undefined) {
    return undefined;
  }
  const along = points.map(point => point[axis]);
  const [min, max] = [Math.min(...along), Math.max(...along)];
  if (min === max) {
    return undefined;
  }
  return axis === 0
    ? [
      [min, y],
      [max, y],
    ]
    : [
      [x, min],
      [x, max],
    ];
}

/**
 * The half-grid point between the ends of the bus bar `line` (but on neither)
 * that is nearest to `point`, if the line is long enough to have one.
 */
export function alongBusLine(
  [start, end]: [Point, Point],
  point: Point,
): Point | undefined {
  const axis = start[1] === end[1] ? 0 : 1;
  const [first, last] = [start[axis] + 0.5, end[axis] - 0.5];
  if (first > last) {
    return undefined;
  }
  const t = Math.min(last, Math.max(first, Math.round(point[axis] * 2) / 2));
  return axis === 0 ? [t, start[1]] : [start[0], t];
}

/**
 * The bus bar that plain wires of its connectivity node `cNode` join at
 * `point`, between its ends, where that join can be moved along it: no
 * terminal is attached there.
 */
export function busJoinAt(cNode: Element, point: Point): Element | undefined {
  const bay = cNode.parentElement;
  if (!bay || busSections(bay)[0]?.closest('ConnectivityNode') !== cNode) {
    return undefined;
  }
  const line = busLine(bay);
  const axis = line?.[0][1] === line?.[1][1] ? 0 : 1;
  if (
    !line ||
    point[1 - axis] !== line[0][1 - axis] ||
    point[axis] <= line[0][axis] ||
    point[axis] >= line[1][axis]
  ) {
    return undefined;
  }
  const at = (vertex: Element) => {
    const [x, y] = attributes(vertex).pos;
    return x === point[0] && y === point[1];
  };
  const plain = sections(cNode).filter(section => !isBusSection(section));
  const vertices = plain.flatMap(section =>
    Array.from(section.getElementsByTagNameNS(sldNs, 'Vertex')).filter(at),
  );
  const ends = plain.flatMap((section) => {
    const all = section.getElementsByTagNameNS(sldNs, 'Vertex');
    return [all[0], all[all.length - 1]].filter(vertex => vertex && at(vertex));
  });
  return ends.length &&
    vertices.every(vertex => !getSLDAttributes(vertex, 'uuid'))
    ? bay
    : undefined;
}

/** Creates the template Bay structure used by the palette for new busbars. */
export function makeBusBar(doc: XMLDocument, nsp: string) {
  const busBar = doc.createElementNS(doc.documentElement.namespaceURI, 'Bay');
  busBar.setAttribute('name', 'BB1');
  setSLDAttributes(busBar, nsp, { w: '2' });
  const cNode = doc.createElementNS(
    doc.documentElement.namespaceURI,
    'ConnectivityNode',
  );
  cNode.setAttribute('name', 'L');
  const priv = doc.createElementNS(doc.documentElement.namespaceURI, 'Private');
  priv.setAttribute('type', privType);
  const section = doc.createElementNS(sldNs, `${nsp}:Section`);
  setSLDAttributes(section, nsp, { bus: 'true' });
  const v1 = doc.createElementNS(sldNs, `${nsp}:Vertex`);
  setSLDAttributes(v1, nsp, { x: '0.5', y: '0.5' });
  section.appendChild(v1);
  const v2 = doc.createElementNS(sldNs, `${nsp}:Vertex`);
  setSLDAttributes(v2, nsp, { x: '1.5', y: '0.5' });
  section.appendChild(v2);
  priv.appendChild(section);
  cNode.appendChild(priv);
  busBar.appendChild(cNode);
  return busBar;
}

/** Builds the slash-separated SCL connectivity path for an element and optional child path parts. */
export function connectivityPath(element: Element, ...rest: string[]): string {
  const pedigree = [];
  let child = element;
  while (child.parentElement && child.hasAttribute('name')) {
    pedigree.unshift(child.getAttribute('name')!);
    child = child.parentElement;
  }
  return [...pedigree, ...rest].join('/');
}

/** Calculates rendered anchor points for starting T1 and T2 connections from equipment. */
export function connectionStartPoints(equipment: Element): {
  T1: [Point, Point];
  T2: [Point, Point];
} {
  const { pos, rot } = attributes(equipment);
  return connectionPointsAt(pos, rot);
}

/**
 * Anchor points of T1 and T2 for equipment at `pos` turned by `rot`: the
 * terminal end of a connection and the point where it meets the equipment's
 * edge.
 */
export function connectionPointsAt(
  [x, y]: Point,
  rot: 0 | 1 | 2 | 3,
): { T1: [Point, Point]; T2: [Point, Point] } {
  const T1 = [
    [
      [x + 0.5, y + 0.16],
      [x + 0.84, y + 0.5],
      [x + 0.5, y + 0.84],
      [x + 0.16, y + 0.5],
    ][rot],
    [
      [x + 0.5, y],
      [x + 1, y + 0.5],
      [x + 0.5, y + 1],
      [x, y + 0.5],
    ][rot],
  ] as [Point, Point];
  const T2 = [
    [
      [x + 0.5, y + 0.84],
      [x + 0.16, y + 0.5],
      [x + 0.5, y + 0.16],
      [x + 0.84, y + 0.5],
    ][rot],
    [
      [x + 0.5, y + 1],
      [x, y + 0.5],
      [x + 0.5, y],
      [x + 1, y + 0.5],
    ][rot],
  ] as [Point, Point];

  return { T1, T2 };
}

/** The element and terminal a connection being drawn would end on, with its wire approach points. */
export type ConnectTarget = {
  to: Element;
  toTerminal: Terminal;
  near: Point;
  far: Point;
};

/** Windings may not connect directly to each other; a line equipment in between models that within a Bay. */
export function canConnectToWinding(from: Element): boolean {
  return from.tagName !== 'TransformerWinding';
}
