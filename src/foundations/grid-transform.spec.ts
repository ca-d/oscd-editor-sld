import { expect } from '@open-wc/testing';

import {
  counterparts,
  mirror,
  quarterTurn,
  transformedCopy,
} from './grid-transform.js';
import { attributes, getSLDAttributes } from './sld-attributes.js';
import { sldNs } from '../foundations.js';
import { createSCLDoc } from '../test-helpers.js';

import type { Point } from './geometry.js';

const layout = (attrs: string) =>
  `<Private type="OpenSCD-SLD-Layout"><smth:SLDAttributes ${attrs}/></Private>`;

const transformer = (name: string, attrs: string, windings: number) =>
  `<PowerTransformer name="${name}" type="PTR">
    ${layout(attrs)}
    ${Array.from({ length: windings }, (_, i) => `<TransformerWinding name="W${i + 1}" type="PTW"/>`).join('')}
  </PowerTransformer>`;

/** A bay at (2,2) 10×6 with equipment, a wire, a text and transformers in it. */
function bayDoc() {
  return createSCLDoc(`
    <Substation name="S1">
      ${layout('smth:w="50" smth:h="25"')}
      <VoltageLevel name="V1">
        ${layout('smth:x="1" smth:y="1" smth:w="20" smth:h="20"')}
        <Bay name="B1">
          <Private type="OpenSCD-SLD-Layout">
            <smth:SLDAttributes smth:x="2" smth:y="2" smth:w="10" smth:h="6" smth:lx="2" smth:ly="2"/>
            <smth:TextLayout smth:lx="3" smth:ly="9"/>
          </Private>
          <Text>bay text</Text>
          <ConductingEquipment name="QA1" type="CBR">
            ${layout('smth:x="3" smth:y="3" smth:lx="4" smth:ly="4"')}
          </ConductingEquipment>
          <ConductingEquipment name="QB1" type="DIS">
            ${layout('smth:x="5" smth:y="4" smth:rot="1" smth:flip="true" smth:lx="7" smth:ly="4"')}
          </ConductingEquipment>
          ${transformer('TA', 'smth:x="8" smth:y="3" smth:rot="0" smth:kind="auto"', 2)}
          ${transformer('TB', 'smth:x="9" smth:y="6" smth:rot="3" smth:kind="auto"', 1)}
          ${transformer('TC', 'smth:x="10" smth:y="3" smth:rot="1"', 3)}
          <ConnectivityNode name="L1" pathName="S1/V1/B1/L1">
            <Private type="OpenSCD-SLD-Layout">
              <smth:Section>
                <smth:Vertex smth:x="3.5" smth:y="3.84"/>
                <smth:Vertex smth:x="3.5" smth:y="4.5"/>
                <smth:Vertex smth:x="5.16" smth:y="4.5"/>
              </smth:Section>
              <smth:Section>
                <smth:Vertex smth:x="2" smth:y="7.5"/>
                <smth:Vertex smth:x="20.5" smth:y="7.5"/>
              </smth:Section>
            </Private>
          </ConnectivityNode>
        </Bay>
      </VoltageLevel>
    </Substation>`);
}

const named = (root: Element, name: string) =>
  root.querySelector(`[name="${name}"]`)!;

const vertices = (root: Element) =>
  Array.from(root.getElementsByTagNameNS(sldNs, 'Vertex')).map(
    v => attributes(v).pos,
  );

describe('grid transforms', () => {
  describe('quarterTurn', () => {
    it('turns points clockwise about a container, keeping its top left corner', () => {
      const bay = bayDoc().querySelector('Bay')!;
      const { point } = quarterTurn(bay);

      expect(point([2, 2])).to.deep.equal([8, 2]);
      expect(point([12, 2])).to.deep.equal([8, 12]);
      expect(point([2, 8])).to.deep.equal([2, 2]);
    });

    it('turns several quarters as one turn after the other', () => {
      const bay = bayDoc().querySelector('Bay')!;
      const once = transformedCopy(bay, quarterTurn(bay), 'smth');

      [
        [3, 4],
        [12, 8],
        [5.5, 2.16],
      ].forEach(point =>
        expect(quarterTurn(bay, 2).point(point as Point)).to.deep.equal(
          quarterTurn(once).point(quarterTurn(bay).point(point as Point)),
        ),
      );
    });
  });

  describe('mirror', () => {
    it('reverses x or y within the container', () => {
      const bay = bayDoc().querySelector('Bay')!;

      expect(mirror(bay, 'x').point([3, 4])).to.deep.equal([11, 4]);
      expect(mirror(bay, 'y').point([3, 4])).to.deep.equal([3, 6]);
    });
  });

  describe('counterparts', () => {
    it('pairs every element with the one in the same place of a copy', () => {
      const bay = bayDoc().querySelector('Bay')!;
      const copy = bay.cloneNode(true) as Element;
      const pairs = counterparts(bay, copy);

      expect(pairs.get(bay)).to.equal(copy);
      expect(pairs.get(named(bay, 'QA1'))).to.equal(named(copy, 'QA1'));
      expect(pairs.size).to.equal(bay.querySelectorAll('*').length + 1);
    });
  });

  describe('transformedCopy', () => {
    it('leaves the original as it is', () => {
      const bay = bayDoc().querySelector('Bay')!;
      const before = new XMLSerializer().serializeToString(bay);

      transformedCopy(bay, mirror(bay, 'x'), 'smth');

      expect(new XMLSerializer().serializeToString(bay)).to.equal(before);
    });

    it('mirrors equipment left to right, flipping and turning it back', () => {
      const bay = bayDoc().querySelector('Bay')!;
      const image = transformedCopy(bay, mirror(bay, 'x'), 'smth');

      expect(attributes(named(image, 'QA1'))).to.include({ rot: 0, flip: true });
      expect(attributes(named(image, 'QA1')).pos).to.deep.equal([10, 3]);
      expect(attributes(named(image, 'QB1'))).to.include({ rot: 3, flip: false });
      expect(attributes(named(image, 'QB1')).pos).to.deep.equal([8, 4]);
      expect(getSLDAttributes(named(image, 'QB1'), 'flip')).to.be.null;
    });

    it('mirrors equipment top to bottom, turning it half way round', () => {
      const bay = bayDoc().querySelector('Bay')!;
      const image = transformedCopy(bay, mirror(bay, 'y'), 'smth');

      expect(attributes(named(image, 'QA1'))).to.include({ rot: 2, flip: true });
      expect(attributes(named(image, 'QA1')).pos).to.deep.equal([3, 6]);
      expect(attributes(named(image, 'QB1'))).to.include({ rot: 1, flip: false });
    });

    it('turns equipment along with the container', () => {
      const bay = bayDoc().querySelector('Bay')!;
      const image = transformedCopy(bay, quarterTurn(bay), 'smth');

      expect(attributes(named(image, 'QA1'))).to.include({ rot: 1, flip: false });
      expect(attributes(named(image, 'QA1')).pos).to.deep.equal([6, 3]);
      expect(attributes(named(image, 'QB1'))).to.include({ rot: 2, flip: true });
    });

    it('turns the container itself, swapping its width and height', () => {
      const bay = bayDoc().querySelector('Bay')!;
      const image = transformedCopy(bay, quarterTurn(bay), 'smth');

      expect(attributes(image).pos).to.deep.equal([2, 2]);
      expect(attributes(image).dim).to.deep.equal([6, 10]);
    });

    it('maps the points of wires within the container', () => {
      const bay = bayDoc().querySelector('Bay')!;

      expect(vertices(transformedCopy(bay, mirror(bay, 'x'), 'smth'))).to.deep.equal([
        [10.5, 3.84],
        [10.5, 4.5],
        [8.84, 4.5],
        [12, 7.5],
        [20.5, 7.5],
      ]);
      expect(vertices(transformedCopy(bay, quarterTurn(bay), 'smth'))).to.deep.equal([
        [6.16, 3.5],
        [5.5, 3.5],
        [5.5, 5.16],
        [2.5, 2],
        [20.5, 7.5],
      ]);
    });

    it('keeps labels and texts next to what they label', () => {
      const bay = bayDoc().querySelector('Bay')!;
      const image = transformedCopy(bay, mirror(bay, 'x'), 'smth');

      expect(attributes(named(image, 'QA1')).label).to.deep.equal([11, 4]);
      expect(attributes(image).label).to.deep.equal([2, 2]);
      expect(attributes(image.querySelector('Text')!).label).to.deep.equal([3, 9]);
    });

    it('moves equipment labels from the default place for its old orientation to the one for its new', () => {
      const bay = bayDoc().querySelector('Bay')!;
      const image = transformedCopy(bay, quarterTurn(bay), 'smth');

      // QA1 was labelled where upright equipment is by default, QB1 elsewhere.
      expect(attributes(named(image, 'QA1')).label).to.deep.equal([6, 3]);
      expect(attributes(named(image, 'QB1')).label).to.deep.equal([7, 5]);
    });

    it('mirrors transformers the way their drawing allows', () => {
      const bay = bayDoc().querySelector('Bay')!;
      const image = transformedCopy(bay, mirror(bay, 'x'), 'smth');

      // Two winding auto transformers flip left to right, single winding ones top to bottom.
      expect(attributes(named(image, 'TA'))).to.include({ rot: 0, flip: true });
      expect(attributes(named(image, 'TB'))).to.include({ rot: 3, flip: true });
      // Others look the same mirrored, so they are only turned the other way.
      expect(attributes(named(image, 'TC'))).to.include({ rot: 3, flip: false });
      expect(attributes(named(image, 'TC')).pos).to.deep.equal([3, 3]);
    });

    it('turns transformers along with the container', () => {
      const bay = bayDoc().querySelector('Bay')!;
      const image = transformedCopy(bay, quarterTurn(bay), 'smth');

      expect(attributes(named(image, 'TB'))).to.include({ rot: 0, flip: false });
      expect(attributes(named(image, 'TC')).pos).to.deep.equal([6, 10]);
    });

    it('comes back to where it started after mirroring twice or turning four times', () => {
      const bay = bayDoc().querySelector('Bay')!;
      const serialized = (element: Element) =>
        new XMLSerializer().serializeToString(element);
      const twice = transformedCopy(
        transformedCopy(bay, mirror(bay, 'x'), 'smth'),
        mirror(bay, 'x'),
        'smth',
      );
      let turned = bay;
      for (let i = 0; i < 4; i += 1) {
        turned = transformedCopy(turned, quarterTurn(turned), 'smth');
      }

      [twice, turned].forEach(image =>
        Array.from(counterparts(bay, image)).forEach(([original, copy]) =>
          ['x', 'y', 'w', 'h', 'lx', 'ly', 'rot', 'flip'].forEach(key =>
            expect(
              Number(getSLDAttributes(copy, key) === 'true') ||
                parseFloat(getSLDAttributes(copy, key) ?? '0'),
              `${key} of ${serialized(original)}`,
            ).to.equal(
              Number(getSLDAttributes(original, key) === 'true') ||
                parseFloat(getSLDAttributes(original, key) ?? '0'),
            ),
          ),
        ),
      );
    });
  });
});
