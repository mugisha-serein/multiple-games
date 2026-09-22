'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createBoard,
  isValidCell,
  applyMove,
  findWinningLine,
  isBoardFull,
  evaluateBoard,
  WIN_LINES,
} = require('../server/game');

test('createBoard returns nine empty cells', () => {
  const board = createBoard();
  assert.equal(board.length, 9);
  assert.ok(board.every((c) => c === null));
});

test('isValidCell accepts 0-8 integers only', () => {
  for (let i = 0; i <= 8; i += 1) assert.equal(isValidCell(i), true);
  assert.equal(isValidCell(-1), false);
  assert.equal(isValidCell(9), false);
  assert.equal(isValidCell(1.5), false);
  assert.equal(isValidCell('4'), false);
  assert.equal(isValidCell(null), false);
  assert.equal(isValidCell(undefined), false);
  assert.equal(isValidCell(NaN), false);
});

test('applyMove sets cell and does not mutate original', () => {
  const board = createBoard();
  const next = applyMove(board, 4, 'X');
  assert.equal(next[4], 'X');
  assert.equal(board[4], null);
});

test('applyMove rejects occupied cell and invalid input', () => {
  const board = applyMove(createBoard(), 0, 'X');
  assert.throws(() => applyMove(board, 0, 'O'), /occupied/);
  assert.throws(() => applyMove(board, 99, 'O'), /invalid cell/);
  assert.throws(() => applyMove(board, -1, 'O'), /invalid cell/);
  assert.throws(() => applyMove(board, 1, 'Z'), /invalid symbol/);
});

test('all eight win lines are detected for X', () => {
  for (const line of WIN_LINES) {
    const board = createBoard();
    for (const i of line) board[i] = 'X';
    assert.deepEqual(findWinningLine(board, 'X'), line, `line ${line}`);
  }
});

test('all eight win lines are detected for O', () => {
  for (const line of WIN_LINES) {
    const board = createBoard();
    for (const i of line) board[i] = 'O';
    assert.deepEqual(findWinningLine(board, 'O'), line, `line ${line}`);
  }
});

test('no false wins on partial boards', () => {
  const board = createBoard();
  board[0] = 'X';
  board[1] = 'X';
  board[4] = 'O';
  assert.equal(findWinningLine(board, 'X'), null);
  assert.equal(findWinningLine(board, 'O'), null);
});

test('isBoardFull', () => {
  assert.equal(isBoardFull(createBoard()), false);
  const board = ['X', 'O', 'X', 'X', 'O', 'O', 'O', 'X', 'X'];
  assert.equal(isBoardFull(board), true);
});

test('evaluateBoard reports X win with cells', () => {
  const board = createBoard();
  board[0] = 'X';
  board[1] = 'X';
  board[2] = 'X';
  board[3] = 'O';
  board[4] = 'O';
  const result = evaluateBoard(board);
  assert.equal(result.winner, 'X');
  assert.deepEqual(result.winningCells, [0, 1, 2]);
  assert.equal(result.draw, false);
});

test('evaluateBoard reports O win with cells', () => {
  const board = createBoard();
  board[2] = 'O';
  board[4] = 'O';
  board[6] = 'O';
  const result = evaluateBoard(board);
  assert.equal(result.winner, 'O');
  assert.deepEqual(result.winningCells, [2, 4, 6]);
});

test('evaluateBoard reports draw on full board without winner', () => {
  const board = ['X', 'O', 'X', 'X', 'O', 'O', 'O', 'X', 'X'];
  const result = evaluateBoard(board);
  assert.equal(result.winner, null);
  assert.deepEqual(result.winningCells, []);
  assert.equal(result.draw, true);
});

test('evaluateBoard in progress', () => {
  const board = createBoard();
  board[0] = 'X';
  const result = evaluateBoard(board);
  assert.equal(result.winner, null);
  assert.equal(result.draw, false);
});
