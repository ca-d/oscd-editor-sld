import { expect } from '@open-wc/testing';

import { copyElementForPlacement, renewTerminalUuids } from './placement-clone.js';
import { getSLDAttributes } from './sld-attributes.js';
import { sldNs } from '../foundations.js';
import { createSCLDoc } from '../test-helpers.js';

describe('placement-clone', () => {
  describe('copyElementForPlacement', () => {
    it('returns a deep clone of the element', () => {
      const doc = createSCLDoc(`
        <Substation name="S1">
          <VoltageLevel name="V1">
            <Private type="OpenSCD-SLD-Layout">
              <smth:SLDAttributes smth:x="1" smth:y="1" smth:w="10" smth:h="10"/>
            </Private>
            <Bay name="B1">
              <Private type="OpenSCD-SLD-Layout">
                <smth:SLDAttributes smth:x="2" smth:y="2" smth:w="5" smth:h="5"/>
              </Private>
              <ConductingEquipment name="Q1" type="CBR">
                <Private type="OpenSCD-SLD-Layout">
                  <smth:SLDAttributes smth:x="3" smth:y="3" smth:w="1" smth:h="1"/>
                </Private>
              </ConductingEquipment>
            </Bay>
          </VoltageLevel>
        </Substation>
      `);
      const vl = doc.querySelector('VoltageLevel')!;
      const clone = copyElementForPlacement(vl, 'smth');
      expect(clone.tagName).to.equal('VoltageLevel');
      expect(clone.getAttribute('name')).to.equal('V1');
      expect(clone.querySelector('Bay')).to.not.be.null;
      expect(clone).to.not.equal(vl);
    });

    it('removes IED references from Bay/VoltageLevel clones', () => {
      const doc = createSCLDoc(`
        <Substation name="S1">
          <VoltageLevel name="V1">
            <Private type="OpenSCD-SLD-Layout">
              <smth:SLDAttributes smth:x="1" smth:y="1" smth:w="10" smth:h="10"/>
              <smth:Reference smth:type="IED" smth:id="IED1">
                <smth:SLDAttributes smth:x="2" smth:y="2" smth:w="1" smth:h="1"/>
              </smth:Reference>
            </Private>
          </VoltageLevel>
        </Substation>
      `);
      const vl = doc.querySelector('VoltageLevel')!;
      const clone = copyElementForPlacement(vl, 'smth');
      const refs = clone.getElementsByTagNameNS(sldNs, 'Reference');
      expect(refs).to.have.length(0);
    });
  });

  describe('fresh terminal uuids', () => {
    const layout = (attrs: string) =>
      `<Private type="OpenSCD-SLD-Layout"><smth:SLDAttributes ${attrs}/></Private>`;

    const bay = (name: string, uuid: string) => `
      <Bay name="${name}">
        <ConductingEquipment name="Q1" type="CBR">
          <Terminal name="T1" connectivityNode="S1/V1/${name}/L1" substationName="S1"
            voltageLevelName="V1" bayName="${name}" cNodeName="L1">
            ${layout(`smth:uuid="${uuid}"`)}
          </Terminal>
        </ConductingEquipment>
        <ConnectivityNode name="L1" pathName="S1/V1/${name}/L1">
          <Private type="OpenSCD-SLD-Layout">
            <smth:Section>
              <smth:Vertex smth:x="1" smth:y="1" smth:uuid="${uuid}"/>
              <smth:Vertex smth:x="1" smth:y="5"/>
            </smth:Section>
          </Private>
        </ConnectivityNode>
      </Bay>`;

    const terminalUuid = (element: Element) =>
      getSLDAttributes(element.querySelector('Terminal')!, 'uuid');

    const vertexUuid = (element: Element) =>
      getSLDAttributes(
        element.getElementsByTagNameNS(sldNs, 'Vertex')[0],
        'uuid',
      );

    it('gives a copied bay new uuids on its terminals and their wire ends', () => {
      const doc = createSCLDoc(`
        <Substation name="S1"><VoltageLevel name="V1">${bay('B1', 'u1')}</VoltageLevel></Substation>`);
      const source = doc.querySelector('Bay')!;
      const clone = copyElementForPlacement(source, 'smth');

      const fresh = terminalUuid(clone);
      expect(fresh).to.be.a('string').and.not.equal('u1');
      expect(vertexUuid(clone)).to.equal(fresh);
      expect(terminalUuid(source)).to.equal('u1');
      expect(vertexUuid(source)).to.equal('u1');
    });

    it('keeps the bays of a copied voltage level apart when they already share uuids', () => {
      const doc = createSCLDoc(`
        <Substation name="S1"><VoltageLevel name="V1">${bay('B1', 'u1')}${bay('B2', 'u1')}</VoltageLevel></Substation>`);
      const clone = copyElementForPlacement(
        doc.querySelector('VoltageLevel')!,
        'smth',
      );

      const [first, second] = Array.from(clone.querySelectorAll('Bay'));
      expect(terminalUuid(first)).to.not.equal(terminalUuid(second));
      expect(vertexUuid(first)).to.equal(terminalUuid(first));
      expect(vertexUuid(second)).to.equal(terminalUuid(second));
    });

    it('renews the uuids of an element in place', () => {
      const doc = createSCLDoc(`
        <Substation name="S1"><VoltageLevel name="V1">${bay('B1', 'u1')}</VoltageLevel></Substation>`);
      const typical = doc.querySelector('Bay')!;
      renewTerminalUuids(typical, 'smth');

      expect(terminalUuid(typical)).to.not.equal('u1');
      expect(vertexUuid(typical)).to.equal(terminalUuid(typical));
    });
  });
});
