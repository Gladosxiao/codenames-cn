'use strict';

const { createRng } = require('../src/util');

const POSITIONS = ['first', 'second', 'third'];

function buildRoles(startIndex, scheme) {
  const counts = scheme === 'balanced'
    ? [7, 7, 7]
    : scheme === 'equal-eight'
      ? [8, 8, 8]
      : scheme === 'descending'
        ? [9, 8, 7]
        : scheme === 'double-compensated'
          ? [8, 8, 7]
          : scheme === 'first-heavy'
            ? [9, 7, 7]
            : [8, 7, 7];
  const roles = [];
  for (let offset = 0; offset < 3; offset += 1) {
    const team = (startIndex + offset) % 3;
    for (let i = 0; i < counts[offset]; i += 1) roles.push({ role: team, revealed: false });
  }
  const neutralCount = 24 - roles.length;
  for (let i = 0; i < neutralCount; i += 1) roles.push({ role: 'neutral', revealed: false });
  roles.push({ role: 'assassin', revealed: false });
  return roles;
}

function shuffle(items, rng) {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng.next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function remaining(cards, role) {
  return cards.reduce((sum, card) => sum + (!card.revealed && card.role === role ? 1 : 0), 0);
}

function playOne(seed, scheme, accuracy, startIndex) {
  const rng = createRng(seed);
  const cards = shuffle(buildRoles(startIndex, scheme), rng).map(card => ({ ...card }));
  const eliminated = [false, false, false];
  let turn = startIndex;
  let turns = 0;
  let guesses = 0;
  let assassinHits = 0;

  while (turns < 600) {
    if (eliminated[turn]) {
      turn = (turn + 1) % 3;
      continue;
    }
    turns += 1;
    const ownLeft = remaining(cards, turn);
    const clueSize = Math.min(ownLeft, 1 + Math.floor(rng.next() * 3));
    const maxGuesses = clueSize + 1;
    let turnEnded = false;

    for (let attempt = 0; attempt < maxGuesses && !turnEnded; attempt += 1) {
      guesses += 1;
      const hitOwn = rng.next() < accuracy;
      let card;
      if (hitOwn) {
        const ownCards = cards.filter(candidate => !candidate.revealed && candidate.role === turn);
        card = ownCards[Math.floor(rng.next() * ownCards.length)];
      } else {
        const misses = cards.filter(candidate => !candidate.revealed && candidate.role !== turn);
        card = misses[Math.floor(rng.next() * misses.length)];
      }
      if (!card) break;
      card.revealed = true;

      if (card.role === 'assassin') {
        assassinHits += 1;
        eliminated[turn] = true;
        const survivors = [0, 1, 2].filter(team => !eliminated[team]);
        if (survivors.length === 1) {
          return { winner: survivors[0], startIndex, turns, guesses, assassinHits, reason: 'survival' };
        }
        turnEnded = true;
        continue;
      }

      for (let team = 0; team < 3; team += 1) {
        if (!eliminated[team] && remaining(cards, team) === 0) {
          return { winner: team, startIndex, turns, guesses, assassinHits, reason: 'allFound' };
        }
      }

      if (card.role !== turn) turnEnded = true;
    }
    turn = (turn + 1) % 3;
  }
  return { winner: -1, startIndex, turns, guesses, assassinHits, reason: 'stalled' };
}

function simulate({ games = 30000, scheme = 'compensated', accuracy = 0.78, seed = 'triad-balance-v1' } = {}) {
  const positionWins = [0, 0, 0];
  const reasons = { allFound: 0, survival: 0, stalled: 0 };
  let turns = 0;
  let guesses = 0;
  let assassinHits = 0;
  for (let i = 0; i < games; i += 1) {
    const result = playOne(`${seed}:${scheme}:${accuracy}:${i}`, scheme, accuracy, i % 3);
    if (result.winner >= 0) positionWins[(result.winner - result.startIndex + 3) % 3] += 1;
    reasons[result.reason] += 1;
    turns += result.turns;
    guesses += result.guesses;
    assassinHits += result.assassinHits;
  }
  const pct = value => Number((value * 100 / games).toFixed(3));
  return {
    games,
    scheme,
    accuracy,
    positionWinRate: Object.fromEntries(POSITIONS.map((name, index) => [name, pct(positionWins[index])])),
    maxPositionSpreadPoints: Number((Math.max(...positionWins.map(pct)) - Math.min(...positionWins.map(pct))).toFixed(3)),
    averageTurns: Number((turns / games).toFixed(2)),
    averageGuesses: Number((guesses / games).toFixed(2)),
    averageAssassinHits: Number((assassinHits / games).toFixed(3)),
    reasons: Object.fromEntries(Object.entries(reasons).map(([key, value]) => [key, pct(value)]))
  };
}

function main() {
  const gamesArg = process.argv.find(arg => arg.startsWith('--games='));
  const games = gamesArg ? Math.max(100, Number(gamesArg.split('=')[1]) || 30000) : 30000;
  const schemes = ['balanced', 'compensated', 'double-compensated', 'first-heavy', 'descending', 'equal-eight'];
  const accuracies = [0.65, 0.78, 0.88];
  const results = [];
  for (const accuracy of accuracies) {
    for (const scheme of schemes) results.push(simulate({ games, scheme, accuracy }));
  }
  console.log(JSON.stringify({ model: 'equal-skill spymasters; 1-3 target clues; N+1 guesses; assassin eliminates acting team', results }, null, 2));
}

if (require.main === module) main();

module.exports = { playOne, simulate, buildRoles };
