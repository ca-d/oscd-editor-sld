import { expect } from '@open-wc/testing';
import { handleEdit } from '@omicronenergy/oscd-editor';

import { imageEdits, transformEdits } from './grid-transform-edits.js';
import { mirror, quarterTurn, transformedCopy } from './grid-transform.js';
import { rerouteEdits } from './rerouting.js';
import { attributes, getSLDAttributes } from './sld-attributes.js';
import { sldNs } from '../foundations.js';
import { createSCLDoc } from '../test-helpers.js';

import type { FlaggedSection } from './rerouting.js';

const layout = (attrs: string) =>
  `<Private type="OpenSCD-SLD-Layout"><smth:SLDAttributes ${attrs}/></Private>`;

const terminal = (name: string, uuid: string, cNode: string) =>
  `<Terminal name="${name}" connectivityNode="S1/V1/B1/${cNode}" substationName="S1"
     voltageLevelName="V1" bayName="B1" cNodeName="${cNode}">
     ${layout(`smth:uuid="${uuid}"`)}
   </Terminal>`;

/**
 * Bay B1 at (2,2) 10×10 holds QA1 wired to QA2 below it, and QA2 wired to QB1
 * in bay B2 at (14,2).
 */
function twoBays() {
  return createSCLDoc(`
    <Substation name="S1">
      ${layout('smth:w="50" smth:h="25"')}
      <VoltageLevel name="V1">
        ${layout('smth:x="1" smth:y="1" smth:w="30" smth:h="20"')}
        <Bay name="B1">
          <Private type="OpenSCD-SLD-Layout">
            <smth:SLDAttributes smth:x="2" smth:y="2" smth:w="10" smth:h="10" smth:lx="2" smth:ly="2"/>
            <smth:TextLayout smth:lx="3" smth:ly="11"/>
          </Private>
          <Text>note</Text>
          <ConductingEquipment name="QA1" type="CBR">
            ${layout('smth:x="3" smth:y="3" smth:lx="4" smth:ly="4"')}
            ${terminal('T2', 'a1', 'L2')}
          </ConductingEquipment>
          <ConductingEquipment name="QA2" type="DIS">
            ${layout('smth:x="3" smth:y="6" smth:flip="true"')}
            ${terminal('T1', 'a2', 'L2')}
            ${terminal('T2', 'a3', 'L1')}
          </ConductingEquipment>
          <ConnectivityNode name="L1" pathName="S1/V1/B1/L1">
            <Private type="OpenSCD-SLD-Layout">
              <smth:Section>
                <smth:Vertex smth:x="3.5" smth:y="6.84" smth:uuid="a3"/>
                <smth:Vertex smth:x="3.5" smth:y="9"/>
                <smth:Vertex smth:x="15.5" smth:y="9"/>
                <smth:Vertex smth:x="15.5" smth:y="4.84" smth:uuid="b1"/>
              </smth:Section>
            </Private>
          </ConnectivityNode>
          <ConnectivityNode name="L2" pathName="S1/V1/B1/L2">
            <Private type="OpenSCD-SLD-Layout">
              <smth:Section>
                <smth:Vertex smth:x="3.5" smth:y="3.84" smth:uuid="a1"/>
                <smth:Vertex smth:x="3.5" smth:y="6.16" smth:uuid="a2"/>
              </smth:Section>
            </Private>
          </ConnectivityNode>
        </Bay>
        <Bay name="B2">
          ${layout('smth:x="14" smth:y="2" smth:w="10" smth:h="10"')}
          <ConductingEquipment name="QB1" type="CBR">
            ${layout('smth:x="15" smth:y="4"')}
            ${terminal('T2', 'b1', 'L1')}
          </ConductingEquipment>
        </Bay>
      </VoltageLevel>
    </Substation>`);
}

const named = (doc: XMLDocument, name: string) =>
  doc.querySelector(`[name="${name}"]`)!;

const polyline = (cNode: Element) =>
  Array.from(cNode.getElementsByTagNameNS(sldNs, 'Vertex')).map(
    v => attributes(v).pos,
  );

/** The point where the terminal named `name` of `equipment` meets its wire. */
function terminalPoint(equipment: Element, name: 'T1' | 'T2') {
  const {
    pos: [x, y],
    rot,
  } = attributes(equipment);
  const top = rot === 0 ? name === 'T1' : name === 'T2';
  return [x + 0.5, y + (top ? 0.16 : 0.84)];
}

describe('grid transform edits', () => {
  describe('imageEdits', () => {
    it('sets what differs in the image, shifted by the offset', () => {
      const doc = twoBays();
      const bay = named(doc, 'B1');
      const image = transformedCopy(bay, mirror(bay, 'x'), 'smth');

      handleEdit(imageEdits(bay, image, [1, 2], 'smth'));

      expect(attributes(bay).pos).to.deep.equal([3, 4]);
      expect(attributes(bay).label).to.deep.equal([3, 4]);
      expect(attributes(named(doc, 'QA1'))).to.deep.include({
        pos: [11, 5],
        label: [12, 6],
        flip: true,
      });
      expect(getSLDAttributes(named(doc, 'QA2'), 'flip')).to.be.null;
      expect(attributes(doc.querySelector('Text')!).label).to.deep.equal([4, 13]);
      expect(polyline(named(doc, 'L2'))).to.deep.equal([
        [11.5, 5.84],
        [11.5, 8.16],
      ]);
    });

    it('sets nothing for an unchanged image', () => {
      const bay = named(twoBays(), 'B1');

      expect(imageEdits(bay, bay.cloneNode(true) as Element, [0, 0], 'smth')).to
        .be.empty;
    });
  });

  describe('transformEdits', () => {
    it('mirrors a bay in place, keeping the wires inside it as they are', () => {
      const doc = twoBays();
      const bay = named(doc, 'B1');

      handleEdit(transformEdits(bay, mirror(bay, 'x'), 'smth'));

      expect(attributes(named(doc, 'QA1')).pos).to.deep.equal([10, 3]);
      expect(polyline(named(doc, 'L2'))).to.deep.equal([
        [10.5, 3.84],
        [10.5, 6.16],
      ]);
    });

    it('routes the wires leaving the bay anew', () => {
      const doc = twoBays();
      const bay = named(doc, 'B1');
      const fallbacks: FlaggedSection[] = [];

      handleEdit(transformEdits(bay, mirror(bay, 'y'), 'smth', fallbacks));

      const points = polyline(named(doc, 'L1'));
      expect(points[0]).to.deep.equal(terminalPoint(named(doc, 'QA2'), 'T2'));
      expect(points[points.length - 1]).to.deep.equal(
        terminalPoint(named(doc, 'QB1'), 'T2'),
      );
      points.slice(1).forEach(([x, y], i) =>
        expect(x === points[i][0] || y === points[i][1], `${points}`).to.be
          .true,
      );
      expect(fallbacks).to.be.empty;
    });

    it('turns a bay with everything in it', () => {
      const doc = twoBays();
      const bay = named(doc, 'B1');

      handleEdit(transformEdits(bay, quarterTurn(bay), 'smth'));

      expect(attributes(named(doc, 'QA1'))).to.deep.include({
        pos: [10, 3],
        rot: 1,
      });
      expect(polyline(named(doc, 'L2'))).to.deep.equal([
        [10.16, 3.5],
        [7.84, 3.5],
      ]);
      const points = polyline(named(doc, 'L1'));
      expect(points[points.length - 1]).to.deep.equal(
        terminalPoint(named(doc, 'QB1'), 'T2'),
      );
    });

    it('keeps connections when the image is placed elsewhere', () => {
      const doc = twoBays();
      const bay = named(doc, 'B1');
      const image = transformedCopy(bay, quarterTurn(bay), 'smth');

      handleEdit([
        ...imageEdits(bay, image, [0, 8], 'smth'),
        ...rerouteEdits(
          doc,
          { kind: 'move', element: bay, dx: 0, dy: 8, image },
          'smth',
        ),
      ]);

      expect(attributes(named(doc, 'QA2')).pos).to.deep.equal([7, 11]);
      const points = polyline(named(doc, 'L1'));
      expect(points[0]).to.deep.equal([7.16, 11.5]);
      expect(points[points.length - 1]).to.deep.equal(
        terminalPoint(named(doc, 'QB1'), 'T2'),
      );
    });
  });
});
