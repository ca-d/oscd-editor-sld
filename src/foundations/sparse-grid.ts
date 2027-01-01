/** Cells per side of the square tiles a {@link SparseGrid} stores. */
const TILE_BITS = 6;
const TILE = 1 << TILE_BITS;
const TILE_MASK = TILE - 1;

/** An inclusive range of cells: `[minX, minY, maxX, maxY]`. */
export type CellBox = [number, number, number, number];

/**
 * A grid of bytes that are 0 unless set. Only the square tiles that something
 * was set in are stored, so memory and time follow what the grid holds rather
 * than how large it is.
 */
export class SparseGrid {
  private readonly tiles = new Map<number, Uint8Array>();

  private readonly tileCols: number;

  private box?: CellBox;

  /** @param cols - number of columns; cells lie at `0 <= ix < cols`, `0 <= iy` */
  constructor(cols: number) {
    this.tileCols = (cols >> TILE_BITS) + 1;
  }

  private key(ix: number, iy: number): number {
    return (iy >> TILE_BITS) * this.tileCols + (ix >> TILE_BITS);
  }

  private static offset(ix: number, iy: number): number {
    return ((iy & TILE_MASK) << TILE_BITS) | (ix & TILE_MASK);
  }

  get(ix: number, iy: number): number {
    const tile = this.tiles.get(this.key(ix, iy));
    return tile ? tile[SparseGrid.offset(ix, iy)] : 0;
  }

  set(ix: number, iy: number, value: number): void {
    const key = this.key(ix, iy);
    let tile = this.tiles.get(key);
    if (!tile) {
      if (!value) {
        return;
      }
      tile = new Uint8Array(TILE * TILE);
      this.tiles.set(key, tile);
    }
    tile[SparseGrid.offset(ix, iy)] = value;
    if (value) {
      const [x0, y0, x1, y1] = this.box ?? [ix, iy, ix, iy];
      this.box = [
        Math.min(x0, ix),
        Math.min(y0, iy),
        Math.max(x1, ix),
        Math.max(y1, iy),
      ];
    }
  }

  /** Calls `visit` for every cell that is not 0. */
  forEach(visit: (ix: number, iy: number, value: number) => void): void {
    this.tiles.forEach((tile, key) => {
      const tx = (key % this.tileCols) << TILE_BITS;
      const ty = Math.floor(key / this.tileCols) << TILE_BITS;
      tile.forEach((value, offset) => {
        if (value) {
          visit(tx + (offset & TILE_MASK), ty + (offset >> TILE_BITS), value);
        }
      });
    });
  }

  /** The cells that were ever set to something other than 0, if any. */
  bounds(): CellBox | undefined {
    return this.box;
  }
}
