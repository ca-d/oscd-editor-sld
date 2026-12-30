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

import { isBusBar } from './connectivity.js';
import { getSLDAttributes, setSLDAttributes } from './sld-attributes.js';
import { iedReferences } from './ied.js';
import { sldNs, uuid } from '../foundations.js';

/**
 * Deep-clones an SCL element into a stand-alone preview copy suitable for
 * placement: it strips IED references from containers, prunes connectivity to
 * foreign elements, and assigns fresh terminal/vertex UUIDs so the clone can be
 * positioned without colliding with the source topology.
 */
export function copyElementForPlacement(
  element: Element,
  nsp: string,
): Element {
  const clone = element.cloneNode(true) as Element;
  if (['Bay', 'VoltageLevel'].includes(element.tagName)) {
    iedReferences(clone).forEach(ied => ied.remove());
  }

  const terminals = new Set<Element>(
    Array.from(element.querySelectorAll('Terminal, NeutralPoint')),
  );
  const cNodes = new Set<Element>(
    Array.from(element.querySelectorAll('ConnectivityNode')),
  );

  terminals.forEach((terminal) => {
    const cNode = element.ownerDocument.querySelector(
      `ConnectivityNode[pathName="${terminal.getAttribute(
        'connectivityNode',
      )}"]`,
    );
    if (cNode) {
      cNodes.add(cNode);
    }
  });

  const foreignCNodes = new Set<Element>();
  cNodes.forEach((cNode) => {
    const foreignTerminal = Array.from(
      element.ownerDocument.querySelectorAll(
        `[connectivityNode="${cNode.getAttribute('pathName')}"]`,
      ),
    ).find(terminal => !terminals.has(terminal));
    if (
      foreignTerminal ||
      (isBusBar(cNode.closest('Bay')!) &&
        cNode.closest(element.tagName) !== element)
    ) {
      foreignCNodes.add(cNode);
    }
  });

  foreignCNodes.forEach((cNode) => {
    if (cNode.closest(element.tagName) === element) {
      if (isBusBar(cNode.closest('Bay')!)) {
        clone
          .querySelector(
            `ConnectivityNode[pathName="${cNode.getAttribute('pathName')}"]`,
          )
          ?.closest('Bay')
          ?.remove();
      } else {
        clone
          .querySelector(
            `ConnectivityNode[pathName="${cNode.getAttribute('pathName')}"]`,
          )
          ?.remove();
      }
    }

    terminals.forEach((terminal) => {
      if (
        terminal.getAttribute('connectivityNode') ===
        cNode.getAttribute('pathName')
      ) {
        clone
          .querySelector(`[*|uuid="${getSLDAttributes(terminal, 'uuid')}"]`)
          ?.remove();
      }
    });
  });

  renewTerminalUuids(clone, nsp);

  return clone;
}

/**
 * Gives every terminal of `element` a fresh uuid and its wire ends in the
 * element's connectivity nodes along with it, so that what is placed never
 * shares a terminal uuid with anything else in the document.
 */
export function renewTerminalUuids(element: Element, nsp: string): void {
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
