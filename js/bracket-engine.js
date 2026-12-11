/**
 * Pure tournament bracket engine supporting:
 * - Single Elimination (with optional 3rd place match)
 * - Double Elimination (with optional Grand Finals reset)
 * - Round Robin
 *
 * Designed for zero-dependency ES module usage in browser or tests.
 */

export const BYE_ID = '__BYE__';

export function createByeParticipant() {
  return { id: BYE_ID, name: 'BYE', isBye: true };
}

export function isBye(participant) {
  return Boolean(participant && participant.id === BYE_ID);
}

/**
 * Generates standard bracket seeding order for power-of-2 size P.
 * E.g. P=4 -> [0, 3, 1, 2]; P=8 -> [0, 7, 3, 4, 1, 6, 2, 5]
 * This ensures top seeds are separated and BYEs (at the end of the list)
 * never face each other in Round 1.
 */
export function getSeedOrder(bracketSize) {
  let order = [0, 1];
  while (order.length < bracketSize) {
    const nextSize = order.length * 2;
    const next = [];
    for (const seed of order) {
      next.push(seed);
      next.push(nextSize - 1 - seed);
    }
    order = next;
  }
  return order;
}

export function nextPowerOfTwo(n) {
  let p = 1;
  while (p < n) p *= 2;
  return p;
}

function makeMatch({
  id,
  bracket, // 'wb' | 'lb' | 'gf' | 'third' | 'rr'
  round,
  index,
  label = '',
  a = null,
  b = null,
  nextWin = null, // { matchId, slot: 'a' | 'b' }
  nextLose = null, // { matchId, slot: 'a' | 'b' }
}) {
  return {
    id,
    bracket,
    round,
    index,
    label,
    a,
    b,
    winner: null, // 'a' | 'b' | null
    autoBye: false,
    nextWin,
    nextLose,
  };
}

/**
 * Returns the winning participant object of a match, or null if undecided.
 */
export function getMatchWinner(match) {
  if (!match || !match.winner) return null;
  return match.winner === 'a' ? match.a : match.b;
}

/**
 * Returns the losing participant object of a match, or null if undecided.
 */
export function getMatchLoser(match) {
  if (!match || !match.winner) return null;
  return match.winner === 'a' ? match.b : match.a;
}

/**
 * Creates a full tournament state object.
 */
export function createTournament({
  name = 'Party Cup',
  type = 'single',
  participants = [],
  options = {},
}) {
  const cleanParticipants = participants
    .filter((p) => p && p.name && p.name.trim())
    .map((p, idx) => ({
      id: p.id || `p_${idx + 1}`,
      name: p.name.trim(),
      seed: idx + 1,
      isBye: false,
    }));

  if (cleanParticipants.length < 2) {
    throw new Error('At least 2 participants are required.');
  }

  const normalizedOptions = {
    thirdPlaceMatch: options.thirdPlaceMatch ?? true,
    grandFinalsReset: options.grandFinalsReset ?? true,
  };

  let matches = [];
  let meta = {};

  if (type === 'single') {
    ({ matches, meta } = buildSingleElimination(cleanParticipants, normalizedOptions));
  } else if (type === 'double') {
    ({ matches, meta } = buildDoubleElimination(cleanParticipants, normalizedOptions));
  } else if (type === 'round_robin') {
    ({ matches, meta } = buildRoundRobin(cleanParticipants));
  } else {
    throw new Error(`Unsupported tournament type: ${type}`);
  }

  const state = {
    id: `t_${Date.now()}`,
    name: name.trim() || 'Party Cup',
    type,
    options: normalizedOptions,
    participants: cleanParticipants,
    matches,
    meta,
    createdAt: new Date().toISOString(),
  };

  propagateAll(state);
  return state;
}

function buildSingleElimination(participants, options) {
  const n = participants.length;
  const size = nextPowerOfTwo(n);
  const rounds = Math.log2(size);
  const seedOrder = getSeedOrder(size);

  const padded = [...participants];
  while (padded.length < size) {
    padded.push(createByeParticipant());
  }

  const matches = [];
  const matchGrid = [];

  for (let r = 1; r <= rounds; r++) {
    const count = size / Math.pow(2, r);
    const roundMatches = [];
    for (let i = 0; i < count; i++) {
      const id = `wb_r${r}_m${i + 1}`;
      let label = `Round ${r}`;
      if (r === rounds) label = 'Finals';
      else if (r === rounds - 1 && rounds >= 2) label = 'Semifinals';
      else if (r === rounds - 2 && rounds >= 3) label = 'Quarterfinals';

      const m = makeMatch({
        id,
        bracket: 'wb',
        round: r,
        index: i,
        label,
      });

      if (r === 1) {
        m.a = padded[seedOrder[i * 2]];
        m.b = padded[seedOrder[i * 2 + 1]];
      }

      roundMatches.push(m);
      matches.push(m);
    }
    matchGrid.push(roundMatches);
  }

  // Wire nextWin
  for (let r = 0; r < rounds - 1; r++) {
    for (let i = 0; i < matchGrid[r].length; i++) {
      const target = matchGrid[r + 1][Math.floor(i / 2)];
      matchGrid[r][i].nextWin = {
        matchId: target.id,
        slot: i % 2 === 0 ? 'a' : 'b',
      };
    }
  }

  // Optional 3rd place match when >= 4 participants (rounds >= 2)
  let hasThirdPlace = false;
  if (options.thirdPlaceMatch && rounds >= 2) {
    hasThirdPlace = true;
    const thirdMatch = makeMatch({
      id: 'third_m1',
      bracket: 'third',
      round: rounds,
      index: 1,
      label: '3rd Place Match',
    });
    const semis = matchGrid[rounds - 2];
    semis[0].nextLose = { matchId: thirdMatch.id, slot: 'a' };
    semis[1].nextLose = { matchId: thirdMatch.id, slot: 'b' };
    matches.push(thirdMatch);
  }

  return {
    matches,
    meta: {
      bracketSize: size,
      wbRounds: rounds,
      lbRounds: 0,
      hasThirdPlace,
    },
  };
}

function buildDoubleElimination(participants, options) {
  const n = participants.length;
  const size = nextPowerOfTwo(n);
  const k = Math.log2(size);
  const seedOrder = getSeedOrder(size);

  const padded = [...participants];
  while (padded.length < size) {
    padded.push(createByeParticipant());
  }

  const matches = [];
  const wbGrid = [];

  // 1. Winners Bracket
  for (let r = 1; r <= k; r++) {
    const count = size / Math.pow(2, r);
    const roundMatches = [];
    for (let i = 0; i < count; i++) {
      const id = `wb_r${r}_m${i + 1}`;
      let label = `Winners R${r}`;
      if (r === k) label = 'Winners Final';
      else if (r === k - 1 && k >= 2) label = 'Winners Semis';

      const m = makeMatch({
        id,
        bracket: 'wb',
        round: r,
        index: i,
        label,
      });

      if (r === 1) {
        m.a = padded[seedOrder[i * 2]];
        m.b = padded[seedOrder[i * 2 + 1]];
      }

      roundMatches.push(m);
      matches.push(m);
    }
    wbGrid.push(roundMatches);
  }

  // Wire WB nextWin
  for (let r = 0; r < k - 1; r++) {
    for (let i = 0; i < wbGrid[r].length; i++) {
      const target = wbGrid[r + 1][Math.floor(i / 2)];
      wbGrid[r][i].nextWin = {
        matchId: target.id,
        slot: i % 2 === 0 ? 'a' : 'b',
      };
    }
  }

  // 2. Losers Bracket (only exists when k >= 2, i.e., size >= 4)
  const lbGrid = [];
  const lbRoundsCount = k >= 2 ? 2 * (k - 1) : 0;

  if (k >= 2) {
    for (let lr = 1; lr <= lbRoundsCount; lr++) {
      // Number of matches in LB round lr:
      // lr=1,2 -> size/4; lr=3,4 -> size/8; ...
      const pairIndex = Math.floor((lr - 1) / 2); // 0,0, 1,1, ...
      const count = size / Math.pow(2, pairIndex + 2);
      const roundMatches = [];
      for (let i = 0; i < count; i++) {
        const id = `lb_r${lr}_m${i + 1}`;
        let label = `Losers R${lr}`;
        if (lr === lbRoundsCount) label = 'Losers Final';
        else if (lr === lbRoundsCount - 1 && lbRoundsCount >= 2) label = 'Losers Semis';

        const m = makeMatch({
          id,
          bracket: 'lb',
          round: lr,
          index: i,
          label,
        });
        roundMatches.push(m);
        matches.push(m);
      }
      lbGrid.push(roundMatches);
    }

    // Wire LB nextWin
    for (let lr = 0; lr < lbRoundsCount - 1; lr++) {
      const curr = lbGrid[lr];
      const next = lbGrid[lr + 1];
      if (curr.length === next.length) {
        // Consolidation -> Major drop-down: LB winners go to slot 'a'
        for (let i = 0; i < curr.length; i++) {
          curr[i].nextWin = { matchId: next[i].id, slot: 'a' };
        }
      } else {
        // Major -> Minor consolidation: pairs merge into next[i/2]
        for (let i = 0; i < curr.length; i++) {
          curr[i].nextWin = {
            matchId: next[Math.floor(i / 2)].id,
            slot: i % 2 === 0 ? 'a' : 'b',
          };
        }
      }
    }

    // Wire WB R1 losers into LB R1
    for (let i = 0; i < wbGrid[0].length; i++) {
      wbGrid[0][i].nextLose = {
        matchId: lbGrid[0][Math.floor(i / 2)].id,
        slot: i % 2 === 0 ? 'a' : 'b',
      };
    }

    // Wire WB R(r) losers (for r = 2..k) into LB major rounds (lr = 2*(r-1))
    // Reverse/cross order on alternating drop-downs to minimize rematches
    for (let wbIdx = 1; wbIdx < k; wbIdx++) {
      const lbIdx = 2 * wbIdx - 1; // 1, 3, 5...
      const wbRound = wbGrid[wbIdx];
      const lbRound = lbGrid[lbIdx];
      const shouldReverse = wbIdx % 2 === 1;
      for (let i = 0; i < wbRound.length; i++) {
        const targetIdx = shouldReverse ? lbRound.length - 1 - i : i;
        wbRound[i].nextLose = {
          matchId: lbRound[targetIdx].id,
          slot: 'b',
        };
      }
    }
  }

  // 3. Grand Finals
  const gf1 = makeMatch({
    id: 'gf_m1',
    bracket: 'gf',
    round: 1,
    index: 0,
    label: 'Grand Finals',
  });
  matches.push(gf1);

  wbGrid[k - 1][0].nextWin = { matchId: gf1.id, slot: 'a' };

  if (k >= 2) {
    lbGrid[lbRoundsCount - 1][0].nextWin = { matchId: gf1.id, slot: 'b' };
  } else {
    // 2-player double elimination: WB R1 loser goes straight to GF slot B
    wbGrid[0][0].nextLose = { matchId: gf1.id, slot: 'b' };
  }

  if (options.grandFinalsReset) {
    const gf2 = makeMatch({
      id: 'gf_m2',
      bracket: 'gf',
      round: 2,
      index: 0,
      label: 'Grand Finals Reset',
    });
    matches.push(gf2);
  }

  return {
    matches,
    meta: {
      bracketSize: size,
      wbRounds: k,
      lbRounds: lbRoundsCount,
      hasReset: options.grandFinalsReset,
    },
  };
}

function buildRoundRobin(participants) {
  const list = [...participants];
  if (list.length % 2 === 1) {
    list.push(createByeParticipant());
  }

  const n = list.length;
  const rounds = n - 1;
  const matchesPerRound = n / 2;
  const matches = [];

  // Circle method (fix index 0, rotate rest)
  const rotating = list.slice(1);
  for (let r = 1; r <= rounds; r++) {
    const roundList = [list[0], ...rotating];
    for (let i = 0; i < matchesPerRound; i++) {
      const a = roundList[i];
      const b = roundList[n - 1 - i];
      matches.push(
        makeMatch({
          id: `rr_r${r}_m${i + 1}`,
          bracket: 'rr',
          round: r,
          index: i,
          label: `Round ${r}`,
          a,
          b,
        })
      );
    }
    // Rotate clockwise: move last element to front of rotating
    rotating.unshift(rotating.pop());
  }

  return {
    matches,
    meta: {
      rounds,
    },
  };
}

/**
 * Returns a Map of matchId -> match for quick lookup.
 */
export function getMatchMap(state) {
  const map = new Map();
  for (const m of state.matches) {
    map.set(m.id, m);
  }
  return map;
}

/**
 * Recomputes all downstream slots and auto-BYE winners from Round 1 / Round Robin.
 * Preserves manual winners where both participants still match!
 */
export function propagateAll(state) {
  const map = getMatchMap(state);

  // 1. Clear all non-initial participant slots (anything fed by nextWin/nextLose or GF2)
  const fedTargets = new Set();
  for (const m of state.matches) {
    if (m.nextWin) fedTargets.add(`${m.nextWin.matchId}:${m.nextWin.slot}`);
    if (m.nextLose) fedTargets.add(`${m.nextLose.matchId}:${m.nextLose.slot}`);
  }
  if (map.has('gf_m2')) {
    fedTargets.add('gf_m2:a');
    fedTargets.add('gf_m2:b');
  }

  for (const m of state.matches) {
    if (fedTargets.has(`${m.id}:a`)) m.a = null;
    if (fedTargets.has(`${m.id}:b`)) m.b = null;
    m.autoBye = false;
  }

  // 2. Topological-style pass: iterate until no changes occur
  let changed = true;
  let guard = 0;
  while (changed && guard < 100) {
    changed = false;
    guard++;

    for (const m of state.matches) {
      // Clear manual winner if one of the participants disappeared or is BYE
      if (m.winner && !m.autoBye) {
        if (!m.a || !m.b || isBye(m.a) || isBye(m.b)) {
          m.winner = null;
          changed = true;
        }
      }

      // Auto-resolve BYEs when both slots are populated and at least one is BYE
      if (m.a && m.b) {
        if (isBye(m.a) && isBye(m.b)) {
          if (m.winner !== 'a' || !m.autoBye) {
            m.winner = 'a';
            m.autoBye = true;
            changed = true;
          }
        } else if (isBye(m.a) && !isBye(m.b)) {
          if (m.winner !== 'b' || !m.autoBye) {
            m.winner = 'b';
            m.autoBye = true;
            changed = true;
          }
        } else if (!isBye(m.a) && isBye(m.b)) {
          if (m.winner !== 'a' || !m.autoBye) {
            m.winner = 'a';
            m.autoBye = true;
            changed = true;
          }
        }
      }

      // Propagate winner and loser to next matches
      if (m.winner) {
        const w = getMatchWinner(m);
        const l = getMatchLoser(m);

        if (m.nextWin) {
          const target = map.get(m.nextWin.matchId);
          if (target && target[m.nextWin.slot]?.id !== w?.id) {
            target[m.nextWin.slot] = w;
            changed = true;
          }
        }
        if (m.nextLose) {
          const target = map.get(m.nextLose.matchId);
          if (target && target[m.nextLose.slot]?.id !== l?.id) {
            target[m.nextLose.slot] = l;
            changed = true;
          }
        }
      }
    }

    // Handle Grand Finals Reset (gf_m2)
    const gf1 = map.get('gf_m1');
    const gf2 = map.get('gf_m2');
    if (gf1 && gf2) {
      // Reset is only active if LB Champion (slot 'b') wins GF1
      if (gf1.winner === 'b' && gf1.a && gf1.b) {
        if (gf2.a?.id !== gf1.a.id || gf2.b?.id !== gf1.b.id) {
          gf2.a = gf1.a;
          gf2.b = gf1.b;
          changed = true;
        }
      } else {
        if (gf2.a !== null || gf2.b !== null || gf2.winner !== null) {
          gf2.a = null;
          gf2.b = null;
          gf2.winner = null;
          changed = true;
        }
      }
    }
  }
}

/**
 * Sets or clears the winner of a match and re-propagates the bracket.
 * @param {object} state
 * @param {string} matchId
 * @param {'a' | 'b' | null} winnerSlot
 */
export function setMatchWinner(state, matchId, winnerSlot) {
  const map = getMatchMap(state);
  const match = map.get(matchId);
  if (!match) return false;
  if (match.autoBye) return false;
  if (!match.a || !match.b || isBye(match.a) || isBye(match.b)) return false;

  // Toggle off if clicking the already-selected winner
  const nextWinner = match.winner === winnerSlot ? null : winnerSlot;

  // If changing an existing winner, clear downstream manual winners that might have been affected
  if (match.winner && match.winner !== nextWinner) {
    clearDownstreamManualWinners(state, match);
  }

  match.winner = nextWinner;
  propagateAll(state);
  return true;
}

function clearDownstreamManualWinners(state, startMatch) {
  const map = getMatchMap(state);
  const queue = [];
  if (startMatch.nextWin) queue.push(startMatch.nextWin.matchId);
  if (startMatch.nextLose) queue.push(startMatch.nextLose.matchId);
  if (startMatch.id === 'gf_m1' && map.has('gf_m2')) queue.push('gf_m2');

  const visited = new Set();
  while (queue.length > 0) {
    const id = queue.shift();
    if (visited.has(id)) continue;
    visited.add(id);

    const m = map.get(id);
    if (!m) continue;
    if (!m.autoBye) {
      m.winner = null;
    }
    if (m.nextWin) queue.push(m.nextWin.matchId);
    if (m.nextLose) queue.push(m.nextLose.matchId);
    if (m.id === 'gf_m1' && map.has('gf_m2')) queue.push('gf_m2');
  }
}

/**
 * Checks whether a slot in a match can be swapped with another slot.
 * In Elimination, any Round 1 WB slot can be swapped if the match hasn't been manually played.
 * In Round Robin, any slot in an unplayed match can be swapped (or we swap participants globally).
 */
export function canSwapSlot(state, matchId) {
  const map = getMatchMap(state);
  const m = map.get(matchId);
  if (!m) return false;
  if (state.type === 'round_robin') {
    return !m.winner || m.autoBye;
  }
  return m.bracket === 'wb' && m.round === 1 && (!m.winner || m.autoBye);
}

/**
 * Swaps two participant slots in Round 1 (or unplayed Round Robin matches)
 * and re-propagates BYEs and downstream slots.
 */
export function swapSlots(state, matchId1, slot1, matchId2, slot2) {
  if (matchId1 === matchId2 && slot1 === slot2) return false;
  if (!canSwapSlot(state, matchId1) || !canSwapSlot(state, matchId2)) return false;

  const map = getMatchMap(state);
  const m1 = map.get(matchId1);
  const m2 = map.get(matchId2);

  const temp = m1[slot1];
  m1[slot1] = m2[slot2];
  m2[slot2] = temp;

  // Reset autoBye flags on both so propagateAll recomputes cleanly
  if (m1.autoBye) {
    m1.winner = null;
    m1.autoBye = false;
  }
  if (m2.autoBye) {
    m2.winner = null;
    m2.autoBye = false;
  }

  // Clear downstream manual winners if any existed from previous BYE propagation
  clearDownstreamManualWinners(state, m1);
  clearDownstreamManualWinners(state, m2);

  propagateAll(state);
  return true;
}

/**
 * Computes Round Robin standings.
 */
export function getRoundRobinStandings(state) {
  const stats = new Map();
  for (const p of state.participants) {
    stats.set(p.id, {
      participant: p,
      played: 0,
      wins: 0,
      losses: 0,
    });
  }

  for (const m of state.matches) {
    if (!m.a || !m.b || isBye(m.a) || isBye(m.b)) continue;
    if (!m.winner) continue;

    const w = getMatchWinner(m);
    const l = getMatchLoser(m);
    if (w && stats.has(w.id)) {
      stats.get(w.id).played++;
      stats.get(w.id).wins++;
    }
    if (l && stats.has(l.id)) {
      stats.get(l.id).played++;
      stats.get(l.id).losses++;
    }
  }

  // Head-to-head lookup for tie-breaking
  const h2h = new Map();
  for (const m of state.matches) {
    if (!m.winner || isBye(m.a) || isBye(m.b)) continue;
    const w = getMatchWinner(m);
    const l = getMatchLoser(m);
    h2h.set(`${w.id}>${l.id}`, true);
  }

  const rows = Array.from(stats.values());
  rows.sort((x, y) => {
    if (y.wins !== x.wins) return y.wins - x.wins;
    if (h2h.has(`${x.participant.id}>${y.participant.id}`)) return -1;
    if (h2h.has(`${y.participant.id}>${x.participant.id}`)) return 1;
    if (x.losses !== y.losses) return x.losses - y.losses;
    return x.participant.seed - y.participant.seed;
  });

  return rows.map((row, idx) => ({ ...row, rank: idx + 1 }));
}

/**
 * Returns { first, second, third, isComplete } for the current tournament state.
 */
export function getPodium(state) {
  const map = getMatchMap(state);

  if (state.type === 'single') {
    const finalMatch = map.get(`wb_r${state.meta.wbRounds}_m1`);
    const first = getMatchWinner(finalMatch);
    const second = getMatchLoser(finalMatch);
    let third = null;

    if (state.meta.hasThirdPlace) {
      const thirdMatch = map.get('third_m1');
      const w = getMatchWinner(thirdMatch);
      if (w && !isBye(w)) third = w;
    }

    const isComplete = Boolean(
      first && second && (!state.meta.hasThirdPlace || third || isThirdMatchBye(map.get('third_m1')))
    );
    return { first, second, third, isComplete };
  }

  if (state.type === 'double') {
    const gf1 = map.get('gf_m1');
    const gf2 = map.get('gf_m2');
    let first = null;
    let second = null;
    let third = null;

    if (state.meta.lbRounds > 0) {
      const lbFinal = map.get(`lb_r${state.meta.lbRounds}_m1`);
      const l = getMatchLoser(lbFinal);
      if (l && !isBye(l)) third = l;
    }

    if (gf1?.winner) {
      if (gf1.winner === 'a') {
        first = gf1.a;
        second = gf1.b;
      } else if (gf2) {
        if (gf2.winner) {
          first = getMatchWinner(gf2);
          second = getMatchLoser(gf2);
        }
      } else {
        first = gf1.b;
        second = gf1.a;
      }
    }

    return {
      first,
      second,
      third,
      isComplete: Boolean(first && second),
    };
  }

  if (state.type === 'round_robin') {
    const playableMatches = state.matches.filter(
      (m) => m.a && m.b && !isBye(m.a) && !isBye(m.b)
    );
    const allDone = playableMatches.length > 0 && playableMatches.every((m) => Boolean(m.winner));
    if (!allDone) {
      return { first: null, second: null, third: null, isComplete: false };
    }
    const standings = getRoundRobinStandings(state);
    return {
      first: standings[0]?.participant || null,
      second: standings[1]?.participant || null,
      third: standings[2]?.participant || null,
      isComplete: true,
    };
  }

  return { first: null, second: null, third: null, isComplete: false };
}

function isThirdMatchBye(m) {
  if (!m) return true;
  return Boolean(m.a && m.b && isBye(m.a) && isBye(m.b));
}
