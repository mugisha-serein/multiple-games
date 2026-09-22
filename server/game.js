'use strict';

const WIN_LINES = Object.freeze([
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
]);

function createBoard() {
  return Array(9).fill(null);
}

function isValidCell(cell) {
  return Number.isInteger(cell) && cell >= 0 && cell <= 8;
}

function isValidSymbol(symbol) {
  return symbol === 'X' || symbol === 'O';
}

function otherSymbol(symbol) {
  return symbol === 'X' ? 'O' : 'X';
}

function applyMove(board, cell, symbol) {
  if (!isValidCell(cell)) {
    throw new Error('invalid cell');
  }
  if (!isValidSymbol(symbol)) {
    throw new Error('invalid symbol');
  }
  if (board[cell] !== null) {
    throw new Error('cell occupied');
  }
  const next = board.slice();
  next[cell] = symbol;
  return next;
}

function findWinningLine(board, symbol) {
  for (const line of WIN_LINES) {
    if (line.every((i) => board[i] === symbol)) {
      return line.slice();
    }
  }
  return null;
}

function isBoardFull(board) {
  return board.every((cell) => cell !== null);
}

function evaluateBoard(board) {
  const winX = findWinningLine(board, 'X');
  if (winX) {
    return { winner: 'X', winningCells: winX, draw: false };
  }
  const winO = findWinningLine(board, 'O');
  if (winO) {
    return { winner: 'O', winningCells: winO, draw: false };
  }
  if (isBoardFull(board)) {
    return { winner: null, winningCells: [], draw: true };
  }
  return { winner: null, winningCells: [], draw: false };
}

module.exports = {
  WIN_LINES,
  createBoard,
  isValidCell,
  isValidSymbol,
  otherSymbol,
  applyMove,
  findWinningLine,
  isBoardFull,
  evaluateBoard,
};
