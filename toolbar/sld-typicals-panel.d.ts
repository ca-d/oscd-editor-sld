import { LitElement } from 'lit';
import { OscdDialog } from '@omicronenergy/oscd-ui/dialog/OscdDialog.js';
import { OscdOutlinedSelect } from '@omicronenergy/oscd-ui/select/OscdOutlinedSelect.js';
import { OscdSelectOption } from '@omicronenergy/oscd-ui/select/OscdSelectOption.js';
import { OscdTextButton } from '@omicronenergy/oscd-ui/button/OscdTextButton.js';
import { SldSubstationViewer } from '../sld-substation-viewer.js';
declare const SldTypicalsPanel_base: typeof LitElement & import("@open-wc/dedupe-mixin").Constructor<import("@open-wc/scoped-elements/types.js").ScopedElementsHost> & import("@open-wc/scoped-elements/types.js").ScopedElementsHostConstructor;
/**
 * A modal panel offering the Substations of the other open SCL documents as
 * typicals. Hovering a Voltage Level, Bay, bus bar, transformer or piece of
 * Conducting Equipment there highlights it; clicking it closes the panel and
 * starts placing a copy of it, grabbed where it was clicked.
 */
export declare class SldTypicalsPanel extends SldTypicalsPanel_base {
    static scopedElements: {
        'oscd-dialog': typeof OscdDialog;
        'oscd-outlined-select': typeof OscdOutlinedSelect;
        'oscd-select-option': typeof OscdSelectOption;
        'oscd-text-button': typeof OscdTextButton;
        'sld-substation-viewer': typeof SldSubstationViewer;
    };
    /** The open documents by name, as OpenSCD provides them to plugins. */
    docs: Record<string, XMLDocument>;
    /** The name of the edited document, which is not offered. */
    docName?: string;
    private open;
    private selectedName?;
    private hovered?;
    /** Bumped on every opening, so the diagrams show the documents as they are now. */
    private openings;
    private dialog;
    private get sourceNames();
    /** The chosen document while it is open, and the first one otherwise. */
    private get sourceName();
    show(): Promise<void>;
    private pickAt;
    private pick;
    private renderSubstations;
    private renderContent;
    render(): import("lit-html").TemplateResult<1>;
    static styles: import("lit").CSSResult[];
}
export {};
