/**
 * Placement-clone construction.
 *
 * Building the stand-alone preview copy for a copy-placement is an edit-model
 * concern (UUID reassignment, connectivity pruning), not a rendering one: the
 * view merely decides *that* a copy should happen (e.g. shift-click) and emits
 * a `copy` placement intent; the editor calls this to construct the clone. It
 * therefore lives outside the viewer-safe `sld-placement.ts` (which holds only
 * the read-only placement/resize validation rules).
 */
/**
 * Deep-copies an SCL element, from `doc` or from any other document, into a
 * stand-alone preview copy in `doc` suitable for placement: it leaves out IED
 * references and the connectivity to what is not copied along, writes the SLD
 * layout with the prefix `doc` uses, and assigns fresh terminal/vertex UUIDs
 * so the copy can be positioned without colliding with the source topology.
 */
export declare function copyElementForPlacement(element: Element, doc: XMLDocument): Element;
