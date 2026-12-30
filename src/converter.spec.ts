import { expect } from '@open-wc/testing';
import { XMLEditor } from '@omicronenergy/oscd-editor';

import { convertSldLayout } from './converter.js';
import { getSLDAttributes } from './foundations/sld-attributes.js';
import { sldNs } from './foundations.js';

const legacyBay = (name: string, uuid: string) => `
  <Bay name="${name}">
    <ConductingEquipment name="Q1" type="CBR">
      <Terminal esld:uuid="${uuid}" name="T1" connectivityNode="S1/V1/${name}/L1"
        substationName="S1" voltageLevelName="V1" bayName="${name}" cNodeName="L1"/>
    </ConductingEquipment>
    <ConnectivityNode name="L1" pathName="S1/V1/${name}/L1">
      <Private type="Transpower-SLD-Vertices">
        <esld:Section>
          <esld:Vertex esld:x="1" esld:y="1" esld:uuid="${uuid}"/>
          <esld:Vertex esld:x="1" esld:y="5"/>
        </esld:Section>
      </Private>
    </ConnectivityNode>
  </Bay>`;

function convert(bays: string) {
  const doc = new DOMParser().parseFromString(
    `<SCL xmlns="http://www.iec.ch/61850/2003/SCL" xmlns:esld="https://transpower.co.nz/SCL/SSD/SLD/v0">
      <Substation name="S1"><VoltageLevel name="V1">${bays}</VoltageLevel></Substation>
    </SCL>`,
    'application/xml',
  );
  new XMLEditor().commit(convertSldLayout(doc, 'eosld'));
  return Array.from(doc.querySelectorAll('Bay')).map(bay => ({
    terminal: getSLDAttributes(bay.querySelector('Terminal')!, 'uuid'),
    wireEnd: getSLDAttributes(
      bay.getElementsByTagNameNS(sldNs, 'Vertex')[0],
      'uuid',
    ),
  }));
}

describe('convertSldLayout', () => {
  it('keeps unique terminal uuids', () => {
    const [first, second] = convert(legacyBay('B1', 'u1') + legacyBay('B2', 'u2'));

    expect(first).to.deep.equal({ terminal: 'u1', wireEnd: 'u1' });
    expect(second).to.deep.equal({ terminal: 'u2', wireEnd: 'u2' });
  });

  it('gives terminals that share a uuid, and their wire ends, new ones', () => {
    const [first, second, third] = convert(
      legacyBay('B1', 'u1') + legacyBay('B2', 'u1') + legacyBay('B3', 'u1'),
    );

    expect(first).to.deep.equal({ terminal: 'u1', wireEnd: 'u1' });
    [second, third].forEach(({ terminal, wireEnd }) => {
      expect(terminal).to.be.a('string').and.not.equal('u1');
      expect(wireEnd).to.equal(terminal);
    });
    expect(second.terminal).to.not.equal(third.terminal);
  });
});
