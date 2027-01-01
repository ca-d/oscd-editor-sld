import { expect } from '@open-wc/testing';

import { SparseGrid } from './sparse-grid.js';

describe('SparseGrid', () => {
  it('reads 0 wherever nothing was set', () => {
    const grid = new SparseGrid(100000);

    expect(grid.get(0, 0)).to.equal(0);
    expect(grid.get(99999, 49999)).to.equal(0);
    expect(grid.bounds()).to.be.undefined;
  });

  it('keeps what was set, also across tiles and far apart', () => {
    const grid = new SparseGrid(100000);
    grid.set(3, 4, 1);
    grid.set(63, 64, 2);
    grid.set(64, 63, 3);
    grid.set(99999, 49999, 4);

    expect([
      grid.get(3, 4),
      grid.get(63, 64),
      grid.get(64, 63),
      grid.get(99999, 49999),
      grid.get(4, 3),
    ]).to.deep.equal([1, 2, 3, 4, 0]);
  });

  it('bounds the cells set to something other than 0', () => {
    const grid = new SparseGrid(1000);
    grid.set(10, 20, 0);
    grid.set(30, 5, 2);
    grid.set(7, 40, 1);

    expect(grid.bounds()).to.deep.equal([7, 5, 30, 40]);
  });

  it('visits every cell that is not 0', () => {
    const grid = new SparseGrid(1000);
    grid.set(1, 2, 5);
    grid.set(700, 300, 6);
    grid.set(700, 300, 0);
    grid.set(65, 0, 7);
    const visited: number[][] = [];
    grid.forEach((ix, iy, value) => visited.push([ix, iy, value]));

    expect(visited).to.have.deep.members([
      [1, 2, 5],
      [65, 0, 7],
    ]);
  });
});
