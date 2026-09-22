'use strict';

(function () {
  const STORAGE_KEY = 'ttt.session';

  const els = {
    lobby: document.getElementById('lobby'),
    game: document.getElementById('game'),
    btnCreate: document.getElementById('btn-create'),
    joinForm: document.getElementById('join-form'),
    roomInput: document.getElementById('room-input'),
    lobbyError: document.getElementById('lobby-error'),
    lobbyHint: document.getElementById('lobby-hint'),
    roomCode: document.getElementById('room-code'),
    btnCopy: document.getElementById('btn-copy'),
    playerX: document.getElementById('player-x'),
    playerO: document.getElementById('player-o'),
    status: document.getElementById('status'),
    cells: Array.from(document.querySelectorAll('.cell')),
    btnStart: document.getElementById('btn-start'),
    btnRematch: document.getElementById('btn-rematch'),
    btnLeave: document.getElementById('btn-leave'),
    connBanner: document.getElementById('conn-banner'),
    toast: document.getElementById('toast'),
  };

  let ws = null;
  let state = null;
  let session = loadSession();
  let reconnectDelay = 500;
  let reconnectTimer = null;
  let toastTimer = null;
  let intentionalClose = false;
  let pendingAction = null;

  const urlRoom = new URLSearchParams(location.search).get('room');

  function loadSession() {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.roomId && parsed.token && parsed.symbol) return parsed;
      return null;
    } catch {
      return null;
    }
  }

  function saveSession(next) {
    session = next;
    if (next) {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } else {
      sessionStorage.removeItem(STORAGE_KEY);
    }
  }

  function wsUrl() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}`;
  }

  function send(msg) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
      return true;
    }
    showToast('Not connected to server.');
    return false;
  }

  function showLobby(message, hint) {
    els.game.hidden = true;
    els.lobby.hidden = false;
    els.lobbyError.hidden = !message;
    els.lobbyError.textContent = message || '';
    els.lobbyHint.hidden = !hint;
    els.lobbyHint.textContent = hint || '';
    state = null;
  }

  function showGame() {
    els.lobby.hidden = true;
    els.lobbyError.hidden = true;
    els.lobbyHint.hidden = true;
    els.game.hidden = false;
  }

  function showToast(text, ms = 2600) {
    if (!text) return;
    els.toast.textContent = text;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, ms);
  }

  function showBanner(text) {
    els.connBanner.textContent = text;
    els.connBanner.hidden = false;
  }

  function hideBanner() {
    els.connBanner.hidden = true;
  }

  function connect() {
    intentionalClose = false;
    let opened = false;

    try {
      ws = new WebSocket(wsUrl());
    } catch {
      scheduleReconnect();
      return;
    }

    ws.addEventListener('open', () => {
      opened = true;
      reconnectDelay = 500;
      hideBanner();
      if (session) {
        send({ type: 'join_room', roomId: session.roomId, token: session.token });
      } else if (pendingAction === 'create') {
        pendingAction = null;
        send({ type: 'create_room' });
      } else if (pendingAction && pendingAction.type === 'join') {
        const roomId = pendingAction.roomId;
        pendingAction = null;
        send({ type: 'join_room', roomId });
      } else if (urlRoom && !session) {
        send({ type: 'join_room', roomId: urlRoom.toUpperCase() });
      }
    });

    ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      handleMessage(msg);
    });

    ws.addEventListener('close', () => {
      state = null;
      if (intentionalClose) return;
      if (!opened) {
        showBanner('Connection failed. Retrying…');
      } else {
        showBanner('Connection lost. Reconnecting…');
      }
      scheduleReconnect();
    });

    ws.addEventListener('error', () => {
      /* close handler schedules reconnect */
    });
  }

  function scheduleReconnect() {
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
      reconnectDelay = Math.min(reconnectDelay * 1.5, 5000);
      connect();
    }, reconnectDelay);
  }

  function handleMessage(msg) {
    switch (msg.type) {
      case 'joined':
        saveSession({ roomId: msg.roomId, token: msg.token, symbol: msg.symbol });
        showGame();
        break;
      case 'state':
        state = msg.state;
        showGame();
        render(msg.event);
        break;
      case 'error':
        handleError(msg);
        break;
      case 'left':
        saveSession(null);
        showLobby();
        break;
      default:
        break;
    }
  }

  function handleError(msg) {
    const fatalCodes = ['INVALID_TOKEN', 'ROOM_NOT_FOUND'];
    if (session && fatalCodes.includes(msg.code)) {
      saveSession(null);
      showLobby('Room no longer exists. Create or join a new room.');
      intentionalClose = false;
      return;
    }
    if (els.game.hidden) {
      showLobby(msg.message);
    } else {
      showToast(msg.message);
    }
  }

  function shareUrl(roomId) {
    return `${location.origin}${location.pathname}?room=${roomId}`;
  }

  function bothOnline(s) {
    return s.players.X.online && s.players.O.online;
  }

  function canMove(s, index) {
    return (
      s.roomState === 'PLAYING' &&
      bothOnline(s) &&
      s.currentTurn === s.you &&
      s.board[index] === null
    );
  }

  function statusFor(s) {
    const you = s.you;
    if (s.roomState === 'WAITING') {
      return {
        text: 'Waiting for another player… Share the room code with your opponent.',
        tone: 'muted',
      };
    }
    if (s.roomState === 'READY') {
      if (!bothOnline(s)) {
        return { text: 'Waiting for both players to be online.', tone: 'warn' };
      }
      return { text: 'Both players are ready.', tone: '' };
    }
    if (s.roomState === 'PAUSED') {
      return {
        text: 'Opponent disconnected. Game paused. Waiting for opponent to reconnect…',
        tone: 'warn',
      };
    }
    if (s.roomState === 'FINISHED') {
      let base;
      let tone;
      if (s.result === 'DRAW') {
        base = "It's a draw!";
        tone = 'draw';
      } else {
        base = `${s.winner} Wins!`;
        tone = 'win';
        if (s.winner === you) base = 'You win!';
      }
      let sub = '';
      if (s.rematch.you && !s.rematch.opponent) {
        sub = 'Rematch requested — waiting for opponent…';
      } else if (s.rematch.opponent && !s.rematch.you) {
        sub = 'Opponent requested a rematch.';
      }
      return { text: base, sub, tone };
    }
    if (s.currentTurn === you) {
      return { text: 'Your turn', tone: 'you' };
    }
    return { text: "Opponent's turn", tone: '' };
  }

  function renderPlayer(root, symbol, s) {
    const info = s.players[symbol];
    root.classList.toggle('is-offline', !info.online);
    root.classList.toggle(
      'is-turn',
      s.roomState === 'PLAYING' && s.currentTurn === symbol
    );
    root.querySelector('.presence-text').textContent = info.online ? 'Online' : 'Offline';
    root.querySelector('.you-badge').hidden = s.you !== symbol;
  }

  function renderBoard(s) {
    s.board.forEach((value, index) => {
      const cell = els.cells[index];
      const winning = s.winningCells.includes(index);
      cell.textContent = value || '';
      cell.className = 'cell';
      if (value) cell.classList.add(value === 'X' ? 'mark-x' : 'mark-o');
      if (winning) cell.classList.add('win');
      cell.disabled = !canMove(s, index);
      const row = Math.floor(index / 3) + 1;
      const col = (index % 3) + 1;
      const label = value ? value : 'empty';
      cell.setAttribute('aria-label', `Row ${row} column ${col}, ${label}`);
    });
  }

  function renderActions(s) {
    const showStart =
      s.roomState === 'READY' && bothOnline(s);
    els.btnStart.hidden = !showStart;
    els.btnStart.disabled = !showStart;

    const showRematch = s.roomState === 'FINISHED';
    els.btnRematch.hidden = !showRematch;
    if (showRematch) {
      if (s.rematch.you) {
        els.btnRematch.textContent = 'Rematch requested…';
        els.btnRematch.disabled = true;
      } else {
        els.btnRematch.textContent = s.rematch.opponent
          ? 'Accept Rematch'
          : 'Play Again';
        els.btnRematch.disabled = false;
      }
    }
  }

  const EVENT_TOASTS = {
    game_resumed: 'Opponent reconnected. Game resumed.',
    player_online: 'Opponent is online.',
    player_left: 'Opponent left the room.',
    player_joined: 'Opponent joined the room.',
    rematch_accepted: 'Rematch accepted. New game started!',
    game_paused: 'Game paused.',
  };

  function render(event) {
    if (!state) return;
    showGame();
    els.roomCode.textContent = state.roomId;
    renderPlayer(els.playerX, 'X', state);
    renderPlayer(els.playerO, 'O', state);

    const status = statusFor(state);
    els.status.textContent = status.text;
    els.status.dataset.tone = status.tone || '';
    if (status.sub) {
      const sub = document.createElement('span');
      sub.className = 'sub';
      sub.textContent = status.sub;
      els.status.appendChild(sub);
    }

    renderBoard(state);
    renderActions(state);

    if (event && EVENT_TOASTS[event] && event !== 'state_sync') {
      showToast(EVENT_TOASTS[event]);
    }
  }

  els.btnCreate.addEventListener('click', () => {
    if (session) {
      send({ type: 'leave' });
      saveSession(null);
    }
    if (ws && ws.readyState === WebSocket.OPEN) {
      send({ type: 'create_room' });
    } else {
      pendingAction = 'create';
      connect();
    }
  });

  els.joinForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const roomId = els.roomInput.value.trim().toUpperCase();
    if (!roomId) {
      showLobby('Enter a room code to join.');
      return;
    }
    if (session) {
      if (session.roomId === roomId) {
        send({ type: 'sync' });
        showGame();
        return;
      }
      send({ type: 'leave' });
      saveSession(null);
    }
    if (ws && ws.readyState === WebSocket.OPEN) {
      send({ type: 'join_room', roomId });
    } else {
      pendingAction = { type: 'join', roomId };
      connect();
    }
  });

  els.roomInput.addEventListener('input', () => {
    els.roomInput.value = els.roomInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  });

  els.btnCopy.addEventListener('click', async () => {
    if (!state) return;
    const url = shareUrl(state.roomId);
    try {
      await navigator.clipboard.writeText(url);
      showToast('Invite link copied.');
    } catch {
      showToast(url, 4000);
    }
  });

  els.btnStart.addEventListener('click', () => {
    send({ type: 'start_game' });
  });

  els.btnRematch.addEventListener('click', () => {
    send({ type: 'rematch' });
  });

  els.btnLeave.addEventListener('click', () => {
    intentionalClose = true;
    send({ type: 'leave' });
    saveSession(null);
    showLobby();
    clearTimeout(reconnectTimer);
    if (ws) {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
    setTimeout(connect, 100);
  });

  els.cells.forEach((cell) => {
    cell.addEventListener('click', () => {
      if (!state) return;
      const index = Number(cell.dataset.cell);
      if (!canMove(state, index)) return;
      send({ type: 'move', cell: index });
    });
  });

  if (urlRoom && !session) {
    els.roomInput.value = urlRoom.toUpperCase();
  }

  connect();
})();
