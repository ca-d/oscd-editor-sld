import { expect } from '@open-wc/testing';

import { draggedBusBarRect } from './bus-bar-drag.js';

describe('draggedBusBarRect', () => {
  it('runs along the longer distance from the anchor to the cursor', () => {
    expect(draggedBusBarRect([3, 4], [7, 5])).to.deep.equal([3, 4, 5, 1]);
    expect(draggedBusBarRect([7, 4], [3, 5])).to.deep.equal([3, 4, 5, 1]);
    expect(draggedBusBarRect([3, 4], [4, 8])).to.deep.equal([3, 4, 1, 5]);
    expect(draggedBusBarRect([3, 8], [4, 4])).to.deep.equal([3, 4, 1, 5]);
  });

  it('is two cells long at least', () => {
    expect(draggedBusBarRect([3, 4], [3, 4])).to.deep.equal([3, 4, 2, 1]);
    expect(draggedBusBarRect([3, 4], [2, 4])).to.deep.equal([2, 4, 2, 1]);
  });
});
