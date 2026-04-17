const test = require('node:test');
const assert = require('node:assert/strict');

const config = require('../config');
const {
  canvasPointToPlotter,
  speedToFeedrate
} = require('../lib/coordinate');

test('canvas origin maps to top-left of plotter bed with Y flipped', () => {
  assert.deepEqual(canvasPointToPlotter({ x: 0, y: 0 }, config), { x: 0, y: 160 });
});

test('canvas bottom-right maps to bottom-right of plotter bed', () => {
  assert.deepEqual(canvasPointToPlotter({ x: 318, y: 424 }, config), { x: 160, y: 0 });
});

test('canvas center maps to plotter center', () => {
  assert.deepEqual(canvasPointToPlotter({ x: 159, y: 212 }, config), { x: 80, y: 80 });
});

test('speed 3 maps to 1500 mm/min', () => {
  assert.equal(speedToFeedrate(3), 1500);
});
