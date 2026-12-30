import { html } from 'lit';
import { expect, fixture, waitUntil } from '@open-wc/testing';
import { identity } from '@openscd/scl-lib';

import { SldTypicalsPanel } from './sld-typicals-panel.js';
import { SldSubstationViewer } from '../sld-substation-viewer.js';
import { createSCLDoc, findSubstationSvgRoot, gridPosToViewportCoords } from '../test-helpers.js';

import type { OscdDialog } from '@omicronenergy/oscd-ui/dialog/OscdDialog.js';
import type { OscdOutlinedSelect } from '@omicronenergy/oscd-ui/select/OscdOutlinedSelect.js';
import type { StartInteractionEvent } from '../foundations/events.js';

if (!customElements.get('sld-typicals-panel')) {
  customElements.define('sld-typicals-panel', SldTypicalsPanel);
}

const layout = (attrs: string) =>
  `<Private type="OpenSCD-SLD-Layout"><smth:SLDAttributes ${attrs}/></Private>`;

const substation = (name: string) => `<Substation name="${name}">
  ${layout('smth:w="20" smth:h="12"')}
  <VoltageLevel name="V1">
    ${layout('smth:x="1" smth:y="1" smth:w="18" smth:h="10"')}
    <Bay name="B1">
      ${layout('smth:x="2" smth:y="2" smth:w="6" smth:h="6"')}
      <ConductingEquipment name="Q1" type="CBR">${layout('smth:x="4" smth:y="4"')}</ConductingEquipment>
    </Bay>
  </VoltageLevel>
</Substation>`;

const library = () => createSCLDoc(`${substation('S1')}${substation('S2')}`);

const withoutLayout = () =>
  createSCLDoc('<Substation name="S1"><VoltageLevel name="V1"/></Substation>');

describe('SldTypicalsPanel', () => {
  let panel: SldTypicalsPanel;

  async function open(
    docs: Record<string, XMLDocument>,
    docName = 'edited.scd',
  ): Promise<void> {
    panel = await fixture(
      html`<sld-typicals-panel
        .docs=${docs}
        .docName=${docName}
      ></sld-typicals-panel>`,
    );
    await panel.show();
  }

  const query = <T extends Element>(selector: string) =>
    panel.shadowRoot!.querySelector<T>(selector);
  const viewers = () =>
    Array.from(
      panel.shadowRoot!.querySelectorAll<SldSubstationViewer>(
        'sld-substation-viewer',
      ),
    );
  const dialog = () => query<OscdDialog>('oscd-dialog')!;
  const options = () =>
    Array.from(panel.shadowRoot!.querySelectorAll('oscd-select-option')).map(
      option => option.getAttribute('value'),
    );

  async function mouse(
    type: string,
    viewer: SldSubstationViewer,
    cell: [number, number],
  ): Promise<void> {
    const svg = findSubstationSvgRoot(viewer);
    const [clientX, clientY] = gridPosToViewportCoords(svg, ...cell);
    svg.dispatchEvent(
      new MouseEvent(type, { clientX, clientY, bubbles: true, composed: true }),
    );
    await panel.updateComplete;
    await viewer.updateComplete;
  }

  it('offers the other open SCL documents', async () => {
    await open({
      'edited.scd': library(),
      'b.SSD': library(),
      'notes.xml': library(),
      'c.icd': library(),
    });

    expect(options()).to.deep.equal(['b.SSD', 'c.icd']);
    expect(query<OscdOutlinedSelect>('oscd-outlined-select')!.value).to.equal(
      'b.SSD',
    );
  });

  it('explains that there is nothing to copy from without another SCL document', async () => {
    await open({ 'edited.scd': library(), 'notes.txt': library() });

    expect(query('oscd-outlined-select')).to.be.null;
    expect(query('[slot="content"]')!.textContent).to.contain(
      'No other SCL file is open',
    );
  });

  it('explains that a document without a single line diagram has nothing to copy', async () => {
    await open({ 'plain.scd': withoutLayout() });

    expect(viewers()).to.be.empty;
    expect(query('[slot="content"]')!.textContent).to.contain(
      'plain.scd has no single line diagram',
    );
  });

  it('draws every substation of the chosen document read-only', async () => {
    const doc = library();
    await open({ 'lib.scd': doc });

    expect(viewers().map(viewer => viewer.substation)).to.deep.equal(
      Array.from(doc.querySelectorAll('Substation')),
    );
    expect(viewers()[0].interaction.mode).to.equal('locked');
  });

  it('remembers the chosen document while it stays open', async () => {
    const chosen = library();
    await open({ 'a.scd': library(), 'b.scd': chosen });
    const select = query<OscdOutlinedSelect>('oscd-outlined-select')!;

    select.select('b.scd');
    select.dispatchEvent(new Event('change'));
    await panel.updateComplete;
    expect(viewers()[0].doc).to.equal(chosen);

    panel.docs = { 'a.scd': library(), 'b.scd': chosen, 'c.scd': library() };
    await panel.updateComplete;
    expect(viewers()[0].doc).to.equal(chosen);

    const first = library();
    panel.docs = { 'a.scd': first };
    await panel.updateComplete;
    expect(viewers()[0].doc).to.equal(first);
  });

  it('highlights what a click would copy', async () => {
    const doc = library();
    await open({ 'lib.scd': doc });
    const [viewer] = viewers();

    await mouse('mousemove', viewer, [4, 4]);
    expect(viewer.highlight.map(({ id }) => id)).to.deep.equal([
      `${identity(doc.querySelector('ConductingEquipment')!)}`,
    ]);

    await mouse('mousemove', viewer, [3, 6]);
    expect(viewer.highlight.map(({ id }) => id)).to.deep.equal([
      `${identity(doc.querySelector('Bay')!)}`,
    ]);
    expect(viewers()[1].highlight).to.be.empty;

    viewer.dispatchEvent(new MouseEvent('mouseleave'));
    await panel.updateComplete;
    expect(viewer.highlight).to.be.empty;
  });

  it('closes and starts placing a copy of what is clicked, grabbed where it was clicked', async () => {
    const doc = library();
    await open({ 'lib.scd': doc });
    const intents: StartInteractionEvent[] = [];
    panel.addEventListener('oscd-sld-start-interaction', event =>
      intents.push(event as StartInteractionEvent),
    );

    await mouse('click', viewers()[1], [3, 6]);
    await waitUntil(() => intents.length > 0);

    expect(dialog().open).to.be.false;
    const { element, ...intent } = intents[0].detail as {
      element: Element;
    };
    expect(element).to.equal(doc.querySelector('Substation[name="S2"] Bay'));
    expect(intent).to.deep.equal({
      mode: 'placing',
      copy: true,
      offset: [1, 4],
    });
  });

  it('ignores clicks outside of all pickable elements', async () => {
    await open({ 'lib.scd': library() });
    const intents: Event[] = [];
    panel.addEventListener('oscd-sld-start-interaction', event =>
      intents.push(event),
    );

    await mouse('click', viewers()[0], [0, 0]);

    expect(dialog().open).to.be.true;
    expect(intents).to.be.empty;
  });
});
