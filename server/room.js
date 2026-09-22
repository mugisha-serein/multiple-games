'use strict';

const crypto = require('crypto');
const {
  createBoard,
  applyMove,
  evaluateBoard,
  isValidCell,
  otherSymbol,
} = require('./game');

const State = Object.freeze({
  WAITING: 'WAITING',
  READY: 'READY',
  PLAYING: 'PLAYING',
  PAUSED: 'PAUSED',
  FINISHED: 'FINISHED',
});

const ErrorCode = Object.freeze({
  MALFORMED: 'MALFORMED',
  ROOM_NOT_FOUND: 'ROOM_NOT_FOUND',
  ROOM_FULL: 'ROOM_FULL',
  INVALID_TOKEN: 'INVALID_TOKEN',
  NOT_IN_ROOM: 'NOT_IN_ROOM',
  INVALID_STATE: 'INVALID_STATE',
  NOT_READY: 'NOT_READY',
  OPPONENT_OFFLINE: 'OPPONENT_OFFLINE',
  NOT_PLAYING: 'NOT_PLAYING',
  NOT_YOUR_TURN: 'NOT_YOUR_TURN',
  INVALID_CELL: 'INVALID_CELL',
  CELL_OCCUPIED: 'CELL_OCCUPIED',
  GAME_FINISHED: 'GAME_FINISHED',
  NOT_FINISHED: 'NOT_FINISHED',
});

const ERROR_MESSAGES = Object.freeze({
  MALFORMED: 'Malformed request.',
  ROOM_NOT_FOUND: 'Room not found.',
  ROOM_FULL: 'This room is full.',
  INVALID_TOKEN: 'Invalid session. Please join again.',
  NOT_IN_ROOM: 'You are not part of this room.',
  INVALID_STATE: 'Action is not allowed in the current game state.',
  NOT_READY: 'Both players must be online to start the game.',
  OPPONENT_OFFLINE: 'Both players must be online to continue.',
  NOT_PLAYING: 'The game is not in progress.',
  NOT_YOUR_TURN: 'It is not your turn.',
  INVALID_CELL: 'Invalid cell.',
  CELL_OCCUPIED: 'That cell is already taken.',
  GAME_FINISHED: 'The game has already finished.',
  NOT_FINISHED: 'The game has not finished yet.',
});

class GameError extends Error {
  constructor(code) {
    super(ERROR_MESSAGES[code] || 'Server error.');
    this.code = code;
  }
}

const ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateRoomId(length = 4) {
  const bytes = crypto.randomBytes(length);
  let id = '';
  for (let i = 0; i < length; i += 1) {
    id += ID_ALPHABET[bytes[i] % ID_ALPHABET.length];
  }
  return id;
}

function generateToken() {
  return crypto.randomBytes(24).toString('hex');
}

function isSocketOpen(ws) {
  return !!ws && ws.readyState === 1;
}

function sendTo(ws, message) {
  if (!isSocketOpen(ws)) return;
  try {
    ws.send(JSON.stringify(message));
  } catch {
    /* socket already closing */
  }
}

class Room {
  constructor(id) {
    this.id = id;
    this.state = State.WAITING;
    this.slots = { X: null, O: null };
    this.board = createBoard();
    this.currentTurn = 'X';
    this.winner = null;
    this.result = null;
    this.winningCells = [];
    this.rematch = { X: false, O: false };
    this.createdAt = Date.now();
    this.lastActivity = Date.now();
  }

  memberCount() {
    return (this.slots.X ? 1 : 0) + (this.slots.O ? 1 : 0);
  }

  symbolForToken(token) {
    if (!token) return null;
    if (this.slots.X && this.slots.X.token === token) return 'X';
    if (this.slots.O && this.slots.O.token === token) return 'O';
    return null;
  }

  bothOnline() {
    return !!(
      this.slots.X &&
      this.slots.O &&
      this.slots.X.online &&
      this.slots.O.online
    );
  }

  recomputeIdleState() {
    if (
      this.state === State.PLAYING ||
      this.state === State.PAUSED ||
      this.state === State.FINISHED
    ) {
      return;
    }
    this.state = this.memberCount() === 2 ? State.READY : State.WAITING;
  }

  resetGame() {
    this.board = createBoard();
    this.currentTurn = 'X';
    this.winner = null;
    this.result = null;
    this.winningCells = [];
    this.rematch = { X: false, O: false };
  }

  publicState(symbol, event) {
    const opponent = symbol === 'X' ? 'O' : 'X';
    return {
      roomId: this.id,
      roomState: this.state,
      you: symbol,
      players: {
        X: { assigned: !!this.slots.X, online: !!(this.slots.X && this.slots.X.online) },
        O: { assigned: !!this.slots.O, online: !!(this.slots.O && this.slots.O.online) },
      },
      board: this.board.slice(),
      currentTurn: this.currentTurn,
      winner: this.winner,
      result: this.result,
      winningCells: this.winningCells.slice(),
      rematch: {
        you: !!this.rematch[symbol],
        opponent: !!this.rematch[opponent],
      },
      lastEvent: event || 'state_sync',
    };
  }
}

class RoomManager {
  constructor(options = {}) {
    this.rooms = new Map();
    this.roomTtlMs = options.roomTtlMs ?? 10 * 60 * 1000;
    this.emptyRoomTtlMs = options.emptyRoomTtlMs ?? 60 * 1000;
  }

  handleMessage(ws, msg) {
    try {
      if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
        throw new GameError(ErrorCode.MALFORMED);
      }
      if (typeof msg.type !== 'string') {
        throw new GameError(ErrorCode.MALFORMED);
      }
      switch (msg.type) {
        case 'create_room':
          this.createRoom(ws);
          break;
        case 'join_room':
          this.joinRoom(ws, msg);
          break;
        case 'start_game':
          this.startGame(ws);
          break;
        case 'move':
          this.move(ws, msg);
          break;
        case 'rematch':
          this.rematch(ws);
          break;
        case 'leave':
          this.leave(ws);
          break;
        case 'sync':
          this.sync(ws);
          break;
        default:
          throw new GameError(ErrorCode.MALFORMED);
      }
    } catch (err) {
      if (err instanceof GameError) {
        sendTo(ws, { type: 'error', code: err.code, message: err.message });
      } else {
        sendTo(ws, { type: 'error', code: 'INTERNAL', message: 'Server error.' });
      }
    }
  }

  findRoomById(roomId) {
    if (typeof roomId !== 'string' || !roomId) return null;
    return this.rooms.get(roomId.toUpperCase()) || null;
  }

  findRoomByToken(token) {
    if (!token || typeof token !== 'string') return null;
    for (const room of this.rooms.values()) {
      if (room.symbolForToken(token)) return room;
    }
    return null;
  }

  roomForSocket(ws) {
    if (!ws.player) return null;
    const room = this.rooms.get(ws.player.roomId);
    if (!room) return null;
    const symbol = ws.player.symbol;
    const slot = room.slots[symbol];
    if (!slot || slot.token !== ws.player.token) return null;
    return room;
  }

  emit(ws, room, symbol, event) {
    sendTo(ws, { type: 'state', event, state: room.publicState(symbol, event) });
  }

  broadcast(room, event) {
    for (const symbol of ['X', 'O']) {
      const slot = room.slots[symbol];
      if (slot && isSocketOpen(slot.ws)) {
        this.emit(slot.ws, room, symbol, event);
      }
    }
  }

  bind(ws, room, symbol) {
    const slot = room.slots[symbol];
    ws.player = { roomId: room.id, symbol, token: slot.token };
  }

  unbind(ws) {
    ws.player = null;
  }

  createRoom(ws) {
    this.detachSocket(ws);
    let id;
    do {
      id = generateRoomId();
    } while (this.rooms.has(id));
    const room = new Room(id);
    this.rooms.set(id, room);
    const token = generateToken();
    room.slots.X = { token, online: true, ws, lastPong: Date.now() };
    this.bind(ws, room, 'X');
    room.lastActivity = Date.now();
    sendTo(ws, { type: 'joined', roomId: room.id, symbol: 'X', token });
    this.broadcast(room, 'player_joined');
  }

  joinRoom(ws, msg) {
    const token = typeof msg.token === 'string' && msg.token ? msg.token : null;
    const roomId = typeof msg.roomId === 'string' && msg.roomId ? msg.roomId : null;

    if (token) {
      const room = this.findRoomByToken(token);
      if (!room) {
        throw new GameError(ErrorCode.INVALID_TOKEN);
      }
      const symbol = room.symbolForToken(token);
      const slot = room.slots[symbol];

      if (ws.player && (ws.player.roomId !== room.id || ws.player.token !== token)) {
        this.detachSocket(ws);
      }

      if (slot.ws && slot.ws !== ws) {
        const oldWs = slot.ws;
        this.unbind(oldWs);
        try {
          oldWs.close();
        } catch {
          /* already closed */
        }
      }

      slot.ws = ws;
      slot.online = true;
      slot.lastPong = Date.now();
      this.bind(ws, room, symbol);
      room.lastActivity = Date.now();
      sendTo(ws, { type: 'joined', roomId: room.id, symbol, token });

      let event = 'player_online';
      if (room.state === State.PAUSED && room.bothOnline()) {
        room.state = State.PLAYING;
        event = 'game_resumed';
      } else if (
        room.state === State.FINISHED &&
        room.rematch.X &&
        room.rematch.O &&
        room.bothOnline()
      ) {
        room.resetGame();
        room.state = State.PLAYING;
        event = 'rematch_accepted';
      }
      this.broadcast(room, event);
      return;
    }

    if (!roomId) {
      throw new GameError(ErrorCode.MALFORMED);
    }
    const room = this.findRoomById(roomId);
    if (!room) {
      throw new GameError(ErrorCode.ROOM_NOT_FOUND);
    }
    if (room.memberCount() >= 2) {
      throw new GameError(ErrorCode.ROOM_FULL);
    }

    this.detachSocket(ws);
    const symbol = room.slots.X ? 'O' : 'X';
    const newToken = generateToken();
    room.slots[symbol] = { token: newToken, online: true, ws, lastPong: Date.now() };
    this.bind(ws, room, symbol);
    room.recomputeIdleState();
    room.lastActivity = Date.now();
    sendTo(ws, { type: 'joined', roomId: room.id, symbol, token: newToken });
    this.broadcast(room, 'player_joined');
  }

  detachSocket(ws) {
    const room = this.roomForSocket(ws);
    if (!room) {
      this.unbind(ws);
      return null;
    }
    const symbol = ws.player.symbol;
    const slot = room.slots[symbol];
    if (slot && slot.ws === ws) {
      this.releaseSlot(room, symbol, { resetGame: true });
    }
    this.unbind(ws);
    return room;
  }

  releaseSlot(room, symbol, { resetGame = false } = {}) {
    const slot = room.slots[symbol];
    if (!slot) return;
    if (slot.ws) this.unbind(slot.ws);
    room.slots[symbol] = null;
    room.rematch[symbol] = false;
    if (resetGame) {
      const inProgress =
        room.state === State.PLAYING ||
        room.state === State.PAUSED ||
        room.state === State.FINISHED;
      if (inProgress) {
        room.resetGame();
        room.state = State.READY;
      }
    }
    room.recomputeIdleState();
    room.lastActivity = Date.now();
  }

  requireRoom(ws) {
    const room = this.roomForSocket(ws);
    if (!room) {
      throw new GameError(ErrorCode.NOT_IN_ROOM);
    }
    return room;
  }

  startGame(ws) {
    const room = this.requireRoom(ws);
    const symbol = ws.player.symbol;
    if (room.state !== State.READY) {
      throw new GameError(ErrorCode.INVALID_STATE);
    }
    if (!room.bothOnline()) {
      throw new GameError(ErrorCode.NOT_READY);
    }
    room.resetGame();
    room.state = State.PLAYING;
    room.lastActivity = Date.now();
    this.broadcast(room, 'game_started');
    void symbol;
  }

  move(ws, msg) {
    const room = this.requireRoom(ws);
    const symbol = ws.player.symbol;
    if (room.state === State.FINISHED) {
      throw new GameError(ErrorCode.GAME_FINISHED);
    }
    if (room.state === State.PAUSED) {
      throw new GameError(ErrorCode.NOT_PLAYING);
    }
    if (room.state !== State.PLAYING) {
      throw new GameError(ErrorCode.NOT_PLAYING);
    }
    if (!room.bothOnline()) {
      throw new GameError(ErrorCode.OPPONENT_OFFLINE);
    }
    if (room.currentTurn !== symbol) {
      throw new GameError(ErrorCode.NOT_YOUR_TURN);
    }
    const cell = msg.cell;
    if (!isValidCell(cell)) {
      throw new GameError(ErrorCode.INVALID_CELL);
    }
    if (room.board[cell] !== null) {
      throw new GameError(ErrorCode.CELL_OCCUPIED);
    }

    room.board = applyMove(room.board, cell, symbol);
    room.lastActivity = Date.now();

    const outcome = evaluateBoard(room.board);
    if (outcome.winner) {
      room.state = State.FINISHED;
      room.winner = outcome.winner;
      room.result = 'WIN';
      room.winningCells = outcome.winningCells;
      this.broadcast(room, 'game_finished');
      return;
    }
    if (outcome.draw) {
      room.state = State.FINISHED;
      room.winner = null;
      room.result = 'DRAW';
      room.winningCells = [];
      this.broadcast(room, 'game_finished');
      return;
    }
    room.currentTurn = otherSymbol(symbol);
    this.broadcast(room, 'move_made');
  }

  rematch(ws) {
    const room = this.requireRoom(ws);
    const symbol = ws.player.symbol;
    if (room.state !== State.FINISHED) {
      throw new GameError(ErrorCode.NOT_FINISHED);
    }
    room.rematch[symbol] = true;
    room.lastActivity = Date.now();
    if (room.rematch.X && room.rematch.O && room.bothOnline()) {
      room.resetGame();
      room.state = State.PLAYING;
      this.broadcast(room, 'rematch_accepted');
      return;
    }
    this.broadcast(room, 'rematch_requested');
  }

  leave(ws) {
    const room = this.roomForSocket(ws);
    if (!room) {
      this.unbind(ws);
      throw new GameError(ErrorCode.NOT_IN_ROOM);
    }
    const symbol = ws.player.symbol;
    this.unbind(ws);
    const slot = room.slots[symbol];
    if (slot) slot.ws = null;
    this.releaseSlot(room, symbol, { resetGame: true });
    sendTo(ws, { type: 'left' });
    if (room.memberCount() > 0) {
      this.broadcast(room, 'player_left');
    } else {
      this.rooms.delete(room.id);
    }
  }

  sync(ws) {
    const room = this.roomForSocket(ws);
    if (!room) {
      throw new GameError(ErrorCode.NOT_IN_ROOM);
    }
    this.emit(ws, room, ws.player.symbol, 'state_sync');
  }

  handleDisconnect(ws) {
    const room = this.roomForSocket(ws);
    if (!room) {
      this.unbind(ws);
      return;
    }
    const symbol = ws.player.symbol;
    const slot = room.slots[symbol];
    if (!slot || slot.ws !== ws) {
      return;
    }
    slot.ws = null;
    slot.online = false;
    this.unbind(ws);
    room.lastActivity = Date.now();
    if (room.state === State.PLAYING) {
      room.state = State.PAUSED;
      this.broadcast(room, 'game_paused');
      return;
    }
    this.broadcast(room, 'player_offline');
  }

  gc(now = Date.now()) {
    for (const [id, room] of this.rooms) {
      const anyOnline =
        (room.slots.X && room.slots.X.online) || (room.slots.O && room.slots.O.online);
      if (room.memberCount() === 0 && now - room.createdAt >= this.emptyRoomTtlMs) {
        this.rooms.delete(id);
        continue;
      }
      if (!anyOnline && now - room.lastActivity >= this.roomTtlMs) {
        this.rooms.delete(id);
      }
    }
  }
}

module.exports = {
  State,
  ErrorCode,
  GameError,
  Room,
  RoomManager,
  sendTo,
};
