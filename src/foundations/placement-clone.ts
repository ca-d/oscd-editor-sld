/**
 * Placement-clone construction.
 *
 * Building the stand-alone preview copy for a copy-placement is an edit-model
 * concern (UUID reassignment, connectivity pruning), not a rendering one: the
 * view merely decides *that* a copy should happen (e.g. shift-click) and emits
 * a `copy` placement intent; the editor calls this to construct the clone. It
 * therefore lives outside the viewer-safe `sld-placement.ts` (which holds only
 * the read-only placement/resize validation rules).
 */

import { busSections, isBusBar } from './connectivity.js';
import { getSLDAttributes, setSLDAttributes } from './sld-attributes.js';
import { iedReferences } from './ied.js';
import { sldNs, sldPrefix, uuid, xmlnsNs } from '../foundations.js';

function terminalsOn(cNode: Element): Element[] {
  return Array.from(
    cNode.ownerDocument.querySelectorAll(
      `Terminal[connectivityNode="${cNode.getAttribute('pathName')}"], NeutralPoint[connectivityNode="${cNode.getAttribute('pathName')}"]`,
    ),
  );
}

/**
 * Removes from `clone` (a deep copy of `element`) everything that connects to
 * what is not copied along: terminals on connectivity nodes outside of
 * `element`, and connectivity nodes inside of it that reach terminals outside
 * of it, together with the terminals in the copy on them. A bus bar inside
 * the copy that reaches outside is left out as a whole, while a copied bus bar
 * itself keeps its bar and only loses its wires. Grounded terminals are kept,
 * as placing equipment grounds them in its new Bay.
 */
function pruneForeignConnectivity(element: Element, clone: Element): void {
  const originals = [element, ...Array.from(element.querySelectorAll('*'))];
  const copies = [clone, ...Array.from(clone.querySelectorAll('*'))];
  const copyOf = (original: Element) => copies[originals.indexOf(original)];

  const removed = new Set<Element>();

  Array.from(element.querySelectorAll('ConnectivityNode'))
    .filter(cNode =>
      terminalsOn(cNode).some(terminal => !element.contains(terminal)),
    )
    .forEach((cNode) => {
      const bay = cNode.closest('Bay')!;
      if (bay === element && isBusBar(bay)) {
        const bars = new Set(busSections(cNode));
        Array.from(cNode.getElementsByTagNameNS(sldNs, 'Section'))
          .filter(section => !bars.has(section))
          .forEach(section => removed.add(section));
        return;
      }
      removed.add(isBusBar(bay) && bay !== element ? bay : cNode);
      terminalsOn(cNode)
        .filter(terminal => element.contains(terminal))
        .forEach(terminal => removed.add(terminal));
    });

  Array.from(element.querySelectorAll('Terminal, NeutralPoint'))
    .filter((terminal) => {
      const pathName = terminal.getAttribute('connectivityNode');
      if (!pathName || terminal.getAttribute('cNodeName') === 'grounded') {
        return false;
      }
      const cNode = element.ownerDocument.querySelector(
        `ConnectivityNode[pathName="${pathName}"]`,
      );
      return !cNode || !element.contains(cNode);
    })
    .forEach(terminal => removed.add(terminal));

  removed.forEach(original => copyOf(original).remove());
}

/**
 * Writes every SLD-namespace ({@link sldNs}) attribute and element within
 * `element` with the prefix `nsp`. A prefix cannot be changed in place, so
 * elements in the namespace are recreated around their children. Returns the
 * element, or its replacement if it was in the namespace itself.
 */
function withSldPrefix(element: Element, nsp: string): Element {
  let root = element;
  [element, ...Array.from(element.querySelectorAll('*'))].forEach((node) => {
    Array.from(node.attributes).forEach((attr) => {
      if (attr.namespaceURI === xmlnsNs && attr.value === sldNs) {
        node.removeAttributeNode(attr);
      } else if (attr.namespaceURI === sldNs && attr.prefix !== nsp) {
        node.removeAttributeNode(attr);
        node.setAttributeNS(sldNs, `${nsp}:${attr.localName}`, attr.value);
      }
    });
    if (node.namespaceURI !== sldNs || node.prefix === nsp) {
      return;
    }
    const renamed = node.ownerDocument.createElementNS(
      sldNs,
      `${nsp}:${node.localName}`,
    );
    Array.from(node.attributes).forEach(attr =>
      renamed.setAttributeNS(attr.namespaceURI, attr.name, attr.value),
    );
    renamed.append(...Array.from(node.childNodes));
    node.replaceWith(renamed);
    if (node === root) {
      root = renamed;
    }
  });
  return root;
}

/**
 * Gives every terminal of `element` a fresh uuid and its wire ends in the
 * element's connectivity nodes along with it, so that what is placed never
 * shares a terminal uuid with anything else in the document.
 */
function renewTerminalUuids(element: Element, nsp: string): void {
  const cNodes = Array.from(element.querySelectorAll('ConnectivityNode'));
  Array.from(element.querySelectorAll('Terminal, NeutralPoint')).forEach(
    (terminal) => {
      const oldUUID = getSLDAttributes(terminal, 'uuid');
      if (!oldUUID) {
        return;
      }

      const newUUID = uuid();
      const node = terminal.getAttribute('connectivityNode');
      cNodes
        .filter(cNode => cNode.getAttribute('pathName') === node)
        .flatMap(cNode =>
          Array.from(cNode.getElementsByTagNameNS(sldNs, 'Vertex')),
        )
        .filter(vertex => getSLDAttributes(vertex, 'uuid') === oldUUID)
        .forEach(vertex => setSLDAttributes(vertex, nsp, { uuid: newUUID }));
      setSLDAttributes(terminal, nsp, { uuid: newUUID });
    },
  );
}

/**
 * Deep-copies an SCL element, from `doc` or from any other document, into a
 * stand-alone preview copy in `doc` suitable for placement: it leaves out IED
 * references and the connectivity to what is not copied along, writes the SLD
 * layout with the prefix `doc` uses, and assigns fresh terminal/vertex UUIDs
 * so the copy can be positioned without colliding with the source topology.
 */
export function copyElementForPlacement(
  element: Element,
  doc: XMLDocument,
): Element {
  const nsp = sldPrefix(doc);
  const imported = doc.importNode(element, true);
  pruneForeignConnectivity(element, imported);
  const clone = withSldPrefix(imported, nsp);
  iedReferences(clone).forEach(ied => ied.remove());
  renewTerminalUuids(clone, nsp);
  return clone;
}
