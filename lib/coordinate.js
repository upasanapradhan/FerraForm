const defaultConfig = require('../config');

const SPEED_FEEDRATES = {
  1: 500,
  2: 1000,
  3: 1500,
  4: 2250,
  5: 3000
};

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function roundMm(value) {
  return Math.round(value * 100) / 100;
}

function speedToFeedrate(speed) {
  const normalized = clamp(Number(speed) || 3, 1, 5);
  return SPEED_FEEDRATES[normalized] || SPEED_FEEDRATES[3];
}

function canvasPointToPlotter(point, config = defaultConfig) {
  const source = Array.isArray(point)
    ? { x: point[0], y: point[1] }
    : point;
  const x = Number(source.x);
  const y = Number(source.y);
  const plotX = (x / config.canvasWidth) * config.bedWidth;
  const plotY = config.bedHeight - (y / config.canvasHeight) * config.bedHeight;

  return {
    x: roundMm(clamp(plotX, 0, config.bedWidth)),
    y: roundMm(clamp(plotY, 0, config.bedHeight))
  };
}

function canvasPathToPlotterPath(points, config = defaultConfig) {
  return points.map((point) => canvasPointToPlotter(point, config));
}

function distanceMm(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

function pointsToGcode(points, feedrate, command = 'G1') {
  return points.map((point) => `${command} X${point.x} Y${point.y} F${feedrate}`);
}

module.exports = {
  SPEED_FEEDRATES,
  canvasPointToPlotter,
  canvasPathToPlotterPath,
  distanceMm,
  pointsToGcode,
  speedToFeedrate
};
