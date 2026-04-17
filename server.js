const express = require('express');
const http = require('http');
const path = require('path');
const WebSocket = require('ws');
const { SerialPort } = require('serialport');
const { ReadlineParser } = require('@serialport/parser-readline');

const config = require('./config');
const {
  canvasPathToPlotterPath,
  canvasPointToPlotter,
  distanceMm,
  speedToFeedrate
} = require('./lib/coordinate');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server, path: '/ws' });

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

let serialPort = null;
let serialParser = null;
let serialReady = false;
let serialConnecting = false;
let reconnectTimer = null;
let activeCommand = null;
const commandQueue = [];
let plotterStatus = 'disconnected';
let magnetPosition = { x: null, y: null };
let pieces = [];

function broadcast(message) {
  const payload = JSON.stringify(message);
  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  });
}

function broadcastStatus() {
  broadcast({
    type: 'status',
    plotter: plotterStatus,
    magnet: magnetPosition
  });
}

function setPlotterStatus(status) {
  plotterStatus = status;
  broadcastStatus();
}

function setMagnetPosition(point) {
  magnetPosition = {
    x: point ? point.x : null,
    y: point ? point.y : null
  };
  broadcastStatus();
}

function closeSerial(reason) {
  serialReady = false;
  activeCommand = null;
  if (serialPort && serialPort.isOpen) {
    try {
      serialPort.close();
    } catch (error) {
      console.warn('Failed to close serial port cleanly:', error.message);
    }
  }
  serialPort = null;
  serialParser = null;
  setPlotterStatus(reason || 'disconnected');
  scheduleReconnect();
}

function scheduleReconnect() {
  if (reconnectTimer) {
    return;
  }
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectSerial();
  }, 3000);
}

function finishActiveCommand(err) {
  if (!activeCommand) {
    return;
  }

  if (err) {
    activeCommand.reject(err);
  } else {
    activeCommand.resolve();
  }

  activeCommand = null;
}

function handleSerialLine(line) {
  const trimmed = String(line).trim();
  if (!trimmed) {
    return;
  }

  if (/^ok\b/i.test(trimmed)) {
    finishActiveCommand();
    processNextCommand();
    return;
  }

  if (/^error\b/i.test(trimmed)) {
    setPlotterStatus('error');
    finishActiveCommand(new Error(trimmed));
    processNextCommand();
    return;
  }

  if (/^busy\b/i.test(trimmed)) {
    setPlotterStatus('moving');
    return;
  }

  console.log('[plotter]', trimmed);
}

function processNextCommand() {
  if (activeCommand || !serialReady) {
    if (!activeCommand && !commandQueue.length && serialReady) {
      setPlotterStatus('ready');
    }
    return;
  }

  const next = commandQueue.shift();
  if (!next) {
    setPlotterStatus('ready');
    return;
  }

  activeCommand = next;
  setPlotterStatus('moving');
  setMagnetPosition(next.target || magnetPosition);

  serialPort.write(`${next.command}\n`, (error) => {
    if (error) {
      setPlotterStatus('error');
      finishActiveCommand(error);
      processNextCommand();
    }
  });
}

function queueCommand(command, target = null) {
  return new Promise((resolve, reject) => {
    commandQueue.push({ command, target, resolve, reject });
    processNextCommand();
  });
}

async function enqueueGcodePoint(point, speed) {
  const feedrate = speedToFeedrate(speed);
  const command = `G1 X${point.x} Y${point.y} F${feedrate}`;
  await queueCommand(command, point);
}

let liveBuffer = [];
let liveFlushTimer = null;
let lastQueuedPoint = null;
let liveLastSentAt = 0;
const liveIntervalMs = 50;
const liveMinDistanceMm = 2;

function queueLivePoint(point, speed) {
  const plotterPoint = canvasPointToPlotter(point, config);
  const referencePoint = lastQueuedPoint || magnetPosition;

  if (referencePoint && referencePoint.x !== null && referencePoint.y !== null) {
    if (distanceMm(plotterPoint, referencePoint) < liveMinDistanceMm) {
      return;
    }
  }

  liveBuffer.push({ point: plotterPoint, speed: speed || 3 });
  lastQueuedPoint = plotterPoint;

  if (!liveFlushTimer) {
    liveFlushTimer = setInterval(flushLiveBuffer, liveIntervalMs);
  }
}

async function flushLiveBuffer() {
  if (!serialReady || activeCommand || !liveBuffer.length) {
    if (!liveBuffer.length && liveFlushTimer) {
      clearInterval(liveFlushTimer);
      liveFlushTimer = null;
    }
    return;
  }

  const now = Date.now();
  if (now - liveLastSentAt < liveIntervalMs) {
    return;
  }

  const next = liveBuffer.shift();
  liveLastSentAt = now;
  await enqueueGcodePoint(next.point, next.speed).catch((error) => {
    console.error('Failed to send live point:', error.message);
  });

  if (!liveBuffer.length && liveFlushTimer) {
    clearInterval(liveFlushTimer);
    liveFlushTimer = null;
  }
}

async function runPath(points, speed) {
  const feedrate = speedToFeedrate(speed);
  const plotterPoints = canvasPathToPlotterPath(points, config);

  for (const point of plotterPoints) {
    await queueCommand(`G1 X${point.x} Y${point.y} F${feedrate}`, point);
  }
}

function connectSerial() {
  if (serialConnecting || serialReady) {
    return;
  }

  serialConnecting = true;
  setPlotterStatus('disconnected');

  try {
    serialPort = new SerialPort({
      path: config.plotterPort,
      baudRate: config.baudRate,
      autoOpen: false
    });
  } catch (error) {
    serialConnecting = false;
    setPlotterStatus('error');
    console.error('Unable to create serial port:', error.message);
    scheduleReconnect();
    return;
  }

  serialParser = serialPort.pipe(new ReadlineParser({ delimiter: '\n' }));
  serialParser.on('data', handleSerialLine);

  serialPort.once('open', () => {
    serialConnecting = false;
    serialReady = true;
    setPlotterStatus('ready');
    processNextCommand();
  });

  serialPort.on('close', () => {
    serialConnecting = false;
    closeSerial('disconnected');
  });

  serialPort.on('error', (error) => {
    serialConnecting = false;
    console.error('Serial error:', error.message);
    setPlotterStatus('error');
    closeSerial('disconnected');
  });

  serialPort.open((error) => {
    if (error) {
      serialConnecting = false;
      console.error('Failed to open serial port:', error.message);
      setPlotterStatus('error');
      closeSerial('disconnected');
    }
  });
}

wss.on('connection', (socket) => {
  socket.send(JSON.stringify({
    type: 'status',
    plotter: plotterStatus,
    magnet: magnetPosition
  }));

  socket.on('message', async (raw) => {
    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch (error) {
      socket.send(JSON.stringify({ type: 'status', plotter: 'error', magnet: magnetPosition }));
      return;
    }

    try {
      switch (message.type) {
        case 'home':
          await queueCommand('G28', { x: 0, y: 0 });
          setMagnetPosition({ x: 0, y: 0 });
          break;
        case 'move':
          queueLivePoint({ x: message.x, y: message.y }, message.speed);
          break;
        case 'runPath':
          await runPath(Array.isArray(message.points) ? message.points : [], message.speed);
          break;
        case 'stop':
          commandQueue.length = 0;
          liveBuffer.length = 0;
          if (liveFlushTimer) {
            clearInterval(liveFlushTimer);
            liveFlushTimer = null;
          }
          activeCommand = null;
          setPlotterStatus(serialReady ? 'ready' : 'disconnected');
          break;
        default:
          socket.send(JSON.stringify({ type: 'status', plotter: plotterStatus, magnet: magnetPosition }));
          break;
      }
    } catch (error) {
      console.error('Command failed:', error.message);
      setPlotterStatus('error');
    }
  });
});

app.post('/pieces', (req, res) => {
  pieces = Array.isArray(req.body && req.body.pieces) ? req.body.pieces : [];
  res.json({ ok: true, count: pieces.length });
});

app.get('/api/status', (_req, res) => {
  res.json({
    plotter: plotterStatus,
    magnet: magnetPosition,
    pieces
  });
});

app.get('/api/home', async (_req, res) => {
  try {
    await queueCommand('G28', { x: 0, y: 0 });
    setMagnetPosition({ x: 0, y: 0 });
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

server.listen(3000, () => {
  console.log('FerraForm server listening on http://localhost:3000');
  connectSerial();
  broadcastStatus();
});
