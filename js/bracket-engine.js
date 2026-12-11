/**
 * Pure tournament bracket engine supporting:
 * - Single Elimination (1v1 or 4-player free-for-all heats)
 * - Double Elimination (1v1 or 4-player free-for-all heats)
 * - Round Robin (1v1)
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
  nextWin = null,
  nextLose = null,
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

function makePodMatch({
  id,
  bracket,
  round,
  index,
  label = '',
  slots = [null, null, null, null],
  isFinal = false,
  nextWin = null, // { matchId, slots: [idx1, idx2] }
  nextLose = null, // { matchId, slots: [idx1, idx2] }
}) {
  return {
    id,
    bracket,
    round,
    index,
    label,
    slots,
    rankings: [], // ordered slot indices [0..3], e.g. [2, 0] = slot 2 1st, slot 0 2nd
    isFinal,
    autoBye: false,
    nextWin,
    nextLose,
  };
}

export function getMatchWinner(match) {
  if (!match || !match.winner) return null;
  return match.winner === 'a' ? match.a : match.b;
}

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

  const matchSize =
    type === 'grand_prix' ? 4 : type === 'round_robin' ? 2 : options.matchSize === 4 ? 4 : 2;

  const normalizedOptions = {
    matchSize,
    thirdPlaceMatch: options.thirdPlaceMatch ?? true,
    grandFinalsReset: options.grandFinalsReset ?? true,
    gpRounds: Math.max(1, Math.min(8, Number(options.gpRounds) || 2)),
  };

  let matches = [];
  let meta = {};

  if (type === 'grand_prix') {
    ({ matches, meta } = buildGrandPrix(cleanParticipants, normalizedOptions.gpRounds));
  } else if (matchSize === 4) {
    if (type === 'single') {
      ({ matches, meta } = buildPodSingleElimination(cleanParticipants));
    } else if (type === 'double') {
      ({ matches, meta } = buildPodDoubleElimination(cleanParticipants));
    } else {
      throw new Error(`Unsupported 4-player tournament type: ${type}`);
    }
  } else {
    if (type === 'single') {
      ({ matches, meta } = buildSingleElimination(cleanParticipants, normalizedOptions));
    } else if (type === 'double') {
      ({ matches, meta } = buildDoubleElimination(cleanParticipants, normalizedOptions));
    } else if (type === 'round_robin') {
      ({ matches, meta } = buildRoundRobin(cleanParticipants));
    } else {
      throw new Error(`Unsupported tournament type: ${type}`);
    }
  }

  const state = {
    id: `t_${Date.now()}`,
    name: name.trim() || 'Party Cup',
    type,
    matchSize,
    options: normalizedOptions,
    participants: cleanParticipants,
    matches,
    meta,
    createdAt: new Date().toISOString(),
  };

  propagateAll(state);
  return state;
}

/* ==================== 1v1 BUILDERS ==================== */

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

      const m = makeMatch({ id, bracket: 'wb', round: r, index: i, label });

      if (r === 1) {
        m.a = padded[seedOrder[i * 2]];
        m.b = padded[seedOrder[i * 2 + 1]];
      }

      roundMatches.push(m);
      matches.push(m);
    }
    matchGrid.push(roundMatches);
  }

  for (let r = 0; r < rounds - 1; r++) {
    for (let i = 0; i < matchGrid[r].length; i++) {
      const target = matchGrid[r + 1][Math.floor(i / 2)];
      matchGrid[r][i].nextWin = {
        matchId: target.id,
        slot: i % 2 === 0 ? 'a' : 'b',
      };
    }
  }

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
    meta: { bracketSize: size, wbRounds: rounds, lbRounds: 0, hasThirdPlace },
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

  for (let r = 1; r <= k; r++) {
    const count = size / Math.pow(2, r);
    const roundMatches = [];
    for (let i = 0; i < count; i++) {
      const id = `wb_r${r}_m${i + 1}`;
      let label = `Winners R${r}`;
      if (r === k) label = 'Winners Final';
      else if (r === k - 1 && k >= 2) label = 'Winners Semis';

      const m = makeMatch({ id, bracket: 'wb', round: r, index: i, label });

      if (r === 1) {
        m.a = padded[seedOrder[i * 2]];
        m.b = padded[seedOrder[i * 2 + 1]];
      }

      roundMatches.push(m);
      matches.push(m);
    }
    wbGrid.push(roundMatches);
  }

  for (let r = 0; r < k - 1; r++) {
    for (let i = 0; i < wbGrid[r].length; i++) {
      const target = wbGrid[r + 1][Math.floor(i / 2)];
      wbGrid[r][i].nextWin = {
        matchId: target.id,
        slot: i % 2 === 0 ? 'a' : 'b',
      };
    }
  }

  const lbGrid = [];
  const lbRoundsCount = k >= 2 ? 2 * (k - 1) : 0;

  if (k >= 2) {
    for (let lr = 1; lr <= lbRoundsCount; lr++) {
      const pairIndex = Math.floor((lr - 1) / 2);
      const count = size / Math.pow(2, pairIndex + 2);
      const roundMatches = [];
      for (let i = 0; i < count; i++) {
        const id = `lb_r${lr}_m${i + 1}`;
        let label = `Losers R${lr}`;
        if (lr === lbRoundsCount) label = 'Losers Final';
        else if (lr === lbRoundsCount - 1 && lbRoundsCount >= 2) label = 'Losers Semis';

        const m = makeMatch({ id, bracket: 'lb', round: lr, index: i, label });
        roundMatches.push(m);
        matches.push(m);
      }
      lbGrid.push(roundMatches);
    }

    for (let lr = 0; lr < lbRoundsCount - 1; lr++) {
      const curr = lbGrid[lr];
      const next = lbGrid[lr + 1];
      if (curr.length === next.length) {
        for (let i = 0; i < curr.length; i++) {
          curr[i].nextWin = { matchId: next[i].id, slot: 'a' };
        }
      } else {
        for (let i = 0; i < curr.length; i++) {
          curr[i].nextWin = {
            matchId: next[Math.floor(i / 2)].id,
            slot: i % 2 === 0 ? 'a' : 'b',
          };
        }
      }
    }

    for (let i = 0; i < wbGrid[0].length; i++) {
      wbGrid[0][i].nextLose = {
        matchId: lbGrid[0][Math.floor(i / 2)].id,
        slot: i % 2 === 0 ? 'a' : 'b',
      };
    }

    for (let wbIdx = 1; wbIdx < k; wbIdx++) {
      const lbIdx = 2 * wbIdx - 1;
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
    wbGrid[0][0].nextLose = { matchId: gf1.id, slot: 'b' };
  }

  if (options.grandFinalsReset) {
    matches.push(
      makeMatch({
        id: 'gf_m2',
        bracket: 'gf',
        round: 2,
        index: 0,
        label: 'Grand Finals Reset',
      })
    );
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

  const rotating = list.slice(1);
  for (let r = 1; r <= rounds; r++) {
    const roundList = [list[0], ...rotating];
    for (let i = 0; i < matchesPerRound; i++) {
      matches.push(
        makeMatch({
          id: `rr_r${r}_m${i + 1}`,
          bracket: 'rr',
          round: r,
          index: i,
          label: `Round ${r}`,
          a: roundList[i],
          b: roundList[n - 1 - i],
        })
      );
    }
    rotating.unshift(rotating.pop());
  }

  return { matches, meta: { rounds } };
}

/* ==================== 4-PLAYER FREE-FOR-ALL BUILDERS ==================== */

function distributeIntoPodHeats(participants, numHeats) {
  const heats = Array.from({ length: numHeats }, () => []);
  participants.forEach((p, idx) => {
    heats[idx % numHeats].push(p);
  });
  for (const h of heats) {
    while (h.length < 4) h.push(createByeParticipant());
  }
  return heats;
}

function buildPodSingleElimination(participants) {
  const n = participants.length;
  const size = Math.max(4, nextPowerOfTwo(n));
  const rounds = Math.log2(size) - 1; // size=4 -> 1 round, size=8 -> 2 rounds, size=16 -> 3 rounds
  const r1HeatsCount = size / 4;
  const r1Slots = distributeIntoPodHeats(participants, r1HeatsCount);

  const matches = [];
  const grid = [];

  for (let r = 1; r <= rounds; r++) {
    const count = size / Math.pow(2, r + 1);
    const roundMatches = [];
    for (let i = 0; i < count; i++) {
      const isFinal = r === rounds;
      let label = `Round ${r} • Heat ${i + 1}`;
      if (isFinal) label = 'Finals';
      else if (r === rounds - 1 && rounds >= 2) label = `Semis • Heat ${i + 1}`;

      const m = makePodMatch({
        id: `wb_r${r}_m${i + 1}`,
        bracket: 'wb',
        round: r,
        index: i,
        label,
        slots: r === 1 ? r1Slots[i] : [null, null, null, null],
        isFinal,
      });
      roundMatches.push(m);
      matches.push(m);
    }
    grid.push(roundMatches);
  }

  for (let r = 0; r < rounds - 1; r++) {
    for (let i = 0; i < grid[r].length; i++) {
      const target = grid[r + 1][Math.floor(i / 2)];
      grid[r][i].nextWin = {
        matchId: target.id,
        slots: i % 2 === 0 ? [0, 1] : [2, 3],
      };
    }
  }

  return {
    matches,
    meta: { bracketSize: size, wbRounds: rounds, lbRounds: 0 },
  };
}

function buildPodDoubleElimination(participants) {
  const n = participants.length;
  if (n <= 4) {
    return buildPodSingleElimination(participants);
  }

  const size = nextPowerOfTwo(n); // >= 8
  const k = Math.log2(size) - 1; // >= 2
  const r1HeatsCount = size / 4;
  const r1Slots = distributeIntoPodHeats(participants, r1HeatsCount);

  const matches = [];
  const wbGrid = [];

  for (let r = 1; r <= k; r++) {
    const count = size / Math.pow(2, r + 1);
    const roundMatches = [];
    for (let i = 0; i < count; i++) {
      let label = `Winners R${r} • Heat ${i + 1}`;
      if (r === k) label = 'Winners Final';
      else if (r === k - 1 && k >= 2) label = `Winners Semis • Heat ${i + 1}`;

      const m = makePodMatch({
        id: `wb_r${r}_m${i + 1}`,
        bracket: 'wb',
        round: r,
        index: i,
        label,
        slots: r === 1 ? r1Slots[i] : [null, null, null, null],
      });
      roundMatches.push(m);
      matches.push(m);
    }
    wbGrid.push(roundMatches);
  }

  for (let r = 0; r < k - 1; r++) {
    for (let i = 0; i < wbGrid[r].length; i++) {
      const target = wbGrid[r + 1][Math.floor(i / 2)];
      wbGrid[r][i].nextWin = {
        matchId: target.id,
        slots: i % 2 === 0 ? [0, 1] : [2, 3],
      };
    }
  }

  const lbRoundsCount = 2 * (k - 1);
  const lbGrid = [];

  for (let lr = 1; lr <= lbRoundsCount; lr++) {
    const pairIndex = Math.floor((lr - 1) / 2);
    const count = size / Math.pow(2, pairIndex + 3);
    const roundMatches = [];
    for (let i = 0; i < count; i++) {
      let label = `Losers R${lr}${count > 1 ? ` • Heat ${i + 1}` : ''}`;
      if (lr === lbRoundsCount) label = 'Losers Final';
      const m = makePodMatch({
        id: `lb_r${lr}_m${i + 1}`,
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

  for (let lr = 0; lr < lbRoundsCount - 1; lr++) {
    const curr = lbGrid[lr];
    const next = lbGrid[lr + 1];
    if (curr.length === next.length) {
      for (let i = 0; i < curr.length; i++) {
        curr[i].nextWin = { matchId: next[i].id, slots: [0, 1] };
      }
    } else {
      for (let i = 0; i < curr.length; i++) {
        curr[i].nextWin = {
          matchId: next[Math.floor(i / 2)].id,
          slots: i % 2 === 0 ? [0, 1] : [2, 3],
        };
      }
    }
  }

  for (let i = 0; i < wbGrid[0].length; i++) {
    wbGrid[0][i].nextLose = {
      matchId: lbGrid[0][Math.floor(i / 2)].id,
      slots: i % 2 === 0 ? [0, 1] : [2, 3],
    };
  }

  for (let wbIdx = 1; wbIdx < k; wbIdx++) {
    const lbIdx = 2 * wbIdx - 1;
    const wbRound = wbGrid[wbIdx];
    const lbRound = lbGrid[lbIdx];
    const shouldReverse = wbIdx % 2 === 1;
    for (let i = 0; i < wbRound.length; i++) {
      const targetIdx = shouldReverse ? lbRound.length - 1 - i : i;
      wbRound[i].nextLose = {
        matchId: lbRound[targetIdx].id,
        slots: [2, 3],
      };
    }
  }

  const gf = makePodMatch({
    id: 'gf_m1',
    bracket: 'gf',
    round: 1,
    index: 0,
    label: 'Grand Finals',
    isFinal: true,
  });
  matches.push(gf);

  wbGrid[k - 1][0].nextWin = { matchId: gf.id, slots: [0, 1] };
  lbGrid[lbRoundsCount - 1][0].nextWin = { matchId: gf.id, slots: [2, 3] };

  return {
    matches,
    meta: { bracketSize: size, wbRounds: k, lbRounds: lbRoundsCount },
  };
}

/* ==================== GRAND PRIX (4-PLAYER POINTS + TOP 4 FINAL) ==================== */

const GP_POINTS = [4, 3, 2, 1];

function buildGrandPrix(participants, gpRounds = 2) {
  const n = participants.length;
  const heatsPerRound = Math.max(1, Math.floor(n / 4));
  const activePerRound = Math.min(n, heatsPerRound * 4);

  const playedCount = new Map(participants.map((p) => [p.id, 0]));
  const oppCount = new Map();
  const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

  const matches = [];
  const sitOutByRound = {};

  for (let r = 1; r <= gpRounds; r++) {
    // Pick players with fewest races played so far (rotating tie-break)
    const ordered = [...participants].sort((a, b) => {
      const diff = playedCount.get(a.id) - playedCount.get(b.id);
      if (diff !== 0) return diff;
      const aRot = (a.seed - 1 + (r - 1) * 3) % n;
      const bRot = (b.seed - 1 + (r - 1) * 3) % n;
      return aRot - bRot;
    });

    const active = ordered.slice(0, activePerRound);
    const sittingOut = ordered.slice(activePerRound);
    if (sittingOut.length > 0) {
      sitOutByRound[r] = sittingOut.map((p) => p.name);
    }

    // Partition active players into heats of 4 minimizing repeat opponents
    const pool = [...active];
    for (let h = 0; h < heatsPerRound; h++) {
      const heat = [pool.shift()];
      while (heat.length < 4 && pool.length > 0) {
        let bestIdx = 0;
        let bestScore = Infinity;
        for (let idx = 0; idx < pool.length; idx++) {
          const cand = pool[idx];
          let score = 0;
          for (const member of heat) {
            score += oppCount.get(pairKey(cand.id, member.id)) || 0;
          }
          if (score < bestScore) {
            bestScore = score;
            bestIdx = idx;
          }
        }
        heat.push(pool.splice(bestIdx, 1)[0]);
      }

      for (const p of heat) {
        playedCount.set(p.id, playedCount.get(p.id) + 1);
      }
      for (let i = 0; i < heat.length; i++) {
        for (let j = i + 1; j < heat.length; j++) {
          const k = pairKey(heat[i].id, heat[j].id);
          oppCount.set(k, (oppCount.get(k) || 0) + 1);
        }
      }

      while (heat.length < 4) heat.push(createByeParticipant());

      matches.push(
        makePodMatch({
          id: `gp_r${r}_m${h + 1}`,
          bracket: 'gp',
          round: r,
          index: h,
          label: `Round ${r} • Race ${h + 1}`,
          slots: heat,
          isFinal: false,
        })
      );
    }
  }

  matches.push(
    makePodMatch({
      id: 'gf_m1',
      bracket: 'gf',
      round: 1,
      index: 0,
      label: 'Grand Final (Top 4)',
      slots: [null, null, null, null],
      isFinal: true,
    })
  );

  return {
    matches,
    meta: {
      gpRounds,
      heatsPerRound,
      sitOutByRound,
    },
  };
}

export function getGrandPrixStandings(state) {
  const stats = new Map();
  for (const p of state.participants) {
    stats.set(p.id, {
      participant: p,
      points: 0,
      races: 0,
      wins: 0,
    });
  }

  for (const m of state.matches) {
    if (m.bracket !== 'gp') continue;
    const realIndices = [0, 1, 2, 3].filter((i) => m.slots[i] && !isBye(m.slots[i]));
    const needed = Math.min(3, realIndices.length);
    if (m.rankings.length < needed) continue;

    // Ranked players get points [4, 3, 2, 1]; remaining real player gets 4th place (1 pt)
    const finishOrder = [
      ...m.rankings,
      ...realIndices.filter((i) => !m.rankings.includes(i)),
    ];

    finishOrder.forEach((slotIdx, pos) => {
      const p = m.slots[slotIdx];
      if (!p || isBye(p) || !stats.has(p.id)) return;
      const row = stats.get(p.id);
      row.races++;
      row.points += GP_POINTS[pos] ?? 1;
      if (pos === 0) row.wins++;
    });
  }

  const rows = Array.from(stats.values());
  rows.sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    if (b.wins !== a.wins) return b.wins - a.wins;
    const aAvg = a.races > 0 ? a.points / a.races : 0;
    const bAvg = b.races > 0 ? b.points / b.races : 0;
    if (bAvg !== aAvg) return bAvg - aAvg;
    return a.participant.seed - b.participant.seed;
  });

  return rows.map((row, idx) => ({ ...row, rank: idx + 1 }));
}

function propagateGrandPrix(state) {
  const map = getMatchMap(state);
  const gf = map.get('gf_m1');
  if (!gf) return;

  const gpMatches = state.matches.filter((m) => m.bracket === 'gp');
  const allComplete =
    gpMatches.length > 0 &&
    gpMatches.every((m) => {
      const realCount = m.slots.filter((s) => s && !isBye(s)).length;
      return m.rankings.length >= Math.min(3, realCount);
    });

  if (!allComplete) {
    if (gf.slots.some((s) => s !== null) || gf.rankings.length > 0) {
      gf.slots = [null, null, null, null];
      gf.rankings = [];
    }
    return;
  }

  const standings = getGrandPrixStandings(state);
  const nextSlots = [0, 1, 2, 3].map((i) => standings[i]?.participant || createByeParticipant());
  const changed = nextSlots.some((s, i) => gf.slots[i]?.id !== s?.id);
  if (changed) {
    gf.slots = nextSlots;
    gf.rankings = [];
  }
}

/* ==================== PROPAGATION & MUTATIONS ==================== */

export function getMatchMap(state) {
  const map = new Map();
  for (const m of state.matches) {
    map.set(m.id, m);
  }
  return map;
}

export function propagateAll(state) {
  if (state.type === 'grand_prix') {
    propagateGrandPrix(state);
    return;
  }
  if (state.matchSize === 4) {
    propagatePodAll(state);
    return;
  }

  const map = getMatchMap(state);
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

  let changed = true;
  let guard = 0;
  while (changed && guard < 100) {
    changed = false;
    guard++;

    for (const m of state.matches) {
      if (m.winner && !m.autoBye) {
        if (!m.a || !m.b || isBye(m.a) || isBye(m.b)) {
          m.winner = null;
          changed = true;
        }
      }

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

    const gf1 = map.get('gf_m1');
    const gf2 = map.get('gf_m2');
    if (gf1 && gf2) {
      if (gf1.winner === 'b' && gf1.a && gf1.b) {
        if (gf2.a?.id !== gf1.a.id || gf2.b?.id !== gf1.b.id) {
          gf2.a = gf1.a;
          gf2.b = gf1.b;
          changed = true;
        }
      } else if (gf2.a !== null || gf2.b !== null || gf2.winner !== null) {
        gf2.a = null;
        gf2.b = null;
        gf2.winner = null;
        changed = true;
      }
    }
  }
}

function propagatePodAll(state) {
  const map = getMatchMap(state);
  const fedTargets = new Set();

  for (const m of state.matches) {
    if (m.nextWin) {
      m.nextWin.slots.forEach((s) => fedTargets.add(`${m.nextWin.matchId}:${s}`));
    }
    if (m.nextLose) {
      m.nextLose.slots.forEach((s) => fedTargets.add(`${m.nextLose.matchId}:${s}`));
    }
  }

  for (const m of state.matches) {
    for (let i = 0; i < 4; i++) {
      if (fedTargets.has(`${m.id}:${i}`)) m.slots[i] = null;
    }
    m.autoBye = false;
  }

  let changed = true;
  let guard = 0;
  while (changed && guard < 100) {
    changed = false;
    guard++;

    for (const m of state.matches) {
      const cleaned = m.rankings.filter((idx) => m.slots[idx] && !isBye(m.slots[idx]));
      if (cleaned.length !== m.rankings.length) {
        m.rankings = cleaned;
        changed = true;
      }

      const allPopulated = m.slots.every((s) => s !== null);
      if (!allPopulated) continue;

      const realIndices = [0, 1, 2, 3].filter((i) => !isBye(m.slots[i]));

      if (!m.isFinal && realIndices.length <= 2) {
        if (
          !m.autoBye ||
          m.rankings.length !== realIndices.length ||
          m.rankings.some((v, idx) => v !== realIndices[idx])
        ) {
          m.rankings = [...realIndices];
          m.autoBye = true;
          changed = true;
        }
      }

      const requiredToAdvance = m.isFinal
        ? Math.min(3, realIndices.length)
        : Math.min(2, realIndices.length);

      if (m.rankings.length >= requiredToAdvance) {
        const advIndices = m.rankings.slice(0, 2);
        const dropIndices = [0, 1, 2, 3]
          .filter((i) => !advIndices.includes(i))
          .sort((a, b) => (isBye(m.slots[a]) ? 1 : 0) - (isBye(m.slots[b]) ? 1 : 0));

        if (m.nextWin) {
          const target = map.get(m.nextWin.matchId);
          if (target) {
            const w0 = advIndices[0] !== undefined ? m.slots[advIndices[0]] : createByeParticipant();
            const w1 = advIndices[1] !== undefined ? m.slots[advIndices[1]] : createByeParticipant();
            if (target.slots[m.nextWin.slots[0]]?.id !== w0?.id) {
              target.slots[m.nextWin.slots[0]] = w0;
              changed = true;
            }
            if (target.slots[m.nextWin.slots[1]]?.id !== w1?.id) {
              target.slots[m.nextWin.slots[1]] = w1;
              changed = true;
            }
          }
        }

        if (m.nextLose) {
          const target = map.get(m.nextLose.matchId);
          if (target) {
            const l0 = dropIndices[0] !== undefined ? m.slots[dropIndices[0]] : createByeParticipant();
            const l1 = dropIndices[1] !== undefined ? m.slots[dropIndices[1]] : createByeParticipant();
            if (target.slots[m.nextLose.slots[0]]?.id !== l0?.id) {
              target.slots[m.nextLose.slots[0]] = l0;
              changed = true;
            }
            if (target.slots[m.nextLose.slots[1]]?.id !== l1?.id) {
              target.slots[m.nextLose.slots[1]] = l1;
              changed = true;
            }
          }
        }
      }
    }
  }
}

export function setMatchWinner(state, matchId, winnerSlot) {
  if (state.matchSize === 4) {
    return togglePodSlotRank(state, matchId, Number(winnerSlot));
  }

  const map = getMatchMap(state);
  const match = map.get(matchId);
  if (!match) return false;
  if (match.autoBye) return false;
  if (!match.a || !match.b || isBye(match.a) || isBye(match.b)) return false;

  const nextWinner = match.winner === winnerSlot ? null : winnerSlot;

  if (match.winner && match.winner !== nextWinner) {
    clearDownstreamManualWinners(state, match);
  }

  match.winner = nextWinner;
  propagateAll(state);
  return true;
}

export function togglePodSlotRank(state, matchId, slotIndex) {
  const map = getMatchMap(state);
  const match = map.get(matchId);
  if (!match || match.autoBye) return false;
  if (!match.slots.every((s) => s !== null)) return false;
  const p = match.slots[slotIndex];
  if (!p || isBye(p)) return false;

  const realCount = match.slots.filter((s) => !isBye(s)).length;
  const maxRanks =
    match.isFinal || match.bracket === 'gp' ? Math.min(3, realCount) : Math.min(2, realCount);

  const existingPos = match.rankings.indexOf(slotIndex);
  if (existingPos !== -1) {
    // Clicking an already-ranked player removes them and any lower ranks
    match.rankings = match.rankings.slice(0, existingPos);
    clearDownstreamManualWinners(state, match);
    propagateAll(state);
    return true;
  }

  if (match.rankings.length >= maxRanks) {
    return false;
  }

  match.rankings.push(slotIndex);
  if (match.rankings.length === maxRanks) {
    clearDownstreamManualWinners(state, match);
  }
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
      if (state.matchSize === 4) {
        m.rankings = [];
      } else {
        m.winner = null;
      }
    }
    if (m.nextWin) queue.push(m.nextWin.matchId);
    if (m.nextLose) queue.push(m.nextLose.matchId);
    if (m.id === 'gf_m1' && map.has('gf_m2')) queue.push('gf_m2');
  }
}

export function canSwapSlot(state, matchId) {
  const map = getMatchMap(state);
  const m = map.get(matchId);
  if (!m) return false;
  if (state.type === 'grand_prix') {
    return m.bracket === 'gp' && m.rankings.length === 0;
  }
  if (state.matchSize === 4) {
    return m.bracket === 'wb' && m.round === 1 && (m.rankings.length === 0 || m.autoBye);
  }
  if (state.type === 'round_robin') {
    return !m.winner || m.autoBye;
  }
  return m.bracket === 'wb' && m.round === 1 && (!m.winner || m.autoBye);
}

export function swapSlots(state, matchId1, slot1, matchId2, slot2) {
  if (matchId1 === matchId2 && String(slot1) === String(slot2)) return false;
  if (!canSwapSlot(state, matchId1) || !canSwapSlot(state, matchId2)) return false;

  const map = getMatchMap(state);
  const m1 = map.get(matchId1);
  const m2 = map.get(matchId2);

  if (state.matchSize === 4) {
    const i1 = Number(slot1);
    const i2 = Number(slot2);
    const p1 = m1.slots[i1];
    const p2 = m2.slots[i2];
    if (m1.id !== m2.id) {
      if (!isBye(p2) && m1.slots.some((s, idx) => idx !== i1 && s?.id === p2?.id)) return false;
      if (!isBye(p1) && m2.slots.some((s, idx) => idx !== i2 && s?.id === p1?.id)) return false;
    }
    m1.slots[i1] = p2;
    m2.slots[i2] = p1;
    if (m1.autoBye) {
      m1.rankings = [];
      m1.autoBye = false;
    }
    if (m2.autoBye) {
      m2.rankings = [];
      m2.autoBye = false;
    }
  } else {
    const p1 = m1[slot1];
    const p2 = m2[slot2];
    if (state.type === 'round_robin' && m1.id !== m2.id) {
      const other1 = slot1 === 'a' ? m1.b : m1.a;
      const other2 = slot2 === 'a' ? m2.b : m2.a;
      if (!isBye(p2) && other1?.id === p2?.id) return false;
      if (!isBye(p1) && other2?.id === p1?.id) return false;
    }
    m1[slot1] = p2;
    m2[slot2] = p1;
    if (m1.autoBye) {
      m1.winner = null;
      m1.autoBye = false;
    }
    if (m2.autoBye) {
      m2.winner = null;
      m2.autoBye = false;
    }
  }

  clearDownstreamManualWinners(state, m1);
  clearDownstreamManualWinners(state, m2);

  propagateAll(state);
  return true;
}

export function getRoundRobinStandings(state) {
  const stats = new Map();
  for (const p of state.participants) {
    stats.set(p.id, { participant: p, played: 0, wins: 0, losses: 0 });
  }

  for (const m of state.matches) {
    if (!m.a || !m.b || isBye(m.a) || isBye(m.b) || !m.winner) continue;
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

export function getPodium(state) {
  const map = getMatchMap(state);

  if (state.matchSize === 4) {
    const finalMatch =
      state.type === 'grand_prix' || (state.type === 'double' && state.participants.length > 4)
        ? map.get('gf_m1')
        : map.get(`wb_r${state.meta.wbRounds}_m1`);

    if (!finalMatch) return { first: null, second: null, third: null, isComplete: false };

    const r = finalMatch.rankings;
    const first = r[0] !== undefined ? finalMatch.slots[r[0]] : null;
    const second = r[1] !== undefined ? finalMatch.slots[r[1]] : null;
    const third = r[2] !== undefined ? finalMatch.slots[r[2]] : null;

    const realCount = finalMatch.slots.filter((s) => s && !isBye(s)).length;
    const needed = Math.min(3, realCount);
    const isComplete = Boolean(first && second && (needed < 3 || third));

    return { first, second, third, isComplete };
  }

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

    return { first, second, third, isComplete: Boolean(first && second) };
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

export function isMatchPlayable(state, match) {
  if (!match || match.autoBye) return false;
  if (state.matchSize === 4) {
    return (
      match.slots.every((s) => s !== null) &&
      match.slots.filter((s) => !isBye(s)).length >= 2
    );
  }
  return Boolean(match.a && match.b && !isBye(match.a) && !isBye(match.b));
}

export function isMatchComplete(state, match) {
  if (!match) return false;
  if (match.autoBye) return true;
  if (state.matchSize === 4) {
    if (!match.slots.every((s) => s !== null)) return false;
    const realCount = match.slots.filter((s) => !isBye(s)).length;
    const needed =
      match.isFinal || match.bracket === 'gp'
        ? Math.min(3, realCount)
        : Math.min(2, realCount);
    return match.rankings.length >= needed;
  }
  return Boolean(match.winner);
}

export function getOrderedPlayableMatches(state) {
  const byRoundIndex = (a, b) => a.round - b.round || a.index - b.index;

  if (state.type === 'grand_prix') {
    const gp = state.matches.filter((m) => m.bracket === 'gp').sort(byRoundIndex);
    const gf = state.matches.find((m) => m.id === 'gf_m1');
    return gf ? [...gp, gf] : gp;
  }

  if (state.type === 'round_robin') {
    return state.matches
      .filter((m) => m.bracket === 'rr' && !m.autoBye && !isBye(m.a) && !isBye(m.b))
      .sort(byRoundIndex);
  }

  if (
    state.type === 'single' ||
    (state.type === 'double' && state.matchSize === 4 && state.participants.length <= 4)
  ) {
    const wb = state.matches.filter((m) => m.bracket === 'wb').sort(byRoundIndex);
    const third = state.matches.find((m) => m.id === 'third_m1');
    const result = [];
    for (const m of wb) {
      if (m.round === state.meta.wbRounds && third && !third.autoBye && !isThirdMatchBye(third)) {
        result.push(third);
      }
      if (!m.autoBye) result.push(m);
    }
    return result;
  }

  if (state.type === 'double') {
    const map = getMatchMap(state);
    const wbByRound = new Map();
    const lbByRound = new Map();
    for (const m of state.matches) {
      if (m.bracket === 'wb') {
        if (!wbByRound.has(m.round)) wbByRound.set(m.round, []);
        wbByRound.get(m.round).push(m);
      } else if (m.bracket === 'lb') {
        if (!lbByRound.has(m.round)) lbByRound.set(m.round, []);
        lbByRound.get(m.round).push(m);
      }
    }

    const ordered = [];
    const r1 = (wbByRound.get(1) || []).sort(byRoundIndex);
    ordered.push(...r1);

    for (let r = 2; r <= state.meta.wbRounds; r++) {
      const lbMinor = lbByRound.get(2 * (r - 1) - 1);
      if (lbMinor) ordered.push(...lbMinor.sort(byRoundIndex));
      const wbR = wbByRound.get(r);
      if (wbR) ordered.push(...wbR.sort(byRoundIndex));
      const lbMajor = lbByRound.get(2 * (r - 1));
      if (lbMajor) ordered.push(...lbMajor.sort(byRoundIndex));
    }

    const gf1 = map.get('gf_m1');
    if (gf1) ordered.push(gf1);
    const gf2 = map.get('gf_m2');
    if (gf2 && gf2.a && gf2.b) ordered.push(gf2);

    return ordered.filter((m) => !m.autoBye);
  }

  return state.matches.filter((m) => !m.autoBye);
}

export function getGrandPrixRoundSitOuts(state, roundNumber) {
  if (state.type !== 'grand_prix') return [];
  const activeIds = new Set();
  for (const m of state.matches) {
    if (m.bracket === 'gp' && m.round === roundNumber) {
      for (const s of m.slots) {
        if (s && !isBye(s)) activeIds.add(s.id);
      }
    }
  }
  return state.participants
    .filter((p) => !activeIds.has(p.id))
    .map((p) => p.name);
}
