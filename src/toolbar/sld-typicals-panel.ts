import { LitElement, css, html, nothing } from 'lit';
import { property, query, state } from 'lit/decorators.js';
import { ScopedElementsMixin } from '@open-wc/scoped-elements/lit-element.js';
import { identity } from '@openscd/scl-lib';

import { OscdDialog } from '@omicronenergy/oscd-ui/dialog/OscdDialog.js';
import { OscdOutlinedSelect } from '@omicronenergy/oscd-ui/select/OscdOutlinedSelect.js';
import { OscdSelectOption } from '@omicronenergy/oscd-ui/select/OscdSelectOption.js';
import { OscdTextButton } from '@omicronenergy/oscd-ui/button/OscdTextButton.js';

import { SldSubstationViewer } from '../sld-substation-viewer.js';
import { hasPrivateLayout } from '../converter.js';
import { elementAt } from '../foundations/hit-test.js';
import { attributes } from '../foundations/sld-attributes.js';
import { newStartInteractionEvent } from '../foundations/events.js';
import { sldThemeStyles } from '../theme.js';

import type { Highlight } from '../drawing/artifacts/highlight.js';
import type { Point } from '../foundations/geometry.js';

const sclFileName = /\.(scd|ssd|icd|cid|iid|sed|isd|scl)$/i;

const gridSize = 16;

const noHighlight: Highlight[] = [];

const pickStyle = {
  fill: 'var(--oscd-secondary)',
  fillOpacity: 0.25,
  stroke: 'var(--oscd-secondary)',
  strokeWidth: 0.06,
};

/**
 * A modal panel offering the Substations of the other open SCL documents as
 * typicals. Hovering a Voltage Level, Bay, bus bar, transformer or piece of
 * Conducting Equipment there highlights it; clicking it closes the panel and
 * starts placing a copy of it, grabbed where it was clicked.
 */
export class SldTypicalsPanel extends ScopedElementsMixin(LitElement) {
  static scopedElements = {
    'oscd-dialog': OscdDialog,
    'oscd-outlined-select': OscdOutlinedSelect,
    'oscd-select-option': OscdSelectOption,
    'oscd-text-button': OscdTextButton,
    'sld-substation-viewer': SldSubstationViewer,
  };

  /** The open documents by name, as OpenSCD provides them to plugins. */
  @property({ attribute: false })
  docs: Record<string, XMLDocument> = {};

  /** The name of the edited document, which is not offered. */
  @property()
  docName?: string;

  @state()
  private open = false;

  @state()
  private selectedName?: string;

  @state()
  private hovered?: Element;

  /** Bumped on every opening, so the diagrams show the documents as they are now. */
  @state()
  private openings = 0;

  @query('oscd-dialog')
  private dialog!: OscdDialog;

  private get sourceNames(): string[] {
    return Object.keys(this.docs).filter(
      name => name !== this.docName && sclFileName.test(name),
    );
  }

  /** The chosen document while it is open, and the first one otherwise. */
  private get sourceName(): string | undefined {
    const names = this.sourceNames;
    return this.selectedName && names.includes(this.selectedName)
      ? this.selectedName
      : names[0];
  }

  async show(): Promise<void> {
    this.open = true;
    this.openings += 1;
    await this.updateComplete;
    await this.dialog.show();
  }

  private pickAt(
    event: MouseEvent,
  ): { element: Element; cell: Point } | undefined {
    const viewer = event.currentTarget as SldSubstationViewer;
    if (!event.composedPath().includes(viewer.sld)) {
      return undefined;
    }
    const [x, y] = viewer.svgCoordinates(event.clientX, event.clientY);
    const element = elementAt(viewer.substation, [x, y]);
    return element && { element, cell: [Math.floor(x), Math.floor(y)] };
  }

  private async pick(event: MouseEvent): Promise<void> {
    const picked = this.pickAt(event);
    if (!picked) {
      return;
    }
    const {
      element,
      cell: [x, y],
    } = picked;
    const {
      pos: [elementX, elementY],
    } = attributes(element);
    await this.dialog.close();
    this.dispatchEvent(
      newStartInteractionEvent({
        mode: 'placing',
        element,
        copy: true,
        offset: [x - elementX, y - elementY],
      }),
    );
  }

  private renderSubstations(doc: XMLDocument) {
    return Array.from(doc.querySelectorAll(':root > Substation')).map(
      substation =>
        html`<sld-substation-viewer
          .doc=${doc}
          .substation=${substation}
          .docVersion=${this.openings}
          .gridSize=${gridSize}
          .showLabels=${true}
          .showIeds=${false}
          .highlight=${this.hovered?.closest('Substation') === substation
            ? [{ id: `${identity(this.hovered!)}`, style: pickStyle }]
            : noHighlight}
          @mousemove=${(event: MouseEvent) => {
            this.hovered = this.pickAt(event)?.element;
          }}
          @mouseleave=${() => {
            this.hovered = undefined;
          }}
          @click=${(event: MouseEvent) => this.pick(event)}
          ><h3 slot="header">${substation.getAttribute('name')}</h3></sld-substation-viewer
        >`,
    );
  }

  private renderContent() {
    const names = this.sourceNames;
    const name = this.sourceName;
    if (!name) {
      return html`<p>
        No other SCL file is open. Open the file holding the typicals to copy
        from it.
      </p>`;
    }

    const doc = this.docs[name];
    return html`<oscd-outlined-select
        label="Copy from"
        @change=${(event: Event) => {
          this.selectedName = (event.target as OscdOutlinedSelect).value;
          this.hovered = undefined;
        }}
        >${names.map(
          option =>
            html`<oscd-select-option value=${option} ?selected=${option === name}
              ><div slot="headline">${option}</div></oscd-select-option
            >`,
        )}</oscd-outlined-select
      >
      ${hasPrivateLayout(doc)
        ? this.renderSubstations(doc)
        : html`<p>${name} has no single line diagram to copy from.</p>`}`;
  }

  render() {
    return html`<oscd-dialog
      @closed=${() => {
        this.open = false;
        this.hovered = undefined;
      }}
    >
      <div slot="headline">Typicals</div>
      <div slot="content">${this.open ? this.renderContent() : nothing}</div>
      <div slot="actions">
        <oscd-text-button @click=${() => this.dialog.close()}
          >close</oscd-text-button
        >
      </div>
    </oscd-dialog>`;
  }

  static styles = [
    sldThemeStyles,
    css`
      oscd-dialog {
        max-width: calc(100vw - 48px);
        max-height: calc(100vh - 48px);
      }

      oscd-outlined-select {
        display: block;
        margin-top: 8px;
      }

      h3 {
        margin: 16px 0 4px;
        font-size: 1em;
        font-weight: 500;
      }
    `,
  ];
}
