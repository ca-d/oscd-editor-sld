import type { Point } from '../../foundations/geometry.js';
import { type ConnectivityNodeContext } from './connectivity-node.js';
import type { SldArtifactDescriptor } from './artifact.js';
import { type Highlight } from './highlight.js';
export type BusBarContext = ConnectivityNodeContext & {
    highlight: Highlight[];
};
type BusBarRenderState = {
    diagramElementId?: string;
    dimensions: Point;
    highlightedStyle: string;
    position: Point;
};
type BusBarRenderActions = {
    onClick: () => void;
};
export declare const busBarArtifact: SldArtifactDescriptor<BusBarRenderState, BusBarRenderActions, BusBarContext>;
export {};
