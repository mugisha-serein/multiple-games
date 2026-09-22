'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { RoomManager, State, ErrorCode } = require('../server/room');
const { createBoard } = require('../server/game');

function mockWs() {
  return {
    readyState: 1,
    player: null,
    sent: [],
    send(data) {
      this.sent.push(JSON.parse(data));
    },
    close() {
      this.readyState = 3;
    },
    lastOfType(type) {
      for (let i = this.sent.length - 1; i >= 0; i -= 1) {
        if (this.sent[i].type === type) return this.sent[i];
      }
      return null;
    },
    lastError() {
      return this.lastOfType('error');
    },
    lastState() {
      return this.lastOfType('state');
    },
  };
}

function setup() {
  const manager = new RoomManager({ roomTtlMs: 60000, emptyRoomTtlMs: 60000 });
  return manager;
}

function createTwoPlayerRoom() {
  const manager = setup();
  const wsX = mockWs();
  const wsO = mockWs();
  manager.handleMessage(wsX, { type: 'create_room' });
  const joinedX = wsX.lastOfType('joined');
  manager.handleMessage(wsO, { type: 'join_room', roomId: joinedX.roomId });
  const joinedO = wsO.lastOfType('joined');
  return { manager, wsX, wsO, joinedX, joinedO };
}

function startGame(ctx) {
  ctx.manager.handleMessage(ctx.wsX, { type: 'start_game' });
}

function playMoves(ctx, moves) {
  for (const [symbol, cell] of moves) {
    const ws = symbol === 'X' ? ctx.wsX : ctx.wsO;
    ctx.manager.handleMessage(ws, { type: 'move', cell });
  }
}

function boardFrom(ws) {
  return ws.lastState().state.board;
}

test('room creation puts first player in X slot', () => {
  const manager = setup();
  const ws = mockWs();
  manager.handleMessage(ws, { type: 'create_room' });
  const joined = ws.lastOfType('joined');
  assert.ok(joined);
  assert.equal(joined.symbol, 'X');
  assert.equal(joined.roomId.length, 4);
  assert.ok(joined.token);
  const state = ws.lastState().state;
  assert.equal(state.roomState, State.WAITING);
  assert.equal(state.you, 'X');
  assert.equal(state.players.X.online, true);
  assert.equal(state.players.O.assigned, false);
});

test('second player is assigned O and room becomes READY', () => {
  const ctx = createTwoPlayerRoom();
  assert.equal(ctx.joinedO.symbol, 'O');
  const state = ctx.wsO.lastState().state;
  assert.equal(state.roomState, State.READY);
  assert.equal(state.players.X.online, true);
  assert.equal(state.players.O.online, true);
  const xState = ctx.wsX.lastState().state;
  assert.equal(xState.roomState, State.READY);
});

test('third player is rejected with ROOM_FULL', () => {
  const ctx = createTwoPlayerRoom();
  const ws3 = mockWs();
  manager_join(ctx, ws3);
  const err = ws3.lastError();
  assert.equal(err.code, ErrorCode.ROOM_FULL);
});

function manager_join(ctx, ws3) {
  ctx.manager.handleMessage(ws3, {
    type: 'join_room',
    roomId: ctx.joinedX.roomId,
  });
}

test('joining unknown room yields ROOM_NOT_FOUND', () => {
  const manager = setup();
  const ws = mockWs();
  manager.handleMessage(ws, { type: 'join_room', roomId: 'ZZZZ' });
  assert.equal(ws.lastError().code, ErrorCode.ROOM_NOT_FOUND);
});

test('lone player cannot start the game', () => {
  const manager = setup();
  const ws = mockWs();
  manager.handleMessage(ws, { type: 'create_room' });
  manager.handleMessage(ws, { type: 'start_game' });
  assert.equal(ws.lastError().code, ErrorCode.INVALID_STATE);
});

test('start requires both players online', () => {
  const ctx = createTwoPlayerRoom();
  ctx.manager.handleDisconnect(ctx.wsO);
  const offlineState = ctx.wsX.lastState().state;
  assert.equal(offlineState.players.O.online, false);
  assert.equal(offlineState.roomState, State.READY);
  ctx.manager.handleMessage(ctx.wsX, { type: 'start_game' });
  assert.equal(ctx.wsX.lastError().code, ErrorCode.NOT_READY);
});

test('valid start enters PLAYING with X to move', () => {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  const state = ctx.wsX.lastState().state;
  assert.equal(state.roomState, State.PLAYING);
  assert.equal(state.currentTurn, 'X');
  assert.equal(state.board.every((c) => c === null), true);
});

test('moves alternate turns and broadcast to both clients', () => {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  playMoves(ctx, [
    ['X', 0],
    ['O', 4],
  ]);
  const stateX = ctx.wsX.lastState().state;
  const stateO = ctx.wsO.lastState().state;
  assert.deepEqual(stateX.board, stateO.board);
  assert.equal(stateX.board[0], 'X');
  assert.equal(stateX.board[4], 'O');
  assert.equal(stateX.currentTurn, 'X');
  assert.equal(ctx.wsX.lastState().event, 'move_made');
});

test('wrong-turn move is rejected', () => {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  ctx.manager.handleMessage(ctx.wsO, { type: 'move', cell: 1 });
  assert.equal(ctx.wsO.lastError().code, ErrorCode.NOT_YOUR_TURN);
  assert.equal(boardFrom(ctx.wsO)[1], null);
});

test('occupied cell move is rejected', () => {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  playMoves(ctx, [['X', 0]]);
  ctx.manager.handleMessage(ctx.wsO, { type: 'move', cell: 0 });
  assert.equal(ctx.wsO.lastError().code, ErrorCode.CELL_OCCUPIED);
  assert.equal(boardFrom(ctx.wsO)[0], 'X');
});

test('invalid cell indexes are rejected', () => {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  for (const cell of [9, -1, 1.5, '4', null, undefined, NaN]) {
    ctx.manager.handleMessage(ctx.wsX, { type: 'move', cell });
    assert.equal(
      ctx.wsX.lastError().code,
      ErrorCode.INVALID_CELL,
      `cell ${String(cell)}`
    );
  }
});

test('non-member cannot move', () => {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  const outsider = mockWs();
  ctx.manager.handleMessage(outsider, { type: 'move', cell: 0 });
  assert.equal(outsider.lastError().code, ErrorCode.NOT_IN_ROOM);
});

test('malformed messages are rejected', () => {
  const manager = setup();
  const ws = mockWs();
  manager.handleMessage(ws, null);
  assert.equal(ws.lastError().code, ErrorCode.MALFORMED);
  manager.handleMessage(ws, { notype: true });
  assert.equal(ws.lastError().code, ErrorCode.MALFORMED);
  manager.handleMessage(ws, { type: 'nope' });
  assert.equal(ws.lastError().code, ErrorCode.MALFORMED);
  manager.handleMessage(ws, { type: 'move' });
  assert.equal(ws.lastError().code, ErrorCode.NOT_IN_ROOM);
});

test('moves before game start are rejected', () => {
  const ctx = createTwoPlayerRoom();
  ctx.manager.handleMessage(ctx.wsX, { type: 'move', cell: 0 });
  assert.equal(ctx.wsX.lastError().code, ErrorCode.NOT_PLAYING);
});

function assertXWin(line) {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  const fillers = [0, 1, 2, 3, 4, 5, 6, 7, 8]
    .filter((i) => !line.includes(i))
    .slice(0, 2);
  playMoves(ctx, [
    ['X', line[0]],
    ['O', fillers[0]],
    ['X', line[1]],
    ['O', fillers[1]],
    ['X', line[2]],
  ]);
  const state = ctx.wsX.lastState().state;
  assert.equal(ctx.wsX.lastState().event, 'game_finished');
  assert.equal(state.roomState, State.FINISHED);
  assert.equal(state.winner, 'X');
  assert.equal(state.result, 'WIN');
  assert.deepEqual(
    state.winningCells.slice().sort((p, q) => p - q),
    line.slice().sort((p, q) => p - q)
  );
  assert.deepEqual(ctx.wsO.lastState().state.winningCells, state.winningCells);
}

test('X horizontal row win', () => {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  playMoves(ctx, [
    ['X', 0],
    ['O', 3],
    ['X', 1],
    ['O', 4],
    ['X', 2],
  ]);
  const state = ctx.wsX.lastState().state;
  assert.equal(state.winner, 'X');
  assert.deepEqual(state.winningCells, [0, 1, 2]);
  assert.equal(state.roomState, State.FINISHED);
});

test('X vertical column win', () => {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  playMoves(ctx, [
    ['X', 0],
    ['O', 1],
    ['X', 3],
    ['O', 2],
    ['X', 6],
  ]);
  const state = ctx.wsX.lastState().state;
  assert.equal(state.winner, 'X');
  assert.deepEqual(state.winningCells, [0, 3, 6]);
});

test('X diagonal top-left win', () => {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  playMoves(ctx, [
    ['X', 0],
    ['O', 3],
    ['X', 4],
    ['O', 5],
    ['X', 8],
  ]);
  const state = ctx.wsX.lastState().state;
  assert.equal(state.winner, 'X');
  assert.deepEqual(state.winningCells, [0, 4, 8]);
});

test('X diagonal top-right win', () => {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  playMoves(ctx, [
    ['X', 2],
    ['O', 0],
    ['X', 4],
    ['O', 1],
    ['X', 6],
  ]);
  const state = ctx.wsX.lastState().state;
  assert.equal(state.winner, 'X');
  assert.deepEqual(state.winningCells, [2, 4, 6]);
});

test('O can win', () => {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  playMoves(ctx, [
    ['X', 0],
    ['O', 3],
    ['X', 1],
    ['O', 4],
    ['X', 8],
    ['O', 5],
  ]);
  const state = ctx.wsO.lastState().state;
  assert.equal(state.winner, 'O');
  assert.deepEqual(state.winningCells, [3, 4, 5]);
  assert.equal(state.result, 'WIN');
});

test('all eight win directions are reachable', () => {
  const lines = [
    [0, 1, 2],
    [3, 4, 5],
    [6, 7, 8],
    [0, 3, 6],
    [1, 4, 7],
    [2, 5, 8],
    [0, 4, 8],
    [2, 4, 6],
  ];
  for (const line of lines) {
    assertXWin(line);
  }
});

test('full board without winner is a draw', () => {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  playMoves(ctx, [
    ['X', 0],
    ['O', 1],
    ['X', 2],
    ['O', 4],
    ['X', 3],
    ['O', 6],
    ['X', 7],
    ['O', 5],
    ['X', 8],
  ]);
  const state = ctx.wsX.lastState().state;
  assert.equal(state.roomState, State.FINISHED);
  assert.equal(state.result, 'DRAW');
  assert.equal(state.winner, null);
  assert.equal(ctx.wsX.lastState().event, 'game_finished');
  assert.equal(ctx.wsO.lastState().state.result, 'DRAW');
});

test('moves after game finished are rejected', () => {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  playMoves(ctx, [
    ['X', 0],
    ['O', 3],
    ['X', 1],
    ['O', 4],
    ['X', 2],
  ]);
  ctx.manager.handleMessage(ctx.wsO, { type: 'move', cell: 7 });
  assert.equal(ctx.wsO.lastError().code, ErrorCode.GAME_FINISHED);
  assert.equal(boardFrom(ctx.wsO)[7], null);
});

test('simultaneous moves for same cell: only current turn succeeds', () => {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  ctx.manager.handleMessage(ctx.wsX, { type: 'move', cell: 4 });
  ctx.manager.handleMessage(ctx.wsO, { type: 'move', cell: 4 });
  const state = ctx.wsO.lastState().state;
  assert.equal(state.board[4], 'X');
  assert.equal(state.board.filter((c) => c !== null).length, 1);
  assert.equal(ctx.wsO.lastError().code, ErrorCode.CELL_OCCUPIED);
});

test('disconnect during game pauses and preserves board', () => {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  playMoves(ctx, [
    ['X', 0],
    ['O', 4],
  ]);
  ctx.manager.handleDisconnect(ctx.wsO);
  const state = ctx.wsX.lastState().state;
  assert.equal(state.roomState, State.PAUSED);
  assert.equal(ctx.wsX.lastState().event, 'game_paused');
  assert.equal(state.players.O.online, false);
  assert.equal(state.players.X.online, true);
  assert.equal(state.board[0], 'X');
  assert.equal(state.board[4], 'O');
  assert.equal(state.currentTurn, 'X');
});

test('no moves accepted while paused', () => {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  playMoves(ctx, [['X', 0]]);
  ctx.manager.handleDisconnect(ctx.wsO);
  ctx.manager.handleMessage(ctx.wsX, { type: 'move', cell: 1 });
  assert.equal(ctx.wsX.lastError().code, ErrorCode.NOT_PLAYING);
  assert.equal(boardFrom(ctx.wsX)[1], null);
});

test('disconnect does not award win to remaining player', () => {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  ctx.manager.handleDisconnect(ctx.wsO);
  const state = ctx.wsX.lastState().state;
  assert.equal(state.roomState, State.PAUSED);
  assert.equal(state.winner, null);
  assert.equal(state.result, null);
});

test('reconnect with token restores identity and resumes game', () => {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  playMoves(ctx, [
    ['X', 0],
    ['O', 4],
  ]);
  ctx.manager.handleDisconnect(ctx.wsO);

  const wsO2 = mockWs();
  ctx.manager.handleMessage(wsO2, {
    type: 'join_room',
    roomId: ctx.joinedX.roomId,
    token: ctx.joinedO.token,
  });
  const rejoined = wsO2.lastOfType('joined');
  assert.equal(rejoined.symbol, 'O');
  assert.equal(rejoined.token, ctx.joinedO.token);

  const stateX = ctx.wsX.lastState().state;
  assert.equal(stateX.roomState, State.PLAYING);
  assert.equal(ctx.wsX.lastState().event, 'game_resumed');
  assert.equal(stateX.players.O.online, true);
  assert.equal(stateX.board[0], 'X');
  assert.equal(stateX.board[4], 'O');
  assert.equal(stateX.currentTurn, 'X');

  const stateO = wsO2.lastState().state;
  assert.deepEqual(stateO.board, stateX.board);
  assert.equal(stateO.you, 'O');
  assert.equal(stateO.currentTurn, 'X');
});

test('reconnect with invalid token is rejected', () => {
  const ctx = createTwoPlayerRoom();
  const ws = mockWs();
  ctx.manager.handleMessage(ws, {
    type: 'join_room',
    roomId: ctx.joinedX.roomId,
    token: 'bogus-token',
  });
  assert.equal(ws.lastError().code, ErrorCode.INVALID_TOKEN);
});

test('game does not resume until both players online', () => {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  ctx.manager.handleDisconnect(ctx.wsO);
  ctx.manager.handleDisconnect(ctx.wsX);

  const wsX2 = mockWs();
  ctx.manager.handleMessage(wsX2, {
    type: 'join_room',
    roomId: ctx.joinedX.roomId,
    token: ctx.joinedX.token,
  });
  const state = wsX2.lastState().state;
  assert.equal(state.roomState, State.PAUSED);
  assert.equal(state.players.O.online, false);
});

test('rematch requires both players to agree', () => {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  playMoves(ctx, [
    ['X', 0],
    ['O', 3],
    ['X', 1],
    ['O', 4],
    ['X', 2],
  ]);
  assert.equal(ctx.wsX.lastState().state.roomState, State.FINISHED);

  ctx.manager.handleMessage(ctx.wsX, { type: 'rematch' });
  let state = ctx.wsX.lastState().state;
  assert.equal(state.roomState, State.FINISHED);
  assert.equal(state.rematch.you, true);
  assert.equal(state.rematch.opponent, false);
  assert.equal(ctx.wsX.lastState().event, 'rematch_requested');

  ctx.manager.handleMessage(ctx.wsO, { type: 'rematch' });
  state = ctx.wsX.lastState().state;
  assert.equal(ctx.wsX.lastState().event, 'rematch_accepted');
  assert.equal(state.roomState, State.PLAYING);
  assert.equal(state.winner, null);
  assert.equal(state.result, null);
  assert.deepEqual(state.winningCells, []);
  assert.equal(state.board.every((c) => c === null), true);
  assert.equal(state.currentTurn, 'X');
  assert.equal(state.rematch.you, false);
  assert.equal(state.rematch.opponent, false);
});

test('rematch rejected before game finishes', () => {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  ctx.manager.handleMessage(ctx.wsX, { type: 'rematch' });
  assert.equal(ctx.wsX.lastError().code, ErrorCode.NOT_FINISHED);
});

test('rematch state does not leak into new game', () => {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  playMoves(ctx, [
    ['X', 0],
    ['O', 3],
    ['X', 1],
    ['O', 4],
    ['X', 2],
  ]);
  ctx.manager.handleMessage(ctx.wsX, { type: 'rematch' });
  ctx.manager.handleMessage(ctx.wsO, { type: 'rematch' });
  const state = ctx.wsX.lastState().state;
  assert.deepEqual(state.board, createBoard());
  assert.equal(state.winner, null);
  assert.equal(state.result, null);
  assert.equal(state.currentTurn, 'X');
  assert.equal(state.rematch.you, false);
  assert.equal(state.rematch.opponent, false);
});

test('leave frees the slot and room returns to WAITING', () => {
  const ctx = createTwoPlayerRoom();
  ctx.manager.handleMessage(ctx.wsO, { type: 'leave' });
  assert.equal(ctx.wsO.lastOfType('left') !== null, true);
  const state = ctx.wsX.lastState().state;
  assert.equal(state.roomState, State.WAITING);
  assert.equal(state.players.O.assigned, false);
  assert.equal(ctx.wsX.lastState().event, 'player_left');

  const ws3 = mockWs();
  ctx.manager.handleMessage(ws3, { type: 'join_room', roomId: ctx.joinedX.roomId });
  assert.equal(ws3.lastOfType('joined').symbol, 'O');
});

test('leave during game resets board for remaining player', () => {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  playMoves(ctx, [['X', 0]]);
  ctx.manager.handleMessage(ctx.wsX, { type: 'leave' });
  const state = ctx.wsO.lastState().state;
  assert.equal(state.roomState, State.WAITING);
  assert.equal(state.board.every((c) => c === null), true);
  assert.equal(state.currentTurn, 'X');
  assert.equal(state.players.X.assigned, false);
});

test('refresh/reconnect keeps same room, symbol, and progress', () => {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  playMoves(ctx, [
    ['X', 0],
    ['O', 4],
  ]);
  ctx.manager.handleDisconnect(ctx.wsX);
  const wsX2 = mockWs();
  ctx.manager.handleMessage(wsX2, {
    type: 'join_room',
    roomId: ctx.joinedX.roomId,
    token: ctx.joinedX.token,
  });
  const joined = wsX2.lastOfType('joined');
  assert.equal(joined.symbol, 'X');
  assert.equal(joined.token, ctx.joinedX.token);
  const state = wsX2.lastState().state;
  assert.equal(state.roomState, State.PLAYING);
  assert.equal(state.board[0], 'X');
  assert.equal(state.board[4], 'O');
  assert.equal(state.currentTurn, 'X');
});

test('sync returns current authoritative state', () => {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  ctx.wsX.sent.length = 0;
  ctx.manager.handleMessage(ctx.wsX, { type: 'sync' });
  const msg = ctx.wsX.lastOfType('state');
  assert.equal(msg.event, 'state_sync');
  assert.equal(msg.state.roomState, State.PLAYING);
});

test('start when already playing is rejected', () => {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  ctx.manager.handleMessage(ctx.wsX, { type: 'start_game' });
  assert.equal(ctx.wsX.lastError().code, ErrorCode.INVALID_STATE);
});

test('presence is reflected in public state for both clients', () => {
  const ctx = createTwoPlayerRoom();
  ctx.manager.handleDisconnect(ctx.wsX);
  const stateO = ctx.wsO.lastState().state;
  assert.equal(stateO.players.X.online, false);
  assert.equal(stateO.players.O.online, true);
  assert.equal(ctx.wsO.lastState().event, 'player_offline');
});

test('duplicate move requests: second rejected as wrong turn or occupied', () => {
  const ctx = createTwoPlayerRoom();
  startGame(ctx);
  ctx.manager.handleMessage(ctx.wsX, { type: 'move', cell: 5 });
  ctx.manager.handleMessage(ctx.wsX, { type: 'move', cell: 5 });
  assert.equal(ctx.wsX.lastError().code, ErrorCode.NOT_YOUR_TURN);
  ctx.manager.handleMessage(ctx.wsO, { type: 'move', cell: 5 });
  assert.equal(ctx.wsO.lastError().code, ErrorCode.CELL_OCCUPIED);
  const nonEmpty = boardFrom(ctx.wsX).filter((c) => c !== null);
  assert.equal(nonEmpty.length, 1);
  assert.equal(boardFrom(ctx.wsX)[5], 'X');
});

test('last player leaving deletes the room', () => {
  const ctx = createTwoPlayerRoom();
  ctx.manager.handleMessage(ctx.wsO, { type: 'leave' });
  ctx.manager.handleMessage(ctx.wsX, { type: 'leave' });
  assert.equal(ctx.manager.rooms.size, 0);
});

test('gc removes rooms with offline players after TTL', () => {
  const manager = new RoomManager({ roomTtlMs: 1000, emptyRoomTtlMs: 1000 });
  const wsX = mockWs();
  const wsO = mockWs();
  manager.handleMessage(wsX, { type: 'create_room' });
  const roomId = wsX.lastOfType('joined').roomId;
  manager.handleMessage(wsO, { type: 'join_room', roomId });
  manager.handleDisconnect(wsX);
  manager.handleDisconnect(wsO);
  assert.equal(manager.rooms.size, 1);
  manager.gc(Date.now() + 500);
  assert.equal(manager.rooms.size, 1);
  manager.gc(Date.now() + 2000);
  assert.equal(manager.rooms.size, 0);
});
