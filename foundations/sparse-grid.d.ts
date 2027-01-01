/** An inclusive range of cells: `[minX, minY, maxX, maxY]`. */
export type CellBox = [number, number, number, number];
/**
 * A grid of bytes that are 0 unless set. Only the square tiles that something
 * was set in are stored, so memory and time follow what the grid holds rather
 * than how large it is.
 */
export declare class SparseGrid {
    private readonly tiles;
    private readonly tileCols;
    private minX;
    private minY;
    private maxX;
    private maxY;
    /** @param cols - number of columns; cells lie at `0 <= ix < cols`, `0 <= iy` */
    constructor(cols: number);
    private key;
    private static offset;
    get(ix: number, iy: number): number;
    set(ix: number, iy: number, value: number): void;
    /** Calls `visit` for every cell that is not 0. */
    forEach(visit: (ix: number, iy: number, value: number) => void): void;
    /** The cells that were ever set to something other than 0, if any. */
    bounds(): CellBox | undefined;
}
