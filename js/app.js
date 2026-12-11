import {
  createTournament,
  setMatchWinner,
  swapSlots,
  canSwapSlot,
  propagateAll,
  getPodium,
  getRoundRobinStandings,
  getGrandPrixStandings,
  isBye,
  isMatchPlayable,
  isMatchComplete,
  getOrderedPlayableMatches,
  getGrandPrixRoundSitOuts,
} from './bracket-engine.js';

const STORAGE_KEY = 'party_bracket_state_v3';
const PREV_STORAGE_KEY = 'party_bracket_state_v2';
const mobileTreeQuery = window.matchMedia('(max-width: 767px)');

const appState = loadState();

function defaultState() {
  return {
    view: 'setup', // 'setup' | 'tournament'
    tab: 'tree', // 'tree' | 'play' | 'lineup' | 'standings'
    setup: {
      name: 'Mario Kart Cup',
      type: 'grand_prix', // 'grand_prix' | 'single' | 'double' | 'round_robin'
      rawNames: '',
      participants: [],
      options: {
        matchSize: 2, // 2 (1v1 Head-to-Head) | 4 (4-Player Free-for-All)
        thirdPlaceMatch: true,
        grandFinalsReset: true,
        gpRounds: 2,
      },
    },
    tournament: null,
    ui: {
      theme: 'dark', // 'dark' | 'light'
      activeMatchId: null,
      showPodium: false,
      swapSelected: null, // { matchId, slot }
      bracketFilter: 'all', // 'all' | 'wb' | 'lb' | 'gf'
      treeOrientationOverride: null, // null (responsive auto) | 'vertical' | 'horizontal'
      lastResetSnapshot: null, // { view, tab, setup, tournament, activeMatchId, showPodium, bracketFilter }
    },
  };
}

function parseNames(raw) {
  return String(raw || '')
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((name, idx) => ({
      id: `p_${idx + 1}_${name.toLowerCase().replace(/[^a-z0-9]/g, '') || 'r'}`,
      name,
    }));
}

function getDuplicateNames(participants) {
  const firstSeen = new Map();
  const dupKeys = new Set();
  const dups = [];
  for (const p of participants) {
    const key = p.name.trim().toLowerCase();
    if (!key) continue;
    if (!firstSeen.has(key)) {
      firstSeen.set(key, p.name.trim());
    } else if (!dupKeys.has(key)) {
      dupKeys.add(key);
      dups.push(firstSeen.get(key));
    }
  }
  return dups;
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const base = defaultState();
      const rawNames =
        typeof parsed.setup?.rawNames === 'string'
          ? parsed.setup.rawNames
          : (parsed.setup?.participants || []).map((p) => p.name).join('\n');
      return {
        ...base,
        ...parsed,
        setup: {
          ...base.setup,
          ...(parsed.setup || {}),
          rawNames,
          participants: parseNames(rawNames),
          options: {
            ...base.setup.options,
            ...(parsed.setup?.options || {}),
          },
        },
        ui: {
          ...base.ui,
          ...(parsed.ui || {}),
          swapSelected: null,
        },
      };
    }

    // Migrate saved players/theme from v2 if present
    const prevRaw = localStorage.getItem(PREV_STORAGE_KEY);
    if (prevRaw) {
      const prev = JSON.parse(prevRaw);
      const base = defaultState();
      const rawNames = (prev.setup?.participants || []).map((p) => p.name).join('\n');
      return {
        ...base,
        setup: {
          ...base.setup,
          name: prev.setup?.name || base.setup.name,
          rawNames,
          participants: parseNames(rawNames),
        },
        ui: {
          ...base.ui,
          theme: prev.ui?.theme === 'light' ? 'light' : 'dark',
        },
      };
    }
    return defaultState();
  } catch {
    return defaultState();
  }
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(appState));
  } catch {
    // Ignore storage quota errors
  }
}

let toastTimer = null;
function showToast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function applyTheme() {
  const theme = appState.ui.theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', theme);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', theme === 'light' ? '#f5f5f3' : '#0c0d12');
  }
}

function isVerticalTree() {
  if (appState.ui.treeOrientationOverride === 'vertical') return true;
  if (appState.ui.treeOrientationOverride === 'horizontal') return false;
  return mobileTreeQuery.matches;
}

mobileTreeQuery.addEventListener('change', () => {
  if (
    appState.view === 'tournament' &&
    appState.tab === 'tree' &&
    !appState.ui.treeOrientationOverride
  ) {
    render();
  }
});

function render() {
  applyTheme();
  const appEl = document.getElementById('app');
  const inTournament = appState.view === 'tournament' && Boolean(appState.tournament);
  const isWideBracket = inTournament && appState.tab === 'tree' && !isVerticalTree();

  appEl.classList.toggle('has-bottom-nav', inTournament);
  appEl.classList.toggle('bracket-wide', isWideBracket);

  renderHeader(inTournament);
  renderBottomNav(inTournament);

  const main = document.getElementById('main-content');
  if (!inTournament) {
    renderSetupView(main);
  } else if (appState.tab === 'play') {
    renderPlayTab(main);
  } else if (appState.tab === 'lineup') {
    renderLineupTab(main);
  } else if (appState.tab === 'standings') {
    renderStandingsTab(main);
  } else {
    renderTreeTab(main);
  }
}

function renderHeader(inTournament) {
  const actions = document.getElementById('header-actions');
  const isLight = appState.ui.theme === 'light';
  const themeBtnHtml = `
    <button
      type="button"
      class="btn btn-secondary btn-sm"
      id="btn-theme-toggle"
      title="Switch to ${isLight ? 'dark' : 'light'} theme"
      aria-label="Switch to ${isLight ? 'dark' : 'light'} theme"
    >
      ${isLight ? '🌙' : '☀️'}
    </button>
  `;

  const hasUndo = Boolean(appState.ui.lastResetSnapshot);
  const canReset =
    inTournament ||
    appState.setup.rawNames.trim().length > 0 ||
    Boolean(appState.tournament);
  const resetOrUndoBtnHtml = hasUndo
    ? `<button type="button" class="btn btn-cyan btn-sm btn-undo" id="btn-header-undo">↩ Undo</button>`
    : canReset
    ? `<button type="button" class="btn btn-secondary btn-sm" id="btn-header-reset">↺ Reset</button>`
    : '';

  if (inTournament) {
    actions.innerHTML = `
      ${themeBtnHtml}
      ${resetOrUndoBtnHtml}
      <button type="button" class="btn btn-secondary btn-sm" id="btn-back-setup">⚙️ Setup</button>
    `;

    document.getElementById('btn-back-setup').addEventListener('click', () => {
      appState.view = 'setup';
      appState.ui.swapSelected = null;
      saveState();
      render();
    });
  } else if (appState.tournament) {
    actions.innerHTML = `
      ${themeBtnHtml}
      ${resetOrUndoBtnHtml}
      <button type="button" class="btn btn-cyan btn-sm" id="btn-resume-tournament">Resume →</button>
    `;
    document.getElementById('btn-resume-tournament').addEventListener('click', () => {
      appState.view = 'tournament';
      saveState();
      render();
    });
  } else {
    actions.innerHTML = `
      ${themeBtnHtml}
      ${resetOrUndoBtnHtml}
    `;
  }

  document.getElementById('btn-header-reset')?.addEventListener('click', resetCurrentGame);
  document.getElementById('btn-header-undo')?.addEventListener('click', undoLastReset);

  document.getElementById('btn-theme-toggle')?.addEventListener('click', () => {
    appState.ui.theme = appState.ui.theme === 'light' ? 'dark' : 'light';
    saveState();
    applyTheme();
    renderHeader(inTournament);
  });
}

function resetCurrentGame() {
  const base = defaultState();
  appState.ui.lastResetSnapshot = {
    view: appState.view,
    tab: appState.tab,
    setup: JSON.parse(JSON.stringify(appState.setup)),
    tournament: appState.tournament ? JSON.parse(JSON.stringify(appState.tournament)) : null,
    activeMatchId: appState.ui.activeMatchId,
    showPodium: appState.ui.showPodium,
    bracketFilter: appState.ui.bracketFilter,
    treeOrientationOverride: appState.ui.treeOrientationOverride,
  };

  appState.tournament = null;
  appState.view = 'setup';
  appState.tab = 'tree';
  appState.setup = base.setup;
  appState.ui.activeMatchId = null;
  appState.ui.showPodium = false;
  appState.ui.swapSelected = null;
  appState.ui.bracketFilter = 'all';
  appState.ui.treeOrientationOverride = null;

  saveState();
  showToast('Everything reset — tap ↩ Undo to restore');
  render();
}

function undoLastReset() {
  const snap = appState.ui.lastResetSnapshot;
  if (!snap) return;

  const base = defaultState();
  const rawNames = typeof snap.setup?.rawNames === 'string' ? snap.setup.rawNames : '';
  appState.view = snap.view || 'setup';
  appState.tab = snap.tab || 'tree';
  appState.setup = {
    ...base.setup,
    ...(snap.setup || {}),
    rawNames,
    participants: parseNames(rawNames),
    options: {
      ...base.setup.options,
      ...(snap.setup?.options || {}),
    },
  };
  appState.tournament = snap.tournament || null;
  appState.ui.activeMatchId = snap.activeMatchId || null;
  appState.ui.showPodium = Boolean(snap.showPodium);
  appState.ui.bracketFilter = snap.bracketFilter || 'all';
  appState.ui.treeOrientationOverride = snap.treeOrientationOverride || null;
  appState.ui.lastResetSnapshot = null;
  appState.ui.swapSelected = null;
  saveState();
  showToast('Reset undone!');
  render();
}

function renderBottomNav(inTournament) {
  const nav = document.getElementById('bottom-nav');
  if (!inTournament) {
    nav.innerHTML = '';
    return;
  }
  const tabs = [
    { id: 'tree', icon: '🌿', label: 'Tree' },
    { id: 'play', icon: '🎮', label: 'Play' },
    { id: 'lineup', icon: '📋', label: 'Lineup' },
    { id: 'standings', icon: '🏆', label: 'Standings' },
  ];

  nav.innerHTML = tabs
    .map(
      (item) => `
    <button
      type="button"
      class="nav-tab ${appState.tab === item.id ? 'active' : ''}"
      data-nav-tab="${item.id}"
    >
      <span class="nav-tab-icon">${item.icon}</span>
      <span>${item.label}</span>
    </button>
  `
    )
    .join('');

  nav.querySelectorAll('[data-nav-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextTab = btn.dataset.navTab;
      appState.tab = nextTab;
      appState.ui.swapSelected = null;
      if (nextTab === 'play') {
        appState.ui.showPodium = false;
      }
      saveState();
      render();
    });
  });
}

/* ==================== SETUP VIEW ==================== */

function renderSetupView(container) {
  const { name, type, rawNames, participants, options } = appState.setup;

  const formatOptions = [
    { id: 'grand_prix', emoji: '🏎️', title: 'Grand Prix', sub: '4P points + Final' },
    { id: 'single', emoji: '⚡', title: 'Single Elim', sub: 'Win or out' },
    { id: 'double', emoji: '🔁', title: 'Double Elim', sub: '2-loss bracket' },
    { id: 'round_robin', emoji: '🏁', title: 'Round Robin', sub: 'Everyone plays' },
  ];

  let optionStripHtml = '';
  if (type === 'grand_prix') {
    optionStripHtml = `
      <div>
        <div class="section-bar">
          <span class="label-row">Qualifying Rounds</span>
        </div>
        <div class="segmented-pills" style="grid-template-columns: repeat(4, 1fr);">
          ${[2, 3, 4, 5]
            .map(
              (r) => `
            <button
              type="button"
              class="seg-pill ${(options.gpRounds || 2) === r ? 'selected' : ''}"
              data-gp-rounds="${r}"
            >
              ${r} Rounds
            </button>
          `
            )
            .join('')}
        </div>
      </div>
    `;
  } else if (type !== 'round_robin') {
    const matchSize = options.matchSize === 4 ? 4 : 2;
    optionStripHtml = `
      <div class="option-strip">
        <div class="segmented-pills" style="grid-template-columns: 1fr 1fr;">
          <button
            type="button"
            class="seg-pill ${matchSize === 2 ? 'selected' : ''}"
            data-match-size="2"
          >
            ⚔️ 1v1 Head-to-Head
          </button>
          <button
            type="button"
            class="seg-pill ${matchSize === 4 ? 'selected' : ''}"
            data-match-size="4"
          >
            🏎️ 4-Player Free-for-All
          </button>
        </div>
        ${
          type === 'single' && matchSize === 2
            ? `
          <label class="inline-toggle">
            <span>3rd Place Match (4+ players)</span>
            <input type="checkbox" id="opt-third-place" ${options.thirdPlaceMatch ? 'checked' : ''} />
          </label>
        `
            : type === 'double' && matchSize === 2
            ? `
          <label class="inline-toggle">
            <span>Grand Finals Reset</span>
            <input type="checkbox" id="opt-gf-reset" ${options.grandFinalsReset ? 'checked' : ''} />
          </label>
        `
            : ''
        }
      </div>
    `;
  }

  const dups = getDuplicateNames(participants);

  container.innerHTML = `
    <div class="setup-stack">
      <section class="panel">
        <div class="section-bar">
          <span class="label-row">
            <span>Players</span>
            <span id="player-count-pill" class="count-pill">${participants.length}</span>
          </span>
          <div style="display:flex; gap:4px;">
            <button type="button" class="btn btn-ghost btn-sm" id="btn-shuffle-names">🔀 Shuffle</button>
            <button type="button" class="btn btn-ghost btn-sm" id="btn-clear-names">Clear</button>
          </div>
        </div>
        <textarea
          id="roster-textarea"
          class="input roster-input"
          placeholder="Enter names (one per line or comma-separated)&#10;Alex, Jordan, Sam, Taylor..."
        >${escapeHtml(rawNames)}</textarea>
        <div id="dup-warning" class="dup-warning ${dups.length ? '' : 'hidden'}" role="alert">
          <span id="dup-warning-text">⚠️ Duplicate name${dups.length > 1 ? 's' : ''}: ${escapeHtml(
            dups.join(', ')
          )}</span>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-dedupe-names">Remove dupes</button>
        </div>
      </section>

      <section class="panel" style="display:flex; flex-direction:column; gap:10px;">
        <div class="format-grid">
          ${formatOptions
            .map(
              (f) => `
            <button
              type="button"
              class="format-tile ${type === f.id ? 'selected' : ''}"
              data-format="${f.id}"
            >
              <span class="format-emoji">${f.emoji}</span>
              <div>
                <div class="format-name">${f.title}</div>
                <div class="format-sub">${f.sub}</div>
              </div>
            </button>
          `
            )
            .join('')}
        </div>

        ${optionStripHtml}

        <input
          id="tournament-name"
          class="input"
          type="text"
          maxlength="60"
          placeholder="Cup Name (e.g. Mario Kart Cup)"
          value="${escapeHtml(name)}"
        />
      </section>

      <button
        type="button"
        id="btn-generate"
        class="btn btn-primary btn-lg"
        ${participants.length < 2 ? 'disabled' : ''}
      >
        Build Lineup (${participants.length} Players) →
      </button>
    </div>
  `;

  const textarea = document.getElementById('roster-textarea');
  const countPill = document.getElementById('player-count-pill');
  const genBtn = document.getElementById('btn-generate');
  const dupWarning = document.getElementById('dup-warning');
  const dupWarningText = document.getElementById('dup-warning-text');

  function updateDuplicateWarning() {
    const currentDups = getDuplicateNames(appState.setup.participants);
    if (currentDups.length > 0) {
      dupWarningText.textContent = `⚠️ Duplicate name${
        currentDups.length > 1 ? 's' : ''
      }: ${currentDups.join(', ')}`;
      dupWarning.classList.remove('hidden');
    } else {
      dupWarning.classList.add('hidden');
    }
  }

  textarea.addEventListener('input', (e) => {
    const prevHasNames = appState.setup.rawNames.trim().length > 0;
    const hadUndo = Boolean(appState.ui.lastResetSnapshot);
    appState.setup.rawNames = e.target.value;
    appState.setup.participants = parseNames(e.target.value);
    if (hadUndo) appState.ui.lastResetSnapshot = null;
    const n = appState.setup.participants.length;
    countPill.textContent = String(n);
    genBtn.textContent = `Build Lineup (${n} Players) →`;
    genBtn.disabled = n < 2;
    updateDuplicateWarning();
    saveState();
    const nowHasNames = e.target.value.trim().length > 0;
    if (hadUndo || prevHasNames !== nowHasNames) {
      renderHeader(false);
    }
  });

  document.getElementById('btn-dedupe-names').addEventListener('click', () => {
    const seen = new Set();
    const deduped = [];
    for (const p of appState.setup.participants) {
      const key = p.name.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      deduped.push(p.name.trim());
    }
    const nextRaw = deduped.join('\n');
    appState.setup.rawNames = nextRaw;
    appState.setup.participants = parseNames(nextRaw);
    appState.ui.lastResetSnapshot = null;
    textarea.value = nextRaw;
    const n = appState.setup.participants.length;
    countPill.textContent = String(n);
    genBtn.textContent = `Build Lineup (${n} Players) →`;
    genBtn.disabled = n < 2;
    updateDuplicateWarning();
    saveState();
    renderHeader(false);
    showToast('Removed duplicates');
  });

  document.getElementById('btn-shuffle-names').addEventListener('click', () => {
    const list = parseNames(appState.setup.rawNames).map((p) => p.name);
    if (list.length < 2) return;
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    const nextRaw = list.join('\n');
    appState.setup.rawNames = nextRaw;
    appState.setup.participants = parseNames(nextRaw);
    appState.ui.lastResetSnapshot = null;
    textarea.value = nextRaw;
    updateDuplicateWarning();
    saveState();
    renderHeader(false);
    showToast('Shuffled player order');
  });

  document.getElementById('btn-clear-names').addEventListener('click', () => {
    appState.setup.rawNames = '';
    appState.setup.participants = [];
    appState.ui.lastResetSnapshot = null;
    textarea.value = '';
    countPill.textContent = '0';
    genBtn.textContent = 'Build Lineup (0 Players) →';
    genBtn.disabled = true;
    updateDuplicateWarning();
    saveState();
    renderHeader(false);
    textarea.focus();
  });

  document.getElementById('tournament-name').addEventListener('input', (e) => {
    appState.setup.name = e.target.value;
    saveState();
  });

  container.querySelectorAll('[data-format]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.setup.type = btn.dataset.format;
      saveState();
      render();
    });
  });

  container.querySelectorAll('[data-gp-rounds]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.setup.options.gpRounds = Number(btn.dataset.gpRounds);
      saveState();
      render();
    });
  });

  container.querySelectorAll('[data-match-size]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.setup.options.matchSize = Number(btn.dataset.matchSize);
      saveState();
      render();
    });
  });

  document.getElementById('opt-third-place')?.addEventListener('change', (e) => {
    appState.setup.options.thirdPlaceMatch = e.target.checked;
    saveState();
  });

  document.getElementById('opt-gf-reset')?.addEventListener('change', (e) => {
    appState.setup.options.grandFinalsReset = e.target.checked;
    saveState();
  });

  genBtn.addEventListener('click', () => {
    startTournamentWithParticipants(appState.setup.participants);
  });
}

function startTournamentWithParticipants(participants) {
  if (!participants || participants.length < 2) return;
  const t = createTournament({
    name: appState.setup.name || 'Mario Kart Cup',
    type: appState.setup.type,
    participants,
    options: appState.setup.options,
  });
  const ordered = getOrderedPlayableMatches(t);
  const firstReady = ordered.find((m) => isMatchPlayable(t, m) && !isMatchComplete(t, m)) || ordered[0];

  appState.tournament = t;
  appState.view = 'tournament';
  appState.tab = 'tree';
  appState.ui.activeMatchId = firstReady?.id || null;
  appState.ui.showPodium = false;
  appState.ui.swapSelected = null;
  appState.ui.bracketFilter = 'all';
  appState.ui.lastResetSnapshot = null;
  saveState();
  render();
}

/* ==================== LINEUP TAB ==================== */

function renderLineupTab(container) {
  const t = appState.tournament;
  const ordered = getOrderedPlayableMatches(t);
  const anyComplete = ordered.some((m) => isMatchComplete(t, m));
  const nextReady = ordered.find((m) => isMatchPlayable(t, m) && !isMatchComplete(t, m)) || ordered[0];
  const sel = appState.ui.swapSelected;

  let selectedName = '';
  if (sel) {
    const selMatch = t.matches.find((m) => m.id === sel.matchId);
    const selPlayer = selMatch
      ? t.matchSize === 4
        ? selMatch.slots[Number(sel.slot)]
        : selMatch[sel.slot]
      : null;
    selectedName = selPlayer ? (isBye(selPlayer) ? 'BYE' : selPlayer.name) : '';
  }

  const swapTipHtml = `
    <div class="swap-tip ${sel ? 'active' : ''}">
      <span>
        ${
          sel
            ? `Tap another player to swap with <strong>${escapeHtml(selectedName)}</strong>`
            : 'Tap any two players in unplayed matches to swap spots.'
        }
      </span>
      ${
        sel
          ? `<button type="button" class="btn btn-secondary btn-sm" id="btn-cancel-swap">Cancel</button>`
          : ''
      }
    </div>
  `;

  const startBtnHtml = `
    <button type="button" class="btn btn-primary btn-lg" id="btn-start-racing">
      ${anyComplete ? 'Continue Playing →' : 'Start Racing →'}
    </button>
  `;

  let groupsHtml = '';
  if (t.type === 'grand_prix') {
    const gpMatches = t.matches.filter((m) => m.bracket === 'gp');
    const byRound = groupMatchesByRound(gpMatches);
    groupsHtml = Array.from(byRound.keys())
      .sort((a, b) => a - b)
      .map((r) => {
        const sitOuts = getGrandPrixRoundSitOuts(t, r);
        return `
          <div class="round-group">
            <div class="round-title-bar">
              <span>Round ${r}</span>
              ${
                sitOuts.length > 0
                  ? `<span class="sitout-tag">Sitting out: ${escapeHtml(sitOuts.join(', '))}</span>`
                  : ''
              }
            </div>
            ${byRound
              .get(r)
              .map((m) => renderLineupMatchCard(t, m))
              .join('')}
          </div>
        `;
      })
      .join('');

    const gf = t.matches.find((m) => m.id === 'gf_m1');
    if (gf) {
      groupsHtml += `
        <div class="round-group">
          <div class="round-title-bar"><span>Finals</span></div>
          ${renderLineupMatchCard(t, gf)}
        </div>
      `;
    }
  } else if (t.type === 'round_robin') {
    const rrMatches = t.matches.filter((m) => m.bracket === 'rr' && !isBye(m.a) && !isBye(m.b));
    const byRound = groupMatchesByRound(rrMatches);
    groupsHtml = Array.from(byRound.keys())
      .sort((a, b) => a - b)
      .map(
        (r) => `
        <div class="round-group">
          <div class="round-title-bar"><span>Round ${r}</span></div>
          ${byRound
            .get(r)
            .map((m) => renderLineupMatchCard(t, m))
            .join('')}
        </div>
      `
      )
      .join('');
  } else {
    // Single / Double Elimination grouped cleanly
    const sections = [
      { key: 'wb', title: t.type === 'double' ? 'Winners Bracket' : 'Bracket' },
      { key: 'third', title: '3rd Place' },
      { key: 'lb', title: 'Losers Bracket' },
      { key: 'gf', title: 'Grand Finals' },
    ];
    for (const sec of sections) {
      const list = t.matches.filter((m) => {
        if (m.bracket !== sec.key) return false;
        if (m.id === 'gf_m2' && (!m.a || !m.b)) return false;
        return true;
      });
      if (list.length === 0) continue;
      groupsHtml += `
        <div class="round-group">
          <div class="round-title-bar"><span>${sec.title}</span></div>
          ${list.map((m) => renderLineupMatchCard(t, m)).join('')}
        </div>
      `;
    }
  }

  container.innerHTML = `
    <div class="lineup-stack">
      ${startBtnHtml}
      ${swapTipHtml}
      ${groupsHtml}
    </div>
  `;

  document.getElementById('btn-start-racing')?.addEventListener('click', () => {
    appState.tab = 'play';
    appState.ui.showPodium = false;
    appState.ui.swapSelected = null;
    if (nextReady) appState.ui.activeMatchId = nextReady.id;
    saveState();
    render();
  });

  document.getElementById('btn-cancel-swap')?.addEventListener('click', () => {
    appState.ui.swapSelected = null;
    render();
  });

  container.querySelectorAll('[data-jump-play]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.tab = 'play';
      appState.ui.activeMatchId = btn.dataset.jumpPlay;
      appState.ui.showPodium = false;
      appState.ui.swapSelected = null;
      saveState();
      render();
    });
  });

  container.querySelectorAll('[data-swap-match]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const matchId = btn.dataset.swapMatch;
      const slot = btn.dataset.swapSlot;
      if (!canSwapSlot(t, matchId)) return;

      const prev = appState.ui.swapSelected;
      if (!prev) {
        appState.ui.swapSelected = { matchId, slot };
        render();
        return;
      }
      if (prev.matchId === matchId && String(prev.slot) === String(slot)) {
        appState.ui.swapSelected = null;
        render();
        return;
      }
      const ok = swapSlots(t, prev.matchId, prev.slot, matchId, slot);
      appState.ui.swapSelected = null;
      if (ok) {
        appState.ui.lastResetSnapshot = null;
        saveState();
        showToast('Swapped!');
      } else {
        showToast('Player is already in that race');
      }
      render();
    });
  });
}

function groupMatchesByRound(matches) {
  const byRound = new Map();
  for (const m of matches) {
    if (!byRound.has(m.round)) byRound.set(m.round, []);
    byRound.get(m.round).push(m);
  }
  return byRound;
}

function renderLineupMatchCard(t, m) {
  const swappable = canSwapSlot(t, m.id);
  const playable = isMatchPlayable(t, m);
  const complete = isMatchComplete(t, m);

  const slotsList =
    t.matchSize === 4
      ? m.slots.map((p, i) => ({ slot: String(i), p }))
      : [
          { slot: 'a', p: m.a },
          { slot: 'b', p: m.b },
        ];

  const actionHtml = m.autoBye
    ? `<span>AUTO BYE</span>`
    : playable
    ? `<button type="button" class="btn btn-ghost btn-sm" data-jump-play="${m.id}" style="min-height:28px;color:${
        complete ? 'var(--emerald)' : 'var(--cyan)'
      };">${complete ? 'Done ✓' : 'Play ›'}</button>`
    : `<span>Waiting</span>`;

  return `
    <div class="lineup-card ${m.autoBye ? 'is-bye' : ''}">
      <div class="lineup-card-head">
        <span>${escapeHtml(m.label)}</span>
        ${actionHtml}
      </div>
      <div class="chips-grid">
        ${slotsList
          .map(({ slot, p }) => {
            const isSelected =
              appState.ui.swapSelected &&
              appState.ui.swapSelected.matchId === m.id &&
              String(appState.ui.swapSelected.slot) === String(slot);

            let isWinner = false;
            let badge = '';
            if (t.matchSize === 4) {
              const rankIdx = m.rankings.indexOf(Number(slot));
              if (rankIdx !== -1) {
                isWinner = true;
                badge = ['1st', '2nd', '3rd'][rankIdx] || '';
              }
            } else if (m.winner === slot) {
              isWinner = true;
              badge = '✓';
            }

            const label = p ? (isBye(p) ? 'BYE' : escapeHtml(p.name)) : 'TBD';
            const classes = [
              'player-chip',
              swappable ? 'swappable' : '',
              isSelected ? 'swap-selected' : '',
              isWinner ? 'is-winner' : '',
              !p || isBye(p) ? 'is-tbd' : '',
            ]
              .filter(Boolean)
              .join(' ');

            if (swappable) {
              return `
                <button
                  type="button"
                  class="${classes}"
                  data-swap-match="${m.id}"
                  data-swap-slot="${slot}"
                >
                  <span>${label}</span>
                  ${badge ? `<span class="chip-badge">${badge}</span>` : ''}
                </button>
              `;
            }
            return `
              <span class="${classes}">
                <span>${label}</span>
                ${badge ? `<span class="chip-badge">${badge}</span>` : ''}
              </span>
            `;
          })
          .join('')}
      </div>
    </div>
  `;
}

/* ==================== PLAY TAB (ONE MATCH AT A TIME) ==================== */

function renderPlayTab(container) {
  const t = appState.tournament;
  const ordered = getOrderedPlayableMatches(t);
  const podium = getPodium(t);

  if (appState.ui.showPodium && podium.isComplete) {
    renderPodiumStage(container, t, podium);
    return;
  }

  if (ordered.length === 0) {
    container.innerHTML = `<div class="panel waiting-box"><p>No playable matches found.</p></div>`;
    return;
  }

  let idx = ordered.findIndex((m) => m.id === appState.ui.activeMatchId);
  if (idx === -1) {
    idx = ordered.findIndex((m) => isMatchPlayable(t, m) && !isMatchComplete(t, m));
    if (idx === -1) idx = ordered.length - 1;
    appState.ui.activeMatchId = ordered[idx].id;
  }

  const m = ordered[idx];
  const completedCount = ordered.filter((item) => isMatchComplete(t, item)).length;
  const pct = Math.round((completedCount / ordered.length) * 100);
  const playable = isMatchPlayable(t, m);
  const complete = isMatchComplete(t, m);
  const isFinal =
    m.bracket === 'gf' ||
    m.isFinal ||
    (t.type === 'single' && m.bracket === 'wb' && m.round === t.meta.wbRounds);

  let instruction = 'Tap the winner';
  if (!playable) {
    instruction = 'Waiting on earlier matches';
  } else if (t.matchSize === 4) {
    const realCount = m.slots.filter((s) => s && !isBye(s)).length;
    if (m.isFinal || m.bracket === 'gp') {
      instruction = realCount >= 3 ? 'Tap 1st, 2nd & 3rd place' : 'Tap 1st & 2nd place';
    } else {
      instruction = 'Tap Top 2 to advance';
    }
  }

  const sitOuts = t.type === 'grand_prix' && m.bracket === 'gp' ? getGrandPrixRoundSitOuts(t, m.round) : [];

  let bodyHtml = '';
  if (!playable) {
    const readyMatch = ordered.find((item) => isMatchPlayable(t, item) && !isMatchComplete(t, item));
    bodyHtml = `
      <div class="panel waiting-box">
        <p style="margin:0;color:var(--text-muted);font-size:0.92rem;">
          This matchup isn't set yet. Finish the earlier matches to unlock it.
        </p>
        ${
          readyMatch
            ? `<button type="button" class="btn btn-primary" id="btn-jump-ready" data-target-id="${readyMatch.id}">Jump to Ready Match →</button>`
            : ''
        }
      </div>
    `;
  } else if (t.matchSize === 4) {
    const isGp = m.bracket === 'gp';
    const realSlots = m.slots
      .map((p, slotIdx) => ({ p, slotIdx }))
      .filter(({ p }) => p && !isBye(p));

    bodyHtml = `
      <div class="racer-stack">
        ${realSlots
          .map(({ p, slotIdx }, visIdx) => {
            const rankPos = m.rankings.indexOf(slotIdx);
            const isRanked = rankPos !== -1;
            const isDimmed = complete && !isRanked && !isGp;
            const pClass = `p${(visIdx % 4) + 1}`;
            const rankLabels = isGp ? ['🥇 1ST +4', '🥈 2ND +3', '🥉 3RD +2'] : ['🥇 1ST', '🥈 2ND', '🥉 3RD'];
            const pillHtml = isRanked
              ? `<span class="rank-pill r${rankPos + 1}">${rankLabels[rankPos]}</span>`
              : isGp && complete
              ? `<span class="rank-pill r4">4TH +1</span>`
              : '';

            return `
              <button
                type="button"
                class="racer-card ${pClass} ${isRanked ? 'is-ranked' : ''} ${isDimmed ? 'is-dimmed' : ''}"
                data-play-slot="${slotIdx}"
              >
                <span class="racer-left">
                  <span class="p-tag">P${visIdx + 1}</span>
                  <span class="racer-name">${escapeHtml(p.name)}</span>
                </span>
                ${pillHtml}
              </button>
            `;
          })
          .join('')}
      </div>
    `;
  } else {
    const slots = [
      { slot: 'a', p: m.a, pNum: 1 },
      { slot: 'b', p: m.b, pNum: 2 },
    ];
    bodyHtml = `
      <div class="racer-stack">
        ${slots
          .map(({ slot, p, pNum }) => {
            const isWinner = m.winner === slot;
            const isDimmed = Boolean(m.winner && !isWinner);
            return `
              <button
                type="button"
                class="racer-card size-2 p${pNum} ${isWinner ? 'is-ranked' : ''} ${isDimmed ? 'is-dimmed' : ''}"
                data-play-slot="${slot}"
              >
                <span class="racer-left">
                  <span class="p-tag">P${pNum}</span>
                  <span class="racer-name">${escapeHtml(p.name)}</span>
                </span>
                ${isWinner ? `<span class="rank-pill win">✓ WINNER</span>` : ''}
              </button>
            `;
          })
          .join('')}
      </div>
    `;
  }

  // Find next incomplete playable match for Dock
  const nextIncomplete =
    ordered.slice(idx + 1).find((item) => !isMatchComplete(t, item)) ||
    ordered.find((item, i) => i !== idx && !isMatchComplete(t, item));

  let dockHtml = '';
  if (complete) {
    if (podium.isComplete && !nextIncomplete) {
      dockHtml = `
        <button type="button" class="btn btn-primary btn-lg" id="btn-show-podium">
          View Podium 🏆
        </button>
      `;
    } else if (nextIncomplete) {
      dockHtml = `
        <button type="button" class="btn btn-primary btn-lg" id="btn-next-match" data-target-id="${nextIncomplete.id}">
          Next: ${escapeHtml(nextIncomplete.label)} →
        </button>
      `;
    } else if (podium.isComplete) {
      dockHtml = `
        <button type="button" class="btn btn-primary btn-lg" id="btn-show-podium">
          View Podium 🏆
        </button>
      `;
    }
  } else if (playable) {
    const hasPartialPicks = t.matchSize === 4 && m.rankings.length > 0;
    const upNextPreview = nextIncomplete ? formatMatchPreview(t, nextIncomplete) : '';
    dockHtml = `
      ${
        hasPartialPicks
          ? `
        <div style="display:flex;justify-content:flex-end;">
          <button type="button" class="btn btn-ghost btn-sm" id="btn-clear-current">↺ Clear Picks</button>
        </div>
      `
          : ''
      }
      ${
        nextIncomplete
          ? `
        <div class="up-next-bar">
          <span class="up-next-label">Up Next · ${escapeHtml(nextIncomplete.label)}</span>
          <span class="up-next-players">${escapeHtml(upNextPreview)}</span>
        </div>
      `
          : ''
      }
    `;
  }

  container.innerHTML = `
    <div class="play-stage">
      <div class="play-progress-wrap">
        <div class="play-progress-row">
          <span class="progress-label">Match ${idx + 1} of ${ordered.length}</span>
          <div class="stepper-btns">
            <button type="button" class="btn-icon" id="btn-prev-match" aria-label="Previous match" ${
              idx === 0 ? 'disabled' : ''
            }>‹</button>
            <button type="button" class="btn-icon" id="btn-next-step" aria-label="Next match" ${
              idx === ordered.length - 1 ? 'disabled' : ''
            }>›</button>
          </div>
        </div>
        <div class="progress-track">
          <div class="progress-fill" style="width:${pct}%"></div>
        </div>
      </div>

      <div class="match-hero">
        <span class="match-badge ${isFinal ? 'is-final' : ''}">
          ${isFinal ? '👑 ' : ''}${escapeHtml(m.label)}
        </span>
        <p class="match-instruction">${instruction}</p>
        ${
          sitOuts.length > 0
            ? `<p class="sitout-note">Sitting out: ${escapeHtml(sitOuts.join(', '))}</p>`
            : ''
        }
      </div>

      ${bodyHtml}

      <div class="play-dock">
        ${dockHtml}
      </div>
    </div>
  `;

  document.getElementById('btn-prev-match')?.addEventListener('click', () => {
    if (idx > 0) {
      appState.ui.activeMatchId = ordered[idx - 1].id;
      saveState();
      render();
    }
  });

  document.getElementById('btn-next-step')?.addEventListener('click', () => {
    if (idx < ordered.length - 1) {
      appState.ui.activeMatchId = ordered[idx + 1].id;
      saveState();
      render();
    }
  });

  document.getElementById('btn-jump-ready')?.addEventListener('click', (e) => {
    appState.ui.activeMatchId = e.currentTarget.dataset.targetId;
    saveState();
    render();
  });

  document.getElementById('btn-next-match')?.addEventListener('click', (e) => {
    appState.ui.activeMatchId = e.currentTarget.dataset.targetId;
    saveState();
    render();
  });

  document.getElementById('btn-show-podium')?.addEventListener('click', () => {
    appState.ui.showPodium = true;
    saveState();
    render();
  });

  document.getElementById('btn-clear-current')?.addEventListener('click', () => {
    if (t.matchSize === 4 && m.rankings.length > 0) {
      if (setMatchWinner(t, m.id, m.rankings[0])) {
        appState.ui.lastResetSnapshot = null;
        saveState();
        render();
      }
    }
  });

  container.querySelectorAll('[data-play-slot]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const slot = btn.dataset.playSlot;
      if (setMatchWinner(t, m.id, slot)) {
        appState.ui.lastResetSnapshot = null;
        saveState();
        render();
      }
    });
  });
}

function formatMatchPreview(t, m) {
  if (t.matchSize === 4) {
    const names = m.slots.filter((s) => s && !isBye(s)).map((s) => s.name);
    return names.length > 0 ? names.join(' · ') : 'TBD';
  }
  if (m.a && m.b && !isBye(m.a) && !isBye(m.b)) {
    return `${m.a.name} vs ${m.b.name}`;
  }
  return 'TBD';
}

function renderPodiumStage(container, t, podium) {
  container.innerHTML = `
    <div class="podium-stage">
      <div class="podium-hero">
        <div class="podium-trophy">🏆</div>
        <h2 class="podium-cup-name">${escapeHtml(t.name)}</h2>
        <p class="podium-sub">Final Results</p>
      </div>

      <div class="podium-cards">
        <div class="podium-card first">
          <span class="podium-medal">🥇</span>
          <div>
            <div class="podium-place-label">1st Place</div>
            <div class="podium-player-name">${podium.first ? escapeHtml(podium.first.name) : 'TBD'}</div>
          </div>
        </div>
        <div class="podium-card second">
          <span class="podium-medal">🥈</span>
          <div>
            <div class="podium-place-label">2nd Place</div>
            <div class="podium-player-name">${podium.second ? escapeHtml(podium.second.name) : 'TBD'}</div>
          </div>
        </div>
        ${
          podium.third
            ? `
          <div class="podium-card third">
            <span class="podium-medal">🥉</span>
            <div>
              <div class="podium-place-label">3rd Place</div>
              <div class="podium-player-name">${escapeHtml(podium.third.name)}</div>
            </div>
          </div>
        `
            : ''
        }
      </div>

      <div style="display:flex;flex-direction:column;gap:8px;margin-top:4px;">
        <button type="button" class="btn btn-primary btn-lg" id="btn-play-again">
          🔀 Play Again (Same Players)
        </button>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          <button type="button" class="btn btn-secondary" id="btn-review-matches">Review Matches</button>
          <button type="button" class="btn btn-secondary" id="btn-podium-setup">Edit Setup</button>
        </div>
      </div>
    </div>
  `;

  document.getElementById('btn-play-again')?.addEventListener('click', () => {
    playAgainWithSamePlayers();
  });

  document.getElementById('btn-review-matches')?.addEventListener('click', () => {
    appState.ui.showPodium = false;
    saveState();
    render();
  });

  document.getElementById('btn-podium-setup')?.addEventListener('click', () => {
    appState.view = 'setup';
    appState.ui.showPodium = false;
    saveState();
    render();
  });
}

function playAgainWithSamePlayers() {
  const list = [...appState.setup.participants];
  if (list.length < 2) {
    appState.view = 'setup';
    render();
    return;
  }
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  appState.setup.participants = list;
  appState.setup.rawNames = list.map((p) => p.name).join('\n');
  startTournamentWithParticipants(list);
  showToast('New shuffled lineup ready!');
}

/* ==================== TREE TAB ==================== */

function renderTreeTab(container) {
  const t = appState.tournament;
  const podium = getPodium(t);
  const isVertical = isVerticalTree();
  const orientBtnHtml = `
    <button type="button" class="btn btn-secondary btn-sm" id="btn-tree-orient">
      ${isVertical ? '↔ Horizontal' : '↕ Vertical'}
    </button>
  `;
  let treeHtml = '';

  const podiumBannerHtml = podium.isComplete
    ? `
      <div class="tree-complete-banner">
        <div class="tree-complete-summary">
          <span>🥇 ${podium.first ? escapeHtml(podium.first.name) : 'TBD'}</span>
          <span>🥈 ${podium.second ? escapeHtml(podium.second.name) : 'TBD'}</span>
          ${podium.third ? `<span>🥉 ${escapeHtml(podium.third.name)}</span>` : ''}
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="btn-tree-podium">🏆 View Podium</button>
      </div>
    `
    : '';

  if (t.type === 'grand_prix') {
    const gpMatches = t.matches.filter((m) => m.bracket === 'gp');
    const gf = t.matches.find((m) => m.id === 'gf_m1');
    const byRound = groupMatchesByRound(gpMatches);
    const rounds = Array.from(byRound.keys()).sort((a, b) => a - b);

    if (isVertical) {
      treeHtml = `
        <div class="tree-controls-row">
          <span style="font-size:0.76rem;color:var(--text-muted);font-weight:700;">Tap names to score</span>
          ${orientBtnHtml}
        </div>
        ${renderVerticalGrandPrixTree(t, byRound, rounds, gf)}
      `;
    } else {
      const jumpBarHtml = `
        <div class="tree-jump-bar" style="flex:1;">
          ${rounds
            .map(
              (r) =>
                `<button type="button" class="pill" data-jump-col="gp_r${r}">Round ${r}</button>`
            )
            .join('')}
          ${gf ? `<button type="button" class="pill" data-jump-col="gp_gf">👑 Final</button>` : ''}
        </div>
      `;

      treeHtml = `
        <div class="tree-controls-row">
          ${jumpBarHtml}
          ${orientBtnHtml}
        </div>
        <section class="panel tree-panel">
          <div class="section-bar" style="margin-bottom:8px;">
            <span class="label-row">Grand Prix</span>
            <span style="font-size:0.74rem;color:var(--text-muted);font-weight:700;">Tap names to score</span>
          </div>
          <div class="bracket-scroll">
            <div class="bracket-columns" style="gap:18px;">
              ${rounds
                .map((r) => {
                  const rMatches = byRound.get(r);
                  const sitOuts = getGrandPrixRoundSitOuts(t, r);
                  return `
                    <div class="round-col" data-col-id="gp_r${r}">
                      <div class="round-header">
                        Round ${r}
                        ${
                          sitOuts.length > 0
                            ? `<span class="round-sub">Out: ${escapeHtml(sitOuts.join(', '))}</span>`
                            : ''
                        }
                      </div>
                      <div class="round-matches">
                        ${rMatches
                          .map((m) => `<div class="tree-node">${renderTreeCard(t, m)}</div>`)
                          .join('')}
                      </div>
                    </div>
                  `;
                })
                .join('')}
              ${
                gf
                  ? `
                <div class="gp-flow-arrow" aria-hidden="true">→</div>
                <div class="round-col" data-col-id="gp_gf">
                  <div class="round-header">👑 Grand Final<span class="round-sub">Top 4</span></div>
                  <div class="round-matches">
                    <div class="tree-node">${renderTreeCard(t, gf)}</div>
                  </div>
                </div>
              `
                  : ''
              }
            </div>
          </div>
        </section>
      `;
    }
  } else if (t.type === 'round_robin') {
    const rrMatches = t.matches.filter((m) => m.bracket === 'rr' && !isBye(m.a) && !isBye(m.b));
    const controlsHtml = `
      <div class="tree-controls-row">
        <span style="font-size:0.76rem;color:var(--text-muted);font-weight:700;">Tap names to score</span>
        ${orientBtnHtml}
      </div>
    `;
    treeHtml =
      controlsHtml +
      (isVertical
        ? renderVerticalTreeSection('Round Robin Schedule', rrMatches, t, { connectRounds: false })
        : renderTreeSection('Round Robin Schedule', rrMatches, t, {
            connectRounds: false,
            colPrefix: 'rr',
            showJumpBar: true,
          }));
  } else {
    const filter = appState.ui.bracketFilter;
    const filterHtml =
      t.type === 'double'
        ? `
      <div class="pill-group" style="flex:1;">
        <button type="button" class="pill ${filter === 'all' ? 'active' : ''}" data-b-filter="all">All</button>
        <button type="button" class="pill ${filter === 'wb' ? 'active' : ''}" data-b-filter="wb">Winners</button>
        <button type="button" class="pill ${filter === 'lb' ? 'active' : ''}" data-b-filter="lb">Losers</button>
        <button type="button" class="pill ${filter === 'gf' ? 'active' : ''}" data-b-filter="gf">Finals</button>
      </div>
    `
        : `<span style="font-size:0.76rem;color:var(--text-muted);font-weight:700;">Tap names to score</span>`;

    const controlsHtml = `
      <div class="tree-controls-row">
        ${filterHtml}
        ${orientBtnHtml}
      </div>
    `;

    const wb = t.matches.filter((m) => m.bracket === 'wb');
    const lb = t.matches.filter((m) => m.bracket === 'lb');
    const third = t.matches.filter((m) => m.bracket === 'third');
    const gf = t.matches.filter((m) => m.bracket === 'gf' && (m.id === 'gf_m1' || (m.a && m.b)));

    const sectionFn = isVertical ? renderVerticalTreeSection : renderTreeSection;
    let sections = '';
    if (filter === 'all' || filter === 'wb') {
      sections += sectionFn(t.type === 'double' ? 'Winners Bracket' : 'Bracket', wb, t, {
        connectRounds: true,
        colPrefix: 'wb',
        showJumpBar: !isVertical && (t.type === 'single' || filter === 'wb'),
      });
    }
    if (third.length > 0 && (filter === 'all' || filter === 'wb')) {
      sections += sectionFn('3rd Place Match', third, t, {
        connectRounds: false,
        colPrefix: 'third',
      });
    }
    if (lb.length > 0 && (filter === 'all' || filter === 'lb')) {
      sections += sectionFn('Losers Bracket', lb, t, {
        connectRounds: true,
        colPrefix: 'lb',
        showJumpBar: !isVertical && filter === 'lb',
      });
    }
    if (gf.length > 0 && (filter === 'all' || filter === 'gf')) {
      sections += sectionFn('Grand Finals', gf, t, {
        connectRounds: gf.length > 1,
        colPrefix: 'gf',
      });
    }

    treeHtml = `${controlsHtml}${sections}`;
  }

  container.innerHTML = `<div class="standings-stack">${podiumBannerHtml}${treeHtml}</div>`;

  document.getElementById('btn-tree-orient')?.addEventListener('click', () => {
    const next = isVertical ? 'horizontal' : 'vertical';
    const autoOrient = mobileTreeQuery.matches ? 'vertical' : 'horizontal';
    appState.ui.treeOrientationOverride = next === autoOrient ? null : next;
    saveState();
    render();
  });

  document.getElementById('btn-tree-podium')?.addEventListener('click', () => {
    appState.tab = 'play';
    appState.ui.showPodium = true;
    saveState();
    render();
  });

  container.querySelectorAll('[data-jump-col]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const col = container.querySelector(`[data-col-id="${btn.dataset.jumpCol}"]`);
      if (col) {
        col.scrollIntoView({ behavior: 'smooth', inline: 'start', block: 'nearest' });
      }
    });
  });

  container.querySelectorAll('[data-b-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.ui.bracketFilter = btn.dataset.bFilter;
      saveState();
      render();
    });
  });

  container.querySelectorAll('[data-tree-focus]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.tab = 'play';
      appState.ui.activeMatchId = btn.dataset.treeFocus;
      appState.ui.showPodium = false;
      saveState();
      render();
    });
  });

  container.querySelectorAll('[data-tree-score-match]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const matchId = btn.dataset.treeScoreMatch;
      const slot = btn.dataset.treeScoreSlot;
      const prevWinY = window.scrollY;
      const scrollPositions = Array.from(
        container.querySelectorAll('.bracket-scroll, .vtree-scroll')
      ).map((el) => el.scrollLeft);

      if (setMatchWinner(t, matchId, slot)) {
        appState.ui.lastResetSnapshot = null;
        saveState();
        render();
        const restoredScrollers = document.querySelectorAll(
          '#main-content .bracket-scroll, #main-content .vtree-scroll'
        );
        scrollPositions.forEach((left, i) => {
          if (restoredScrollers[i]) restoredScrollers[i].scrollLeft = left;
        });
        window.scrollTo(0, prevWinY);
      }
    });
  });
}

/* ==================== STANDINGS TAB ==================== */

function renderStandingsTab(container) {
  const t = appState.tournament;
  const podium = getPodium(t);
  const showThird =
    t.type === 'grand_prix' || t.type === 'round_robin' || t.matchSize === 4
      ? t.participants.length >= 3
      : t.type === 'double'
      ? t.participants.length >= 3
      : Boolean(t.meta.hasThirdPlace);

  const podiumStripHtml = `
    <div class="podium-strip">
      <div class="podium-card first" style="padding:9px 11px;">
        <span class="podium-medal" style="font-size:1.2rem;">🥇</span>
        <div>
          <div class="podium-place-label">1st</div>
          <div class="podium-player-name" style="font-size:0.92rem;">${
            podium.first ? escapeHtml(podium.first.name) : 'TBD'
          }</div>
        </div>
      </div>
      <div class="podium-card second" style="padding:9px 11px;">
        <span class="podium-medal" style="font-size:1.2rem;">🥈</span>
        <div>
          <div class="podium-place-label">2nd</div>
          <div class="podium-player-name" style="font-size:0.92rem;">${
            podium.second ? escapeHtml(podium.second.name) : 'TBD'
          }</div>
        </div>
      </div>
      ${
        showThird
          ? `
        <div class="podium-card third" style="padding:9px 11px;">
          <span class="podium-medal" style="font-size:1.2rem;">🥉</span>
          <div>
            <div class="podium-place-label">3rd</div>
            <div class="podium-player-name" style="font-size:0.92rem;">${
              podium.third ? escapeHtml(podium.third.name) : 'TBD'
            }</div>
          </div>
        </div>
      `
          : ''
      }
    </div>
  `;

  let mainContentHtml = '';
  if (t.type === 'grand_prix') {
    const standings = getGrandPrixStandings(t);
    mainContentHtml = `
      <section class="panel">
        <div class="section-bar">
          <span class="label-row">Points Standings</span>
          <span style="font-size:0.74rem;color:var(--text-muted);font-weight:700;">Top 4 → Grand Final</span>
        </div>
        <table class="standings-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Player</th>
              <th class="num">Pts</th>
              <th class="num">1st</th>
              <th class="num">Races</th>
            </tr>
          </thead>
          <tbody>
            ${standings
              .map(
                (row) => `
              <tr class="${row.rank <= 4 ? 'top-cut' : ''}">
                <td>${
                  row.rank === 1
                    ? '🥇'
                    : row.rank === 2
                    ? '🥈'
                    : row.rank === 3
                    ? '🥉'
                    : row.rank === 4
                    ? '4️⃣'
                    : row.rank
                }</td>
                <td><strong>${escapeHtml(row.participant.name)}</strong></td>
                <td class="num"><strong>${row.points}</strong></td>
                <td class="num">${row.wins}</td>
                <td class="num">${row.races}</td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
      </section>
    `;
  } else if (t.type === 'round_robin') {
    const standings = getRoundRobinStandings(t);
    mainContentHtml = `
      <section class="panel">
        <div class="section-bar">
          <span class="label-row">Standings</span>
        </div>
        <table class="standings-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Player</th>
              <th class="num">W</th>
              <th class="num">L</th>
              <th class="num">GP</th>
            </tr>
          </thead>
          <tbody>
            ${standings
              .map(
                (row) => `
              <tr>
                <td>${
                  row.rank === 1
                    ? '🥇'
                    : row.rank === 2
                    ? '🥈'
                    : row.rank === 3
                    ? '🥉'
                    : row.rank
                }</td>
                <td><strong>${escapeHtml(row.participant.name)}</strong></td>
                <td class="num"><strong>${row.wins}</strong></td>
                <td class="num">${row.losses}</td>
                <td class="num">${row.played}</td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
      </section>
    `;
  } else {
    const rows = getEliminationStandings(t, podium);
    mainContentHtml = `
      <section class="panel">
        <div class="section-bar">
          <span class="label-row">Player Standings</span>
        </div>
        <table class="standings-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Player</th>
              <th>Status</th>
              <th class="num">Wins</th>
            </tr>
          </thead>
          <tbody>
            ${rows
              .map(
                (row, idx) => `
              <tr>
                <td>${
                  row.rank === 1
                    ? '🥇'
                    : row.rank === 2
                    ? '🥈'
                    : row.rank === 3
                    ? '🥉'
                    : idx + 1
                }</td>
                <td><strong>${escapeHtml(row.participant.name)}</strong></td>
                <td><span class="status-pill ${row.statusCls}">${escapeHtml(row.status)}</span></td>
                <td class="num">${row.wins}</td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
      </section>
    `;
  }

  container.innerHTML = `
    <div class="standings-stack">
      ${podiumStripHtml}
      ${mainContentHtml}
      ${
        podium.isComplete
          ? `<button type="button" class="btn btn-primary btn-lg" id="btn-standings-again">🔀 Play Again (Same Players)</button>`
          : ''
      }
    </div>
  `;

  document.getElementById('btn-standings-again')?.addEventListener('click', () => {
    playAgainWithSamePlayers();
  });
}

function getEliminationStandings(t, podium) {
  const stats = new Map();
  for (const p of t.participants) {
    stats.set(p.id, {
      participant: p,
      wins: 0,
      losses: 0,
      inWb: false,
      inLb: false,
      inThird: false,
    });
  }

  for (const m of t.matches) {
    if (m.autoBye) continue;
    const complete = isMatchComplete(t, m);

    if (t.matchSize === 4) {
      if (!complete) {
        for (const s of m.slots) {
          if (!s || isBye(s) || !stats.has(s.id)) continue;
          const st = stats.get(s.id);
          if (m.bracket === 'wb' || m.bracket === 'gf') st.inWb = true;
          else if (m.bracket === 'lb') st.inLb = true;
        }
      } else {
        const advCount = m.isFinal ? 1 : 2;
        const advIds = new Set(
          m.rankings
            .slice(0, advCount)
            .map((idx) => m.slots[idx]?.id)
            .filter(Boolean)
        );
        for (const s of m.slots) {
          if (!s || isBye(s) || !stats.has(s.id)) continue;
          if (advIds.has(s.id)) stats.get(s.id).wins++;
          else stats.get(s.id).losses++;
        }
      }
    } else {
      if (!complete) {
        for (const s of [m.a, m.b]) {
          if (!s || isBye(s) || !stats.has(s.id)) continue;
          const st = stats.get(s.id);
          if (m.bracket === 'wb' || m.bracket === 'gf') st.inWb = true;
          else if (m.bracket === 'lb') st.inLb = true;
          else if (m.bracket === 'third') st.inThird = true;
        }
      } else {
        const w = m.winner === 'a' ? m.a : m.b;
        const l = m.winner === 'a' ? m.b : m.a;
        if (w && !isBye(w) && stats.has(w.id)) stats.get(w.id).wins++;
        if (l && !isBye(l) && stats.has(l.id)) stats.get(l.id).losses++;
      }
    }
  }

  const rows = Array.from(stats.values()).map((st) => {
    const id = st.participant.id;
    let rank = null;
    let status = 'Eliminated';
    let statusCls = 'status-out';
    let sortGroup = 6;

    if (podium.first?.id === id) {
      rank = 1;
      status = 'Champion';
      statusCls = 'status-champ';
      sortGroup = 1;
    } else if (podium.second?.id === id) {
      rank = 2;
      status = '2nd Place';
      statusCls = 'status-champ';
      sortGroup = 2;
    } else if (podium.third?.id === id) {
      rank = 3;
      status = '3rd Place';
      statusCls = 'status-champ';
      sortGroup = 3;
    } else if (st.inWb) {
      status = t.type === 'double' ? 'In Winners' : 'Active';
      statusCls = 'status-alive';
      sortGroup = 4;
    } else if (st.inLb) {
      status = 'In Losers';
      statusCls = 'status-losers';
      sortGroup = 5;
    } else if (st.inThird) {
      status = '3rd Place Match';
      statusCls = 'status-losers';
      sortGroup = 5;
    }

    return {
      ...st,
      rank,
      status,
      statusCls,
      sortGroup,
    };
  });

  rows.sort((a, b) => {
    if (a.sortGroup !== b.sortGroup) return a.sortGroup - b.sortGroup;
    if (b.wins !== a.wins) return b.wins - a.wins;
    if (a.losses !== b.losses) return a.losses - b.losses;
    return a.participant.seed - b.participant.seed;
  });

  return rows;
}

function renderVerticalGrandPrixTree(t, byRound, rounds, gf) {
  return `
    <section class="panel tree-panel">
      <div class="section-bar" style="margin-bottom:8px;">
        <span class="label-row">Grand Prix</span>
        <span style="font-size:0.74rem;color:var(--text-muted);font-weight:700;">Vertical Tree</span>
      </div>
      <div class="vtree-scroll">
        <div class="vtree-stack">
          ${rounds
            .map((r, idx) => {
              const rMatches = byRound.get(r);
              const sitOuts = getGrandPrixRoundSitOuts(t, r);
              const singleCls = rMatches.length === 1 ? 'is-single' : '';
              return `
                <div class="vtree-round-block">
                  <div class="vtree-round-hdr">
                    Round ${r}${sitOuts.length > 0 ? ` · Out: ${escapeHtml(sitOuts.join(', '))}` : ''}
                  </div>
                  <div class="vtree-round-row">
                    ${rMatches
                      .map(
                        (m) =>
                          `<div class="vtree-node ${singleCls}">${renderTreeCard(t, m, {
                            compact: true,
                          })}</div>`
                      )
                      .join('')}
                  </div>
                </div>
                ${idx < rounds.length - 1 || gf ? `<div class="vtree-flow-down" aria-hidden="true">↓</div>` : ''}
              `;
            })
            .join('')}
          ${
            gf
              ? `
            <div class="vtree-round-block">
              <div class="vtree-round-hdr">👑 Grand Final · Top 4</div>
              <div class="vtree-round-row">
                <div class="vtree-node is-single">${renderTreeCard(t, gf, { compact: true })}</div>
              </div>
            </div>
          `
              : ''
          }
        </div>
      </div>
    </section>
  `;
}

function renderVerticalTreeSection(title, matches, t, { connectRounds = false } = {}) {
  const byRound = groupMatchesByRound(matches);
  const rounds = Array.from(byRound.keys()).sort((a, b) => a - b);
  const maxRoundMatches = Math.max(...rounds.map((r) => byRound.get(r).length), 1);

  return `
    <section class="panel tree-panel">
      <div class="section-bar" style="margin-bottom:8px;">
        <span class="label-row">${escapeHtml(title)}</span>
        <span style="font-size:0.74rem;color:var(--text-muted);font-weight:700;">Vertical Tree</span>
      </div>
      <div class="vtree-scroll">
        <div class="vtree-stack">
          ${rounds
            .map((r, colIdx) => {
              const rMatches = byRound.get(r);
              const prevMatches = colIdx > 0 ? byRound.get(rounds[colIdx - 1]) : null;
              const nextMatches = colIdx < rounds.length - 1 ? byRound.get(rounds[colIdx + 1]) : null;
              const hdr = rMatches[0]?.label || `Round ${r}`;
              const singleCls = !connectRounds || maxRoundMatches === 1 ? (rMatches.length === 1 ? 'is-single' : '') : '';

              return `
                <div class="vtree-round-block">
                  ${!connectRounds && rounds.length > 1 ? `<div class="vtree-round-hdr">${escapeHtml(hdr)}</div>` : ''}
                  <div class="vtree-round-row">
                    ${rMatches
                      .map((m, mIdx) => {
                        const topCls = connectRounds && prevMatches ? 'has-top-in' : '';
                        let botCls = '';
                        if (connectRounds && nextMatches) {
                          if (nextMatches.length === rMatches.length) {
                            botCls = 'has-bottom-straight';
                          } else if (nextMatches.length * 2 === rMatches.length) {
                            botCls = mIdx % 2 === 0 ? 'has-bottom-right' : 'has-bottom-left';
                          }
                        }
                        return `<div class="vtree-node ${singleCls} ${topCls} ${botCls}">${renderTreeCard(
                          t,
                          m,
                          { compact: true }
                        )}</div>`;
                      })
                      .join('')}
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    </section>
  `;
}

function renderTreeSection(
  title,
  matches,
  t,
  { connectRounds = false, colPrefix = 'col', showJumpBar = false } = {}
) {
  const byRound = groupMatchesByRound(matches);
  const rounds = Array.from(byRound.keys()).sort((a, b) => a - b);

  const jumpBarHtml =
    showJumpBar && rounds.length >= 2
      ? `
      <div class="tree-jump-bar" style="margin-bottom:8px;">
        ${rounds
          .map((r) => {
            const rMatches = byRound.get(r);
            const shortLabel = colPrefix === 'rr' ? `R${r}` : rMatches[0]?.label || `R${r}`;
            return `<button type="button" class="pill" data-jump-col="${colPrefix}_r${r}">${escapeHtml(
              shortLabel
            )}</button>`;
          })
          .join('')}
      </div>
    `
      : '';

  return `
    <section class="panel tree-panel">
      <div class="section-bar" style="margin-bottom:8px;">
        <span class="label-row">${escapeHtml(title)}</span>
        <span style="font-size:0.74rem;color:var(--text-muted);font-weight:700;">Tap names to score</span>
      </div>
      ${jumpBarHtml}
      <div class="bracket-scroll">
        <div class="bracket-columns">
          ${rounds
            .map((r, colIdx) => {
              const rMatches = byRound.get(r);
              const prevMatches = colIdx > 0 ? byRound.get(rounds[colIdx - 1]) : null;
              const nextMatches = colIdx < rounds.length - 1 ? byRound.get(rounds[colIdx + 1]) : null;
              const hdr = rMatches[0]?.label || `Round ${r}`;
              return `
                <div class="round-col" data-col-id="${colPrefix}_r${r}">
                  <div class="round-header">${escapeHtml(hdr)}</div>
                  <div class="round-matches">
                    ${rMatches
                      .map((m, mIdx) => {
                        const inCls = connectRounds && prevMatches ? 'has-in' : '';
                        let outCls = '';
                        if (connectRounds && nextMatches) {
                          if (nextMatches.length === rMatches.length) {
                            outCls = 'has-out-straight';
                          } else if (nextMatches.length * 2 === rMatches.length) {
                            outCls = mIdx % 2 === 0 ? 'has-out-down' : 'has-out-up';
                          }
                        }
                        return `<div class="tree-node ${inCls} ${outCls}">${renderTreeCard(t, m)}</div>`;
                      })
                      .join('')}
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    </section>
  `;
}

function renderTreeCard(t, m, { compact = false } = {}) {
  const playable = isMatchPlayable(t, m);
  const complete = isMatchComplete(t, m);
  const isGp = m.bracket === 'gp';

  let displayLabel = m.label;
  if (compact && (isGp || m.bracket === 'rr')) {
    displayLabel = displayLabel.replace(/^Round \d+\s*•\s*/, '');
  }

  let status = 'TBD';
  if (m.autoBye) status = 'BYE';
  else if (complete) status = 'FINAL';
  else if (playable) {
    if (t.matchSize === 4) {
      const realCount = m.slots.filter((s) => s && !isBye(s)).length;
      const needed = m.isFinal || isGp ? Math.min(3, realCount) : Math.min(2, realCount);
      if (compact) {
        status = m.isFinal || isGp ? `1ST–${needed === 3 ? '3RD' : '2ND'}` : 'TOP 2';
      } else {
        status = m.isFinal || isGp ? `TAP 1ST–${needed === 3 ? '3RD' : '2ND'}` : 'TAP TOP 2';
      }
    } else {
      status = compact ? 'TAP' : 'TAP WINNER';
    }
  }

  let rowsHtml = '';
  if (t.matchSize === 4) {
    let realVisIdx = 0;
    const rankLabels = isGp
      ? compact
        ? ['🥇+4', '🥈+3', '🥉+2']
        : ['🥇 +4', '🥈 +3', '🥉 +2']
      : compact
      ? ['🥇1st', '🥈2nd', '🥉3rd']
      : ['🥇 1ST', '🥈 2ND', '🥉 3RD'];

    rowsHtml = m.slots
      .map((p, idx) => {
        const isEmptyOrBye = !p || isBye(p);
        const rankIdx = m.rankings.indexOf(idx);
        const isWin = isGp
          ? rankIdx !== -1
          : rankIdx === 0 || rankIdx === 1 || (m.isFinal && rankIdx === 2);
        const isDimmed = complete && rankIdx === -1 && !isGp && !isEmptyOrBye;
        const canTap = playable && !isEmptyOrBye;
        const stripeCls = canTap ? `has-stripe p${(realVisIdx % 4) + 1}` : '';
        if (!isEmptyOrBye) realVisIdx++;

        const name = p ? (isBye(p) ? 'BYE' : escapeHtml(p.name)) : 'TBD';
        let badgeHtml = '';
        if (rankIdx !== -1) {
          badgeHtml = `<span class="rank-pill r${rankIdx + 1}">${rankLabels[rankIdx]}</span>`;
        } else if (isGp && complete && !isEmptyOrBye) {
          badgeHtml = `<span class="rank-pill r4">${compact ? '4th' : '4TH +1'}</span>`;
        }

        const classes = [
          'tree-row-btn',
          stripeCls,
          isWin ? 'winner' : '',
          isDimmed ? 'dimmed' : '',
          isEmptyOrBye ? 'tbd' : '',
        ]
          .filter(Boolean)
          .join(' ');

        return `
          <button
            type="button"
            class="${classes}"
            ${canTap ? `data-tree-score-match="${m.id}" data-tree-score-slot="${idx}"` : 'disabled'}
          >
            <span class="tree-row-name">${name}</span>
            ${badgeHtml}
          </button>
        `;
      })
      .join('');
  } else {
    rowsHtml = ['a', 'b']
      .map((slot, sIdx) => {
        const p = m[slot];
        const isEmptyOrBye = !p || isBye(p);
        const isWin = m.winner === slot;
        const isDimmed = Boolean(m.winner && !isWin && !isEmptyOrBye);
        const canTap = playable && !isEmptyOrBye;
        const stripeCls = canTap ? `has-stripe p${sIdx + 1}` : '';
        const name = p ? (isBye(p) ? 'BYE' : escapeHtml(p.name)) : 'TBD';
        const badgeHtml = isWin
          ? `<span class="rank-pill win">${compact ? '✓' : '✓ WIN'}</span>`
          : '';

        const classes = [
          'tree-row-btn',
          stripeCls,
          isWin ? 'winner' : '',
          isDimmed ? 'dimmed' : '',
          isEmptyOrBye ? 'tbd' : '',
        ]
          .filter(Boolean)
          .join(' ');

        return `
          <button
            type="button"
            class="${classes}"
            ${canTap ? `data-tree-score-match="${m.id}" data-tree-score-slot="${slot}"` : 'disabled'}
          >
            <span class="tree-row-name">${name}</span>
            ${badgeHtml}
          </button>
        `;
      })
      .join('');
  }

  return `
    <div class="tree-card ${compact ? 'vtree-compact' : ''} ${m.autoBye ? 'is-bye' : ''}">
      <div class="tree-meta">
        <span>${escapeHtml(displayLabel)}</span>
        <span class="tree-meta-right">
          <span>${status}</span>
          ${
            playable
              ? `<button type="button" class="tree-focus-btn" data-tree-focus="${m.id}" title="Open in Play view" aria-label="Open ${escapeHtml(
                  m.label
                )} in Play view">🎮</button>`
              : ''
          }
        </span>
      </div>
      ${rowsHtml}
    </div>
  `;
}

render();
