'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocket } = require('ws');
const { startServer } = require('../server/index');

function connect(port) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    ws.messages = [];
    ws.waiters = [];
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      const waiter = ws.waiters.find((w) => w.pred(msg));
      if (waiter) {
        ws.waiters = ws.waiters.filter((w) => w !== waiter);
        waiter.resolve(msg);
      } else {
        ws.messages.push(msg);
      }
    });
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}

function waitMsg(ws, pred, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const index = ws.messages.findIndex(pred);
    if (index >= 0) {
      const [msg] = ws.messages.splice(index, 1);
      resolve(msg);
      return;
    }
    const timer = setTimeout(() => {
      ws.waiters = ws.waiters.filter((w) => w.resolve !== wrappedResolve);
      reject(new Error('Timed out waiting for message'));
    }, timeoutMs);
    const wrappedResolve = (msg) => {
      clearTimeout(timer);
      resolve(msg);
    };
    ws.waiters.push({ pred, resolve: wrappedResolve });
  });
}

function send(ws, msg) {
  ws.send(JSON.stringify(msg));
}

function isOpen(ws) {
  return ws.readyState === WebSocket.OPEN;
}

async function playMove(ws, cell, symbol) {
  send(ws, { type: 'move', cell });
  await waitMsg(
    ws,
    (m) =>
      m.type === 'state' &&
      (m.event === 'move_made' || m.event === 'game_finished') &&
      m.state.board[cell] === symbol,
    3000
  );
}

async function createGame() {
  const wsX = await connect(testServer.port);
  send(wsX, { type: 'create_room' });
  const joinedX = await waitMsg(wsX, (m) => m.type === 'joined');
  const wsO = await connect(testServer.port);
  send(wsO, { type: 'join_room', roomId: joinedX.roomId });
  const joinedO = await waitMsg(wsO, (m) => m.type === 'joined');
  await waitMsg(wsX, (m) => m.type === 'state' && m.event === 'player_joined');
  await waitMsg(wsO, (m) => m.type === 'state' && m.event === 'player_joined');
  send(wsX, { type: 'start_game' });
  const startedX = await waitMsg(wsX, (m) => m.type === 'state' && m.event === 'game_started');
  await waitMsg(wsO, (m) => m.type === 'state' && m.event === 'game_started');
  return { wsX, wsO, joinedX, joinedO, startedX };
}

let testServer;

test.before(async () => {
  testServer = await startServer(0, { pingInterval: 0, gcInterval: 0 });
});

test.after(async () => {
  await testServer.close();
});

test('static index page is served', async () => {
  const res = await fetch(`http://127.0.0.1:${testServer.port}/`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Tic-Tac-Toe/);
});

test('two clients join same room and receive shared state', async () => {
  const { wsX, wsO, joinedX, joinedO } = await createGame();
  assert.equal(joinedX.symbol, 'X');
  assert.equal(joinedO.symbol, 'O');
  assert.equal(joinedX.roomId, joinedO.roomId);
  assert.notEqual(joinedX.token, joinedO.token);

  send(wsX, { type: 'sync' });
  send(wsO, { type: 'sync' });
  const sx = await waitMsg(wsX, (m) => m.type === 'state' && m.event === 'state_sync');
  const so = await waitMsg(wsO, (m) => m.type === 'state' && m.event === 'state_sync');
  assert.deepEqual(sx.state.board, so.state.board);
  assert.equal(sx.state.roomState, 'PLAYING');
  assert.equal(sx.state.you, 'X');
  assert.equal(so.state.you, 'O');

  wsX.close();
  wsO.close();
});

test('third client is rejected from full room', async () => {
  const { wsX, wsO, joinedX } = await createGame();
  const ws3 = await connect(testServer.port);
  send(ws3, { type: 'join_room', roomId: joinedX.roomId });
  const err = await waitMsg(ws3, (m) => m.type === 'error');
  assert.equal(err.code, 'ROOM_FULL');
  ws3.close();
  wsX.close();
  wsO.close();
});

test('play to X win with synchronized board and winning cells', async () => {
  const { wsX, wsO } = await createGame();
  const sequence = [
    [wsX, 0, 'X'],
    [wsO, 3, 'O'],
    [wsX, 1, 'X'],
    [wsO, 4, 'O'],
    [wsX, 2, 'X'],
  ];
  for (const [ws, cell, symbol] of sequence) {
    await playMove(ws, cell, symbol);
  }
  send(wsX, { type: 'sync' });
  send(wsO, { type: 'sync' });
  const sx = await waitMsg(wsX, (m) => m.type === 'state' && m.event === 'state_sync');
  const so = await waitMsg(wsO, (m) => m.type === 'state' && m.event === 'state_sync');
  assert.equal(sx.state.winner, 'X');
  assert.equal(so.state.winner, 'X');
  assert.deepEqual(sx.state.winningCells, [0, 1, 2]);
  assert.deepEqual(so.state.winningCells, [0, 1, 2]);
  assert.equal(sx.state.roomState, 'FINISHED');

  send(wsO, { type: 'move', cell: 7 });
  const err = await waitMsg(wsO, (m) => m.type === 'error');
  assert.equal(err.code, 'GAME_FINISHED');

  wsX.close();
  wsO.close();
});

test('draw is broadcast to both clients', async () => {
  const { wsX, wsO } = await createGame();
  const sequence = [
    [wsX, 0, 'X'],
    [wsO, 1, 'O'],
    [wsX, 2, 'X'],
    [wsO, 4, 'O'],
    [wsX, 3, 'X'],
    [wsO, 6, 'O'],
    [wsX, 7, 'X'],
    [wsO, 5, 'O'],
    [wsX, 8, 'X'],
  ];
  for (const [ws, cell, symbol] of sequence) {
    await playMove(ws, cell, symbol);
  }
  send(wsX, { type: 'sync' });
  send(wsO, { type: 'sync' });
  const sx = await waitMsg(wsX, (m) => m.type === 'state' && m.event === 'state_sync');
  const so = await waitMsg(wsO, (m) => m.type === 'state' && m.event === 'state_sync');
  assert.equal(sx.state.result, 'DRAW');
  assert.equal(so.state.result, 'DRAW');
  assert.equal(sx.state.winner, null);
  wsX.close();
  wsO.close();
});

test('disconnect pauses game; reconnect with token resumes', async () => {
  const { wsX, joinedO, joinedX } = await createGame();
  await playMove(wsX, 0, 'X');

  const wsO = await connect(testServer.port);
  send(wsO, { type: 'join_room', roomId: joinedX.roomId, token: joinedO.token });
  await waitMsg(wsO, (m) => m.type === 'joined');
  await waitMsg(wsO, (m) => m.type === 'state');
  await waitMsg(wsX, (m) => m.type === 'state' && m.event === 'player_online');

  wsO.terminate();

  const paused = await waitMsg(wsX, (m) => m.type === 'state' && m.event === 'game_paused');
  assert.equal(paused.state.roomState, 'PAUSED');
  assert.equal(paused.state.players.O.online, false);
  assert.equal(paused.state.board[0], 'X');
  assert.equal(paused.state.winner, null);

  send(wsX, { type: 'move', cell: 1 });
  const err = await waitMsg(wsX, (m) => m.type === 'error');
  assert.equal(err.code, 'NOT_PLAYING');

  const wsO2 = await connect(testServer.port);
  send(wsO2, { type: 'join_room', roomId: joinedX.roomId, token: joinedO.token });
  const rejoined = await waitMsg(wsO2, (m) => m.type === 'joined');
  assert.equal(rejoined.symbol, 'O');

  const resumed = await waitMsg(wsX, (m) => m.type === 'state' && m.event === 'game_resumed');
  assert.equal(resumed.state.roomState, 'PLAYING');
  assert.equal(resumed.state.players.O.online, true);
  assert.equal(resumed.state.board[0], 'X');
  assert.equal(resumed.state.currentTurn, 'O');

  const stateO = await waitMsg(wsO2, (m) => m.type === 'state');
  assert.equal(stateO.state.board[0], 'X');
  assert.equal(stateO.state.currentTurn, 'O');
  assert.equal(stateO.state.you, 'O');

  send(wsO2, { type: 'move', cell: 4 });
  await playMove(wsO2, 4, 'O');
  send(wsX, { type: 'sync' });
  const finalState = await waitMsg(wsX, (m) => m.type === 'state' && m.event === 'state_sync');
  assert.equal(finalState.state.board[4], 'O');
  assert.equal(finalState.state.currentTurn, 'X');

  wsX.close();
  wsO2.close();
});

test('simultaneous move race: only valid turn claims the cell', async () => {
  const { wsX, wsO } = await createGame();
  send(wsX, { type: 'move', cell: 4 });
  send(wsO, { type: 'move', cell: 4 });

  const oErr = await waitMsg(wsO, (m) => m.type === 'error');
  assert.ok(
    ['NOT_YOUR_TURN', 'CELL_OCCUPIED'].includes(oErr.code),
    `unexpected code ${oErr.code}`
  );

  send(wsX, { type: 'sync' });
  send(wsO, { type: 'sync' });
  const sx = await waitMsg(wsX, (m) => m.type === 'state' && m.event === 'state_sync');
  const so = await waitMsg(wsO, (m) => m.type === 'state' && m.event === 'state_sync');
  assert.equal(sx.state.board[4], 'X');
  assert.equal(so.state.board[4], 'X');
  assert.equal(sx.state.board.filter((c) => c !== null).length, 1);
  assert.equal(sx.state.currentTurn, 'O');

  wsX.close();
  wsO.close();
});

test('rematch over the wire resets the game', async () => {
  const { wsX, wsO } = await createGame();
  const sequence = [
    [wsX, 0, 'X'],
    [wsO, 3, 'O'],
    [wsX, 1, 'X'],
    [wsO, 4, 'O'],
    [wsX, 2, 'X'],
  ];
  for (const [ws, cell, symbol] of sequence) {
    await playMove(ws, cell, symbol);
  }
  send(wsX, { type: 'rematch' });
  const requested = await waitMsg(wsX, (m) => m.type === 'state' && m.event === 'rematch_requested');
  assert.equal(requested.state.rematch.you, true);

  send(wsO, { type: 'rematch' });
  const acceptedX = await waitMsg(wsX, (m) => m.type === 'state' && m.event === 'rematch_accepted');
  const acceptedO = await waitMsg(wsO, (m) => m.type === 'state' && m.event === 'rematch_accepted');
  assert.equal(acceptedX.state.roomState, 'PLAYING');
  assert.equal(acceptedO.state.roomState, 'PLAYING');
  assert.equal(acceptedX.state.board.every((c) => c === null), true);
  assert.equal(acceptedX.state.currentTurn, 'X');
  assert.equal(acceptedX.state.winner, null);

  wsX.close();
  wsO.close();
});

test('malformed JSON and unknown types are rejected', async () => {
  const ws = await connect(testServer.port);
  ws.send('not-json{{{');
  const err1 = await waitMsg(ws, (m) => m.type === 'error');
  assert.equal(err1.code, 'MALFORMED');

  send(ws, { type: 'launch_missiles' });
  const err2 = await waitMsg(ws, (m) => m.type === 'error');
  assert.equal(err2.code, 'MALFORMED');

  send(ws, { type: 'move', cell: 0 });
  const err3 = await waitMsg(ws, (m) => m.type === 'error');
  assert.equal(err3.code, 'NOT_IN_ROOM');

  ws.close();
});

test('client cannot claim a symbol or forge a win', async () => {
  const { wsX, wsO, joinedX } = await createGame();

  const wsFake = await connect(testServer.port);
  send(wsFake, {
    type: 'move',
    cell: 0,
    symbol: 'X',
    winner: 'X',
    state: { winner: 'X', board: Array(9).fill('X') },
  });
  const err2 = await waitMsg(wsFake, (m) => m.type === 'error');
  assert.equal(err2.code, 'NOT_IN_ROOM');
  wsFake.close();

  send(wsO, { type: 'move', cell: 3, winner: 'O', symbol: 'X' });
  const err3 = await waitMsg(wsO, (m) => m.type === 'error');
  assert.equal(err3.code, 'NOT_YOUR_TURN');

  send(wsO, { type: 'start_game', winner: 'O' });
  const err4 = await waitMsg(wsO, (m) => m.type === 'error');
  assert.equal(err4.code, 'INVALID_STATE');

  send(wsO, { type: 'sync' });
  const st = await waitMsg(wsO, (m) => m.type === 'state' && m.event === 'state_sync');
  assert.equal(st.state.winner, null);
  assert.equal(st.state.board.every((c) => c === null), true);
  assert.equal(st.state.you, 'O');

  const wsSteal = await connect(testServer.port);
  send(wsSteal, { type: 'join_room', roomId: joinedX.roomId, token: joinedX.token });
  const rejoined = await waitMsg(wsSteal, (m) => m.type === 'joined');
  assert.equal(rejoined.symbol, 'X');
  assert.equal(rejoined.token, joinedX.token);
  void wsX;

  wsSteal.close();
  wsO.close();
});

test('start game unavailable with one player only', async () => {
  const ws = await connect(testServer.port);
  send(ws, { type: 'create_room' });
  await waitMsg(ws, (m) => m.type === 'joined');
  send(ws, { type: 'start_game' });
  const err = await waitMsg(ws, (m) => m.type === 'error');
  assert.equal(err.code, 'INVALID_STATE');
  ws.close();
});

test('leave allows a new player to take the open slot', async () => {
  const wsX = await connect(testServer.port);
  send(wsX, { type: 'create_room' });
  const joinedX = await waitMsg(wsX, (m) => m.type === 'joined');
  const wsO = await connect(testServer.port);
  send(wsO, { type: 'join_room', roomId: joinedX.roomId });
  await waitMsg(wsO, (m) => m.type === 'joined');
  await waitMsg(wsX, (m) => m.type === 'state' && m.event === 'player_joined');
  await waitMsg(wsO, (m) => m.type === 'state' && m.event === 'player_joined');

  send(wsO, { type: 'leave' });
  await waitMsg(wsO, (m) => m.type === 'left');
  const leftState = await waitMsg(wsX, (m) => m.type === 'state' && m.event === 'player_left');
  assert.equal(leftState.state.players.O.assigned, false);
  assert.equal(leftState.state.roomState, 'WAITING');

  const ws3 = await connect(testServer.port);
  send(ws3, { type: 'join_room', roomId: joinedX.roomId });
  const joined3 = await waitMsg(ws3, (m) => m.type === 'joined');
  assert.equal(joined3.symbol, 'O');

  wsX.close();
  wsO.close();
  ws3.close();
});

test('presence updates broadcast when a socket drops', async () => {
  const { wsX, wsO } = await createGame();
  wsO.terminate();
  const paused = await waitMsg(wsX, (m) => m.type === 'state' && m.event === 'game_paused');
  assert.equal(paused.state.players.O.online, false);
  assert.equal(paused.state.players.X.online, true);
  assert.ok(isOpen(wsX));
  wsX.close();
});

test('both players must be online before start over the wire', async () => {
  const wsX = await connect(testServer.port);
  send(wsX, { type: 'create_room' });
  const joinedX = await waitMsg(wsX, (m) => m.type === 'joined');
  send(wsX, { type: 'start_game' });
  const err = await waitMsg(wsX, (m) => m.type === 'error');
  assert.equal(err.code, 'INVALID_STATE');

  const wsO = await connect(testServer.port);
  send(wsO, { type: 'join_room', roomId: joinedX.roomId });
  await waitMsg(wsO, (m) => m.type === 'joined');
  await waitMsg(wsX, (m) => m.type === 'state' && m.event === 'player_joined');
  await waitMsg(wsO, (m) => m.type === 'state' && m.event === 'player_joined');

  wsO.terminate();
  await waitMsg(wsX, (m) => m.type === 'state' && m.event === 'player_offline');
  send(wsX, { type: 'start_game' });
  const err2 = await waitMsg(wsX, (m) => m.type === 'error');
  assert.equal(err2.code, 'NOT_READY');

  wsX.close();
});
