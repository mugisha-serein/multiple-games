# Multiplayer Tic-Tac-Toe

A polished real-time **2-player Tic-Tac-Toe** game that runs in the browser with a **server-authoritative** Node.js backend. Two players join the same room over WebSockets, see each other's online status, and always render the same authoritative game state.

## Features

- **Online multiplayer** — exactly two players per room over WebSockets
- **Server-authoritative state** — the server owns rooms, symbols, turns, moves, winners, and presence; clients only render broadcasts
- **Room system** — create or share a room code (`?room=ABCD` invite links); third players are rejected from full rooms
- **State machine** — `WAITING → READY → PLAYING → PAUSED / FINISHED`
- **Player presence** — WebSocket heartbeat ping/pong; online/offline indicators driven by real connection liveness
- **Pause on disconnect** — mid-game disconnect pauses the board (no forfeit win); reconnect with a secret token restores identity, board, and turn, then resumes
- **Full validation** — wrong turn, occupied cell, invalid index, not-a-member, paused/finished game, malformed messages all rejected server-side
- **Win/draw detection** — all 8 winning lines, winning-cell highlight animation, draw on a full board
- **Rematch flow** — both players must accept; board, winner, and turn reset in the same room
- **Race-safe moves** — single-threaded validate-then-mutate; simultaneous claims of the same cell: only one succeeds
- **Responsive UI** — desktop, tablet, and mobile; no horizontal overflow

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | HTML, CSS, vanilla JavaScript |
| Backend | Node.js + [`ws`](https://github.com/websockets/ws) |
| Transport | WebSockets (same port as static files) |
| Tests | Node built-in `node:test` |

## Getting started

```bash
npm install
npm start          # http://localhost:3000
```

Optional: `PORT=8080 npm start`

### Play

1. Browser A: **Create Room** → share the invite link or room code.
2. Browser B: open the link (or enter the code) → **Join**.
3. When both players are online, either player clicks **Start Game**.
4. X moves first; take turns. Win, draw, or disconnect/pause/reconnect as needed.
5. After a finished game, both players click **Play Again** to rematch.

## Architecture

```
                 ┌────────────────┐
                 │  Game Server   │
                 │  Authoritative │
                 │  Game State    │
                 └───────┬────────┘
                         │ WebSocket
                    ┌────┴────┐
                 Client A   Client B
                 Player X   Player O
```

The browser never keeps an independent board. Every state change is computed on the server and broadcast to both sockets; the UI re-renders from that state.

### Project layout

```
server/
  game.js      # Pure rules: board, win lines, draw
  room.js      # Rooms, state machine, tokens, presence, validation, rematch
  index.js     # HTTP static file server + WebSocket + heartbeat
public/
  index.html   # Lobby + game markup
  style.css    # Responsive UI, interaction states, animations
  app.js       # WS client, reconnect, render-from-state
test/
  game.test.js         # Win/draw unit tests
  room.test.js         # Room lifecycle, validation, presence, rematch
  integration.test.js  # Real server + two WS clients end-to-end
```

## Game states

| State | Meaning |
|---|---|
| `WAITING` | One player; share the room code |
| `READY` | Both slots filled; Start Game enabled only when both are online |
| `PLAYING` | Active game; turns alternate (X first) |
| `PAUSED` | A player disconnected mid-game; board frozen until reconnect |
| `FINISHED` | Win or draw; rematch requires both players to accept |

## WebSocket protocol

### Client → Server

| Type | Payload | Description |
|---|---|---|
| `create_room` | — | Create a room; sender becomes X |
| `join_room` | `roomId`, optional `token` | Join by code, or reconnect with token |
| `start_game` | — | Start when `READY` and both online |
| `move` | `cell` (0–8) | Attempt a move |
| `rematch` | — | Request/accept a rematch after `FINISHED` |
| `leave` | — | Free your slot and return to lobby |
| `sync` | — | Request current authoritative state |

### Server → Client

| Type | Description |
|---|---|
| `joined` | `{ roomId, symbol, token }` — store token for reconnect |
| `state` | `{ event, state }` — full authoritative state + event hint |
| `error` | `{ code, message }` — rejected action |
| `left` | Leave acknowledged |

**State events:** `state_sync`, `player_joined`, `player_left`, `player_online`, `player_offline`, `game_started`, `move_made`, `game_paused`, `game_resumed`, `game_finished`, `rematch_requested`, `rematch_accepted`.

**Error codes:** `MALFORMED`, `ROOM_NOT_FOUND`, `ROOM_FULL`, `INVALID_TOKEN`, `NOT_IN_ROOM`, `INVALID_STATE`, `NOT_READY`, `OPPONENT_OFFLINE`, `NOT_PLAYING`, `NOT_YOUR_TURN`, `INVALID_CELL`, `CELL_OCCUPIED`, `GAME_FINISHED`, `NOT_FINISHED`.

## Security model

The client is never trusted:

- Symbol and room membership come from the server-issued **reconnect token**, not from the message
- Extra client fields (`symbol`, `winner`, `board`, …) are ignored
- Every move is validated against authoritative room state before mutation
- Presence is based on real socket liveness (heartbeat), not a client flag

## Testing

```bash
npm test
```

Covers: room creation/join/full-room rejection, player assignment, presence, start requirements, valid/invalid/wrong-turn/occupied moves, all 8 win directions, draw, moves after finish, pause on disconnect, resume on reconnect, state sync, rematch, simultaneous move races, malformed messages, and state-forging attempts.

## License

Private / all rights reserved unless otherwise specified.
