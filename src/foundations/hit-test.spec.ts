import { expect } from '@open-wc/testing';

import { elementAt } from './hit-test.js';
import { createSCLDoc } from '../test-helpers.js';

const layout = (attrs: string) =>
  `<Private type="OpenSCD-SLD-Layout"><smth:SLDAttributes ${attrs}/></Private>`;

const doc = createSCLDoc(`
  <Substation name="S1">
    ${layout('smth:w="50" smth:h="25"')}
    <VoltageLevel name="V1">
      ${layout('smth:x="1" smth:y="1" smth:w="20" smth:h="20"')}
      <Bay name="B1">
        ${layout('smth:x="2" smth:y="2" smth:w="10" smth:h="10"')}
        <ConductingEquipment name="Q1" type="CBR">
          ${layout('smth:x="4" smth:y="4"')}
        </ConductingEquipment>
        <PowerTransformer name="T1" type="PTR">
          ${layout('smth:x="8" smth:y="4"')}
          <TransformerWinding name="W1" type="PTW"/>
          <TransformerWinding name="W2" type="PTW"/>
        </PowerTransformer>
      </Bay>
      <Bay name="BB1">
        ${layout('smth:x="2" smth:y="14" smth:w="10" smth:h="1"')}
        <ConnectivityNode name="L" pathName="S1/V1/BB1/L">
          <Private type="OpenSCD-SLD-Layout">
            <smth:Section smth:bus="true">
              <smth:Vertex smth:x="2.5" smth:y="14.5"/>
              <smth:Vertex smth:x="11.5" smth:y="14.5"/>
            </smth:Section>
          </Private>
        </ConnectivityNode>
      </Bay>
      <Private type="OpenSCD-SLD-Layout">
        <smth:Reference smth:type="IED" smth:id="IED1">
          <smth:SLDAttributes smth:x="15" smth:y="15"/>
        </smth:Reference>
      </Private>
    </VoltageLevel>
  </Substation>`);
const substation = doc.querySelector('Substation')!;
const named = (name: string) => doc.querySelector(`[name="${name}"]`);

describe('elementAt', () => {
  it('picks the conducting equipment in its cell', () => {
    expect(elementAt(substation, [4.2, 4.9])).to.equal(named('Q1'));
  });

  it('picks a transformer anywhere on its windings', () => {
    expect(elementAt(substation, [8.5, 4.5])).to.equal(named('T1'));
    expect(elementAt(substation, [8.5, 5.5])).to.equal(named('T1'));
  });

  it('picks a bus bar', () => {
    expect(elementAt(substation, [7, 14.5])).to.equal(named('BB1'));
  });

  it('picks the bay around equipment', () => {
    expect(elementAt(substation, [5.5, 4.5])).to.equal(named('B1'));
  });

  it('picks the voltage level outside of its bays, also under an IED', () => {
    expect(elementAt(substation, [15.5, 15.5])).to.equal(named('V1'));
  });

  it('picks nothing outside of all voltage levels', () => {
    expect(elementAt(substation, [30, 3])).to.be.undefined;
  });

  it('excludes the right and bottom edges of an element', () => {
    expect(elementAt(substation, [5, 4.5])).to.equal(named('B1'));
    expect(elementAt(substation, [21, 3])).to.be.undefined;
  });
});
