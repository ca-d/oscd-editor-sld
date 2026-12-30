import { expect } from '@open-wc/testing';

import { copyElementForPlacement } from './placement-clone.js';
import { busSections } from './connectivity.js';
import { getSLDAttributes } from './sld-attributes.js';
import { sclNs, sldNs } from '../foundations.js';
import { createSCLDoc } from '../test-helpers.js';

const layout = (attrs: string) =>
  `<Private type="OpenSCD-SLD-Layout"><smth:SLDAttributes ${attrs}/></Private>`;

const terminal = (name: string, cNode: string, uuid: string) => {
  const [substation, voltageLevel, bay, node] = cNode.split('/');
  return `<Terminal name="${name}" connectivityNode="${cNode}" substationName="${substation}"
    voltageLevelName="${voltageLevel}" bayName="${bay}" cNodeName="${node}">
    ${layout(`smth:uuid="${uuid}"`)}
  </Terminal>`;
};

const wire = (uuid: string, x: number) => `<smth:Section>
    <smth:Vertex smth:x="${x}.5" smth:y="4.16" smth:uuid="${uuid}"/>
    <smth:Vertex smth:x="${x}.5" smth:y="2.5"/>
  </smth:Section>`;

const busBar = `<Bay name="BB1">
  ${layout('smth:x="2" smth:y="2" smth:w="10" smth:h="1"')}
  <ConnectivityNode name="L" pathName="S1/V1/BB1/L">
    <Private type="OpenSCD-SLD-Layout">
      <smth:Section smth:bus="true">
        <smth:Vertex smth:x="2.5" smth:y="2.5"/>
        <smth:Vertex smth:x="11.5" smth:y="2.5"/>
      </smth:Section>
      ${wire('u1', 4)}
    </Private>
  </ConnectivityNode>
</Bay>`;

/**
 * V1 holds a bus bar BB1 and the bays B1 and B2. In B1, Q1 is wired to BB1
 * and, through B1's L1, to Q2 in B2; Q3 is grounded.
 */
const doc = createSCLDoc(`
  <Substation name="S1">
    ${layout('smth:w="50" smth:h="25"')}
    <VoltageLevel name="V1">
      ${layout('smth:x="1" smth:y="1" smth:w="20" smth:h="20"')}
      ${busBar}
      <Bay name="B1">
        ${layout('smth:x="2" smth:y="3" smth:w="5" smth:h="5"')}
        <ConductingEquipment name="Q1" type="CBR">
          ${layout('smth:x="4" smth:y="4"')}
          ${terminal('T1', 'S1/V1/BB1/L', 'u1')}
          ${terminal('T2', 'S1/V1/B1/L1', 'u2')}
        </ConductingEquipment>
        <ConductingEquipment name="Q3" type="DIS">
          ${layout('smth:x="5" smth:y="4"')}
          ${terminal('T1', 'S1/V1/B1/grounded', 'u4')}
        </ConductingEquipment>
        <ConnectivityNode name="L1" pathName="S1/V1/B1/L1"/>
        <ConnectivityNode name="grounded" pathName="S1/V1/B1/grounded"/>
      </Bay>
      <Bay name="B2">
        ${layout('smth:x="8" smth:y="3" smth:w="5" smth:h="5"')}
        <ConductingEquipment name="Q2" type="CBR">
          ${layout('smth:x="9" smth:y="4"')}
          ${terminal('T1', 'S1/V1/B1/L1', 'u3')}
        </ConductingEquipment>
      </Bay>
      <Private type="OpenSCD-SLD-Layout">
        <smth:Reference smth:type="IED" smth:id="IED1">
          <smth:SLDAttributes smth:x="15" smth:y="15"/>
        </smth:Reference>
      </Private>
    </VoltageLevel>
  </Substation>
`);
const named = (name: string) => doc.querySelector(`[name="${name}"]`)!;

function foreignDoc(prefix = 'other'): XMLDocument {
  return new DOMParser().parseFromString(
    `<SCL xmlns="${sclNs}"${prefix ? ` xmlns:${prefix}="${sldNs}"` : ''}/>`,
    'application/xml',
  );
}

describe('copyElementForPlacement', () => {
  it('returns a deep clone of the element', () => {
    const clone = copyElementForPlacement(named('V1'), doc);
    expect(clone).to.not.equal(named('V1'));
    expect(clone.getAttribute('name')).to.equal('V1');
    expect(clone.querySelectorAll('Bay')).to.have.length(3);
  });

  it('leaves out IED references', () => {
    const clone = copyElementForPlacement(named('V1'), doc);
    expect(clone.getElementsByTagNameNS(sldNs, 'Reference')).to.have.length(0);
  });

  it('copies into another document, writing the SLD layout with its prefix', () => {
    const target = foreignDoc();
    const clone = copyElementForPlacement(named('V1'), target);

    expect(clone.ownerDocument).to.equal(target);
    const sldElements = Array.from(clone.getElementsByTagNameNS(sldNs, '*'));
    expect(sldElements.map(element => element.localName)).to.include.members([
      'SLDAttributes',
      'Section',
      'Vertex',
    ]);
    sldElements.forEach(element => expect(element.prefix).to.equal('other'));
    const sldAttributes = Array.from(clone.querySelectorAll('*')).flatMap(
      element =>
        Array.from(element.attributes).filter(
          attr => attr.namespaceURI === sldNs,
        ),
    );
    expect(sldAttributes).to.not.be.empty;
    sldAttributes.forEach(attr => expect(attr.prefix).to.equal('other'));
    expect(getSLDAttributes(clone.querySelector('[name="B1"]')!, 'w')).to.equal(
      '5',
    );
    expect(named('B1').querySelector('SLDAttributes')!.prefix).to.equal('smth');
  });

  it('writes the default prefix into a document that declares none', () => {
    const clone = copyElementForPlacement(named('Q1'), foreignDoc(''));
    expect(clone.querySelector('SLDAttributes')!.prefix).to.equal('eosld');
  });

  it('leaves out the terminals on connectivity nodes it does not copy', () => {
    const clone = copyElementForPlacement(named('B2'), foreignDoc());
    expect(clone.querySelector('Terminal')).to.be.null;
    expect(named('Q2').querySelector('Terminal')).to.exist;
  });

  it('leaves out connectivity nodes reaching outside, with their terminals', () => {
    const clone = copyElementForPlacement(named('B1'), foreignDoc());
    expect(clone.querySelector('ConnectivityNode[name="L1"]')).to.be.null;
    expect(clone.querySelector('[name="Q1"] > Terminal')).to.be.null;
  });

  it('keeps grounded terminals and the connectivity within the copy', () => {
    const clone = copyElementForPlacement(named('B1'), foreignDoc());
    expect(clone.querySelector('[name="Q3"] > Terminal')).to.exist;
    expect(clone.querySelector('ConnectivityNode[name="grounded"]')).to.exist;
  });

  it('keeps the grounded terminals of copied equipment', () => {
    const clone = copyElementForPlacement(named('Q3'), foreignDoc());
    expect(clone.querySelector('Terminal')).to.exist;
  });

  it('keeps a copied bus bar without its wires', () => {
    const clone = copyElementForPlacement(named('BB1'), foreignDoc());
    const sections = clone.getElementsByTagNameNS(sldNs, 'Section');
    expect(sections).to.have.length(1);
    expect(busSections(clone)).to.have.length(1);
    expect(named('BB1').getElementsByTagNameNS(sldNs, 'Section')).to.have.length(
      2,
    );
  });

  it('keeps the bus bars and wires within a copied voltage level', () => {
    const clone = copyElementForPlacement(named('V1'), foreignDoc());
    expect(clone.querySelector('[name="BB1"]')).to.exist;
    expect(clone.getElementsByTagNameNS(sldNs, 'Section')).to.have.length(2);
    expect(clone.querySelectorAll('Terminal')).to.have.length(4);
  });

  it('leaves out a bus bar of a copied voltage level that reaches outside of it', () => {
    const outside = createSCLDoc(`
      <Substation name="S1">
        <VoltageLevel name="V1">${busBar}</VoltageLevel>
        <PowerTransformer name="T1">
          <TransformerWinding name="W1">${terminal('T1', 'S1/V1/BB1/L', 'u5')}</TransformerWinding>
        </PowerTransformer>
      </Substation>`);
    const clone = copyElementForPlacement(
      outside.querySelector('VoltageLevel')!,
      foreignDoc(),
    );
    expect(clone.querySelector('Bay')).to.be.null;
  });

  it('copies a transformer without its connections', () => {
    const source = createSCLDoc(`
      <Substation name="S1">
        <VoltageLevel name="V1">${busBar}</VoltageLevel>
        <PowerTransformer name="T1">
          ${layout('smth:x="3" smth:y="5" smth:rot="1"')}
          <TransformerWinding name="W1">${terminal('T1', 'S1/V1/BB1/L', 'u5')}</TransformerWinding>
        </PowerTransformer>
      </Substation>`);
    const clone = copyElementForPlacement(
      source.querySelector('PowerTransformer')!,
      foreignDoc(),
    );
    expect(clone.querySelector('TransformerWinding')).to.exist;
    expect(clone.querySelector('Terminal')).to.be.null;
    expect(getSLDAttributes(clone, 'rot')).to.equal('1');
    expect(clone.querySelector('SLDAttributes')!.prefix).to.equal('other');
  });

  describe('fresh terminal uuids', () => {
    const terminalUuids = (element: Element) =>
      Array.from(element.querySelectorAll('Terminal')).map(t =>
        getSLDAttributes(t, 'uuid'),
      );

    it('gives the terminals of the copy new uuids, and their wire ends along with them', () => {
      const clone = copyElementForPlacement(named('V1'), doc);
      const fresh = terminalUuids(clone);

      expect(fresh).to.have.length(4);
      fresh.forEach(uuid =>
        expect(uuid).to.be.a('string').and.not.match(/^u\d$/),
      );
      const wireEnd = clone.querySelector('[name="BB1"]')!
        .getElementsByTagNameNS(sldNs, 'Vertex')[2];
      expect(getSLDAttributes(wireEnd, 'uuid')).to.equal(
        getSLDAttributes(clone.querySelector('[name="Q1"] > Terminal')!, 'uuid'),
      );
      expect(terminalUuids(named('V1'))).to.deep.equal(['u1', 'u2', 'u4', 'u3']);
    });

    it('keeps the copies of elements apart that already share uuids', () => {
      const shared = createSCLDoc(`
        <Substation name="S1"><VoltageLevel name="V1">
          <Bay name="B1"><ConductingEquipment name="Q1">${terminal('T1', 'S1/V1/B1/L', 'u1')}</ConductingEquipment>
            <ConnectivityNode name="L" pathName="S1/V1/B1/L"/></Bay>
          <Bay name="B2"><ConductingEquipment name="Q1">${terminal('T1', 'S1/V1/B2/L', 'u1')}</ConductingEquipment>
            <ConnectivityNode name="L" pathName="S1/V1/B2/L"/></Bay>
        </VoltageLevel></Substation>`);
      const [first, second] = terminalUuids(
        copyElementForPlacement(shared.querySelector('VoltageLevel')!, shared),
      );
      expect(first).to.not.equal(second);
    });
  });
});
