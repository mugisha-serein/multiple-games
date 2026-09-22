'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { RoomManager, sendTo } = require('./room');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function serveStatic(req, res) {
  let urlPath = req.url.split('?')[0];
  if (urlPath === '/') urlPath = '/index.html';
  const normalized = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(PUBLIC_DIR, normalized);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

function createApp(options = {}) {
  const manager = new RoomManager(options);
  const server = http.createServer((req, res) => serveStatic(req, res));
  const wss = new WebSocketServer({ server });

  wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.player = null;

    ws.on('pong', () => {
      ws.isAlive = true;
      const room = manager.roomForSocket(ws);
      if (room) {
        const slot = room.slots[ws.player.symbol];
        if (slot) slot.lastPong = Date.now();
      }
    });

    ws.on('message', (data) => {
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        sendTo(ws, { type: 'error', code: 'MALFORMED', message: 'Malformed request.' });
        return;
      }
      manager.handleMessage(ws, msg);
    });

    ws.on('close', () => manager.handleDisconnect(ws));
    ws.on('error', () => {
      /* handled via close */
    });
  });

  const pingIntervalMs = options.pingInterval ?? 15000;
  const gcIntervalMs = options.gcInterval ?? 60000;

  const heartbeat =
    pingIntervalMs > 0
      ? setInterval(() => {
          for (const ws of wss.clients) {
            if (ws.isAlive === false) {
              ws.terminate();
              continue;
            }
            ws.isAlive = false;
            ws.ping();
          }
        }, pingIntervalMs)
      : null;

  const gcTimer =
    gcIntervalMs > 0
      ? setInterval(() => manager.gc(), gcIntervalMs)
      : null;

  function close() {
    if (heartbeat) clearInterval(heartbeat);
    if (gcTimer) clearInterval(gcTimer);
    for (const ws of wss.clients) {
      ws.terminate();
    }
    return new Promise((resolve) => {
      wss.close(() => {
        server.close(() => resolve());
      });
    });
  }

  return { server, wss, manager, close };
}

function startServer(port = 0, options = {}) {
  const app = createApp(options);
  return new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(port, () => {
      const actualPort = app.server.address().port;
      resolve({
        ...app,
        port: actualPort,
        close: async () => {
          await app.close();
        },
      });
    });
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  startServer(port)
    .then((app) => {
      console.log(`Tic-Tac-Toe server listening on http://localhost:${app.port}`);
    })
    .catch((err) => {
      console.error('Failed to start server:', err);
      process.exit(1);
    });
}

module.exports = { createApp, startServer };
