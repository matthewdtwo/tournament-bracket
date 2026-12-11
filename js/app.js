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
} from './bracket-engine.js';

const STORAGE_KEY = 'party_bracket_state_v1';

const SAMPLE_ROSTER = [
  'Mario',
  'Luigi',
  'Peach',
  'Yoshi',
  'Bowser',
  'Toad',
  'DK',
  'Rosalina',
];

const appState = loadState();

function defaultState() {
  return {
    view: 'setup', // 'setup' | 'bracket'
    setup: {
      name: 'Mario Kart Party Cup',
      type: 'single', // 'single' | 'double' | 'round_robin'
      participants: [],
      options: {
        matchSize: 2, // 2 (1v1) | 4 (1v1v1v1)
        thirdPlaceMatch: true,
        grandFinalsReset: true,
        gpRounds: 3,
      },
    },
    tournament: null,
    ui: {
      theme: 'dark', // 'dark' | 'light'
      swapMode: false,
      swapSelected: null, // { matchId, slot }
      filter: 'all', // 'all' | 'wb' | 'lb' | 'gf'
      mobileStacked: true,
      showBulk: false,
    },
  };
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    const parsed = JSON.parse(raw);
    return {
      ...defaultState(),
      ...parsed,
      ui: {
        ...defaultState().ui,
        ...(parsed.ui || {}),
        swapMode: false,
        swapSelected: null,
      },
    };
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
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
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
    metaTheme.setAttribute('content', theme === 'light' ? '#f1f5f9' : '#0d1021');
  }
}

function render() {
  applyTheme();
  renderHeader();
  const main = document.getElementById('main-content');
  if (appState.view === 'bracket' && appState.tournament) {
    renderBracketView(main);
  } else {
    renderSetupView(main);
  }
}

function renderHeader() {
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
      ${isLight ? '🌙 Dark' : '☀️ Light'}
    </button>
  `;

  if (appState.view === 'bracket' && appState.tournament) {
    actions.innerHTML = `
      ${themeBtnHtml}
      <button type="button" class="btn btn-secondary btn-sm" id="btn-back-setup">⚙️ Setup</button>
      <button type="button" class="btn btn-secondary btn-sm" id="btn-print-bracket">🖨️ Print</button>
      <button type="button" class="btn btn-secondary btn-sm" id="btn-share-results">📋 Share</button>
    `;
    document.getElementById('btn-back-setup').addEventListener('click', () => {
      appState.view = 'setup';
      appState.ui.swapMode = false;
      appState.ui.swapSelected = null;
      saveState();
      render();
    });
    document.getElementById('btn-print-bracket').addEventListener('click', () => {
      window.print();
    });
    document.getElementById('btn-share-results').addEventListener('click', copyResultsSummary);
  } else if (appState.tournament) {
    actions.innerHTML = `
      ${themeBtnHtml}
      <button type="button" class="btn btn-cyan btn-sm" id="btn-resume-bracket">Resume Bracket →</button>
    `;
    document.getElementById('btn-resume-bracket').addEventListener('click', () => {
      appState.view = 'bracket';
      saveState();
      render();
    });
  } else {
    actions.innerHTML = themeBtnHtml;
  }

  document.getElementById('btn-theme-toggle')?.addEventListener('click', () => {
    appState.ui.theme = appState.ui.theme === 'light' ? 'dark' : 'light';
    saveState();
    applyTheme();
    renderHeader();
  });
}

/* ==================== SETUP VIEW ==================== */

function renderSetupView(container) {
  const { name, type, participants, options } = appState.setup;

  const formatOptions = [
    {
      id: 'grand_prix',
      emoji: '🏎️',
      title: 'Grand Prix (4-Player Points + Final)',
      desc: 'Full 4-player races every round! Earn points (4/3/2/1); Top 4 advance to the Grand Final.',
    },
    {
      id: 'single',
      emoji: '⚡',
      title: 'Single Elimination',
      desc: 'Win to advance. Fast knockout bracket with 1st, 2nd & optional 3rd place.',
    },
    {
      id: 'double',
      emoji: '🔁',
      title: 'Double Elimination',
      desc: 'Winners & Losers brackets. Takes 2 losses to be knocked out!',
    },
    {
      id: 'round_robin',
      emoji: '🏁',
      title: 'Round Robin',
      desc: 'Everyone plays everyone once. Ranked by wins for 1st, 2nd & 3rd.',
    },
  ];

  container.innerHTML = `
    <div class="setup-grid">
      <section class="card">
        <h2 class="card-title">1. Tournament Settings</h2>

        <label class="field-label" for="tournament-name">Tournament Name</label>
        <input
          id="tournament-name"
          class="input"
          type="text"
          maxlength="60"
          placeholder="e.g. Friday Mario Kart Cup"
          value="${escapeHtml(name)}"
        />

        <div style="margin-top: 14px;">
          <span class="field-label">Tournament Format</span>
          <div class="format-cards">
            ${formatOptions
              .map(
                (f) => `
              <button
                type="button"
                class="format-card ${type === f.id ? 'selected' : ''}"
                data-format="${f.id}"
              >
                <span class="format-emoji">${f.emoji}</span>
                <div>
                  <div class="format-name">${f.title}</div>
                  <div class="format-desc">${f.desc}</div>
                </div>
              </button>
            `
              )
              .join('')}
          </div>
        </div>

        ${
          type === 'grand_prix'
            ? `
          <div style="margin-top: 14px;">
            <span class="field-label">Qualifying Rounds (before Top-4 Grand Final)</span>
            <div class="segmented-row" style="grid-template-columns: repeat(4, 1fr);">
              ${[2, 3, 4, 5]
                .map(
                  (r) => `
                <button
                  type="button"
                  class="segment-btn ${(options.gpRounds || 3) === r ? 'selected' : ''}"
                  data-gp-rounds="${r}"
                >
                  ${r} Rnds
                </button>
              `
                )
                .join('')}
            </div>
          </div>
        `
            : type !== 'round_robin'
            ? `
          <div style="margin-top: 14px;">
            <span class="field-label">Players per Match</span>
            <div class="segmented-row">
              <button
                type="button"
                class="segment-btn ${(options.matchSize || 2) === 2 ? 'selected' : ''}"
                data-match-size="2"
              >
                ⚔️ 1v1 (2 Players)
              </button>
              <button
                type="button"
                class="segment-btn ${options.matchSize === 4 ? 'selected' : ''}"
                data-match-size="4"
              >
                🏎️ 1v1v1v1 (4 Players)
              </button>
            </div>
          </div>
        `
            : ''
        }

        ${
          type === 'single' && (options.matchSize || 2) === 2
            ? `
          <label class="toggle-row">
            <span>Include 3rd Place Match (4+ players)</span>
            <input type="checkbox" id="opt-third-place" ${options.thirdPlaceMatch ? 'checked' : ''} />
          </label>
        `
            : ''
        }

        ${
          type === 'double' && (options.matchSize || 2) === 2
            ? `
          <label class="toggle-row">
            <span>Grand Finals Reset (if Losers champ wins GF1)</span>
            <input type="checkbox" id="opt-gf-reset" ${options.grandFinalsReset ? 'checked' : ''} />
          </label>
        `
            : ''
        }
      </section>

      <section class="card">
        <h2 class="card-title">
          <span>2. Participants (${participants.length})</span>
          <button type="button" class="btn btn-ghost btn-sm" id="btn-shuffle">🔀 Shuffle</button>
        </h2>

        <form id="add-participant-form" class="add-row">
          <input
            id="participant-input"
            class="input"
            type="text"
            maxlength="32"
            placeholder="Enter player name..."
            autocomplete="off"
          />
          <button type="submit" class="btn btn-secondary">+ Add</button>
        </form>

        <div class="quick-actions">
          <button type="button" class="btn btn-secondary btn-sm" id="btn-toggle-bulk">
            ${appState.ui.showBulk ? 'Hide Bulk Paste' : '📋 Bulk Paste'}
          </button>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-sample-roster">
            🏎️ Mario Kart 8
          </button>
          <button type="button" class="btn btn-ghost btn-sm" id="btn-clear-players">
            Clear All
          </button>
        </div>

        ${
          appState.ui.showBulk
            ? `
          <div class="bulk-box">
            <label class="field-label" for="bulk-textarea">Paste names (one per line or comma-separated)</label>
            <textarea id="bulk-textarea" class="input" placeholder="Mario, Luigi, Peach, Toad..."></textarea>
            <div style="margin-top: 8px; display: flex; justify-content: flex-end; gap: 8px;">
              <button type="button" class="btn btn-primary btn-sm" id="btn-apply-bulk">Add Names</button>
            </div>
          </div>
        `
            : ''
        }

        ${
          participants.length === 0
            ? `<p class="empty-hint">Add at least 2 players to start your tournament.</p>`
            : `
          <ul class="participant-list">
            ${participants
              .map(
                (p, idx) => `
              <li class="participant-item">
                <span class="seed-badge">#${idx + 1}</span>
                <span class="participant-name">${escapeHtml(p.name)}</span>
                <button
                  type="button"
                  class="btn-icon"
                  data-move-up="${idx}"
                  title="Move up"
                  aria-label="Move ${escapeHtml(p.name)} up"
                  ${idx === 0 ? 'disabled style="opacity:0.35"' : ''}
                >↑</button>
                <button
                  type="button"
                  class="btn-icon"
                  data-move-down="${idx}"
                  title="Move down"
                  aria-label="Move ${escapeHtml(p.name)} down"
                  ${idx === participants.length - 1 ? 'disabled style="opacity:0.35"' : ''}
                >↓</button>
                <button
                  type="button"
                  class="btn-icon"
                  data-remove-player="${idx}"
                  title="Remove"
                  aria-label="Remove ${escapeHtml(p.name)}"
                >✕</button>
              </li>
            `
              )
              .join('')}
          </ul>
        `
        }

        <div class="setup-footer">
          <button
            type="button"
            id="btn-generate"
            class="btn btn-primary"
            ${participants.length < 2 ? 'disabled' : ''}
          >
            🚀 Generate ${
              type === 'grand_prix'
                ? 'Grand Prix'
                : type === 'single'
                ? 'Single Elim'
                : type === 'double'
                ? 'Double Elim'
                : 'Round Robin'
            } (${participants.length} Players)
          </button>
        </div>
      </section>
    </div>
  `;

  // Bind Setup Events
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

  container.querySelectorAll('[data-match-size]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.setup.options.matchSize = Number(btn.dataset.matchSize);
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

  const optThird = document.getElementById('opt-third-place');
  if (optThird) {
    optThird.addEventListener('change', (e) => {
      appState.setup.options.thirdPlaceMatch = e.target.checked;
      saveState();
    });
  }

  const optReset = document.getElementById('opt-gf-reset');
  if (optReset) {
    optReset.addEventListener('change', (e) => {
      appState.setup.options.grandFinalsReset = e.target.checked;
      saveState();
    });
  }

  document.getElementById('add-participant-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = document.getElementById('participant-input');
    const val = input.value.trim();
    if (!val) return;
    addParticipants([val]);
    input.value = '';
    render();
    document.getElementById('participant-input')?.focus();
  });

  document.getElementById('btn-toggle-bulk').addEventListener('click', () => {
    appState.ui.showBulk = !appState.ui.showBulk;
    render();
  });

  const applyBulk = document.getElementById('btn-apply-bulk');
  if (applyBulk) {
    applyBulk.addEventListener('click', () => {
      const text = document.getElementById('bulk-textarea').value;
      const names = text
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (names.length > 0) {
        addParticipants(names);
        appState.ui.showBulk = false;
        showToast(`Added ${names.length} player${names.length > 1 ? 's' : ''}`);
        render();
      }
    });
  }

  document.getElementById('btn-sample-roster').addEventListener('click', () => {
    appState.setup.participants = SAMPLE_ROSTER.map((n, i) => ({
      id: `p_${Date.now()}_${i}`,
      name: n,
    }));
    saveState();
    showToast('Loaded Mario Kart 8 roster');
    render();
  });

  document.getElementById('btn-clear-players').addEventListener('click', () => {
    appState.setup.participants = [];
    saveState();
    render();
  });

  document.getElementById('btn-shuffle').addEventListener('click', () => {
    const arr = appState.setup.participants;
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    saveState();
    showToast('Shuffled player order');
    render();
  });

  container.querySelectorAll('[data-move-up]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.moveUp);
      if (idx <= 0) return;
      const arr = appState.setup.participants;
      [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
      saveState();
      render();
    });
  });

  container.querySelectorAll('[data-move-down]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.moveDown);
      const arr = appState.setup.participants;
      if (idx >= arr.length - 1) return;
      [arr[idx], arr[idx + 1]] = [arr[idx + 1], arr[idx]];
      saveState();
      render();
    });
  });

  container.querySelectorAll('[data-remove-player]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.removePlayer);
      appState.setup.participants.splice(idx, 1);
      saveState();
      render();
    });
  });

  document.getElementById('btn-generate').addEventListener('click', () => {
    if (appState.setup.participants.length < 2) return;
    appState.tournament = createTournament({
      name: appState.setup.name,
      type: appState.setup.type,
      participants: appState.setup.participants,
      options: appState.setup.options,
    });
    appState.view = 'bracket';
    appState.ui.swapMode = false;
    appState.ui.swapSelected = null;
    appState.ui.filter = 'all';
    saveState();
    render();
  });
}

function addParticipants(names) {
  const base = Date.now();
  names.forEach((name, idx) => {
    appState.setup.participants.push({
      id: `p_${base}_${Math.random().toString(36).slice(2, 6)}_${idx}`,
      name,
    });
  });
  saveState();
}

/* ==================== BRACKET VIEW ==================== */

function renderBracketView(container) {
  const t = appState.tournament;
  const podium = getPodium(t);
  const formatLabel =
    t.type === 'grand_prix'
      ? 'Grand Prix'
      : t.type === 'single'
      ? 'Single Elimination'
      : t.type === 'double'
      ? 'Double Elimination'
      : 'Round Robin';

  const podiumHtml = renderPodiumBanner(t, podium, formatLabel);

  const toolbarHtml = `
    <div class="bracket-toolbar">
      <div class="pill-group" role="tablist">
        ${
          t.type === 'double'
            ? `
          <button class="pill ${appState.ui.filter === 'all' ? 'active' : ''}" data-filter="all">All</button>
          <button class="pill ${appState.ui.filter === 'wb' ? 'active' : ''}" data-filter="wb">Winners</button>
          <button class="pill ${appState.ui.filter === 'lb' ? 'active' : ''}" data-filter="lb">Losers</button>
          <button class="pill ${appState.ui.filter === 'gf' ? 'active' : ''}" data-filter="gf">Grand Finals</button>
        `
            : ''
        }
      </div>

      <div style="display: flex; gap: 8px; flex-wrap: wrap;">
        <button
          type="button"
          id="btn-swap-mode"
          class="btn btn-cyan btn-sm ${appState.ui.swapMode ? 'active' : ''}"
        >
          ⇄ ${appState.ui.swapMode ? 'Done Swapping' : 'Swap Matchups'}
        </button>
        ${
          t.type !== 'round_robin' && t.type !== 'grand_prix'
            ? `
          <button type="button" id="btn-layout-toggle" class="btn btn-secondary btn-sm">
            ${appState.ui.mobileStacked ? '↔ Tree View' : '☰ Stacked View'}
          </button>
        `
            : ''
        }
        <button type="button" id="btn-reset-scores" class="btn btn-ghost btn-sm">↺ Reset</button>
      </div>
    </div>

    ${
      appState.ui.swapMode
        ? `
      <div class="swap-banner">
        <span>
          <strong>Swap Mode:</strong>
          ${
            appState.ui.swapSelected
              ? 'Now tap a second Round 1 slot (or BYE) to swap.'
              : 'Tap any unplayed Round 1 player (or BYE) to move them.'
          }
        </span>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-exit-swap">Done</button>
      </div>
    `
        : ''
    }
  `;

  let bodyHtml = '';
  if (t.type === 'grand_prix') {
    bodyHtml = renderGrandPrixBody(t);
  } else if (t.type === 'round_robin') {
    bodyHtml = renderRoundRobinBody(t);
  } else {
    bodyHtml = renderEliminationBody(t);
  }

  container.innerHTML = podiumHtml + toolbarHtml + bodyHtml;
  bindBracketEvents();
}

function renderPodiumBanner(t, podium, formatLabel) {
  const showThird =
    t.matchSize === 4
      ? t.participants.length >= 3
      : t.type === 'double'
      ? t.participants.length >= 3
      : t.type === 'single'
      ? t.meta.hasThirdPlace
      : t.participants.length >= 3;
  const modeTag = t.matchSize === 4 ? ' • 1v1v1v1' : '';

  return `
    <section class="podium-banner">
      <div class="podium-header">
        <h2 class="podium-title">
          <span>${podium.isComplete ? '🎉' : '🏆'}</span>
          <span>${escapeHtml(t.name)}</span>
        </h2>
        <span class="pill" style="cursor:default;">${formatLabel}${modeTag} • ${t.participants.length} Players</span>
      </div>
      <div class="podium-grid">
        <div class="podium-place first">
          <span class="medal">🥇</span>
          <div>
            <div class="place-label">1st Place</div>
            <div class="place-name">${podium.first ? escapeHtml(podium.first.name) : 'TBD'}</div>
          </div>
        </div>
        <div class="podium-place second">
          <span class="medal">🥈</span>
          <div>
            <div class="place-label">2nd Place</div>
            <div class="place-name">${podium.second ? escapeHtml(podium.second.name) : 'TBD'}</div>
          </div>
        </div>
        ${
          showThird
            ? `
          <div class="podium-place third">
            <span class="medal">🥉</span>
            <div>
              <div class="place-label">3rd Place</div>
              <div class="place-name">${podium.third ? escapeHtml(podium.third.name) : 'TBD'}</div>
            </div>
          </div>
        `
            : ''
        }
      </div>
    </section>
  `;
}

function renderEliminationBody(t) {
  const filter = appState.ui.filter;
  const stackedClass = appState.ui.mobileStacked ? 'compact-vertical' : '';
  let html = '';

  const wbMatches = t.matches.filter((m) => m.bracket === 'wb');
  const lbMatches = t.matches.filter((m) => m.bracket === 'lb');
  const gfMatches = t.matches.filter((m) => m.bracket === 'gf');
  const thirdMatches = t.matches.filter((m) => m.bracket === 'third');

  if (filter === 'all' || filter === 'wb') {
    html += renderBracketColumns(
      t.type === 'double' ? 'Winners Bracket' : 'Main Bracket',
      wbMatches,
      stackedClass,
      t
    );
  }

  if (thirdMatches.length > 0 && (filter === 'all' || filter === 'wb')) {
    html += `
      <section class="bracket-section">
        <h3 class="section-heading">🥉 3rd Place Match</h3>
        <div style="max-width: 300px;">
          ${thirdMatches.map((m) => renderMatchCard(t, m)).join('')}
        </div>
      </section>
    `;
  }

  if (lbMatches.length > 0 && (filter === 'all' || filter === 'lb')) {
    html += renderBracketColumns('Losers Bracket', lbMatches, stackedClass, t);
  }

  if (gfMatches.length > 0 && (filter === 'all' || filter === 'gf')) {
    const activeGf = gfMatches.filter((m) => m.id === 'gf_m1' || (m.a && m.b));
    html += `
      <section class="bracket-section">
        <h3 class="section-heading">👑 Grand Finals</h3>
        <div class="bracket-scroll">
          <div class="bracket-columns ${stackedClass}">
            ${activeGf
              .map(
                (m) => `
              <div class="round-col">
                <div class="round-header">${escapeHtml(m.label)}</div>
                <div class="round-matches">${renderMatchCard(t, m)}</div>
              </div>
            `
              )
              .join('')}
          </div>
        </div>
      </section>
    `;
  }

  return html;
}

function renderBracketColumns(heading, matches, stackedClass, tournament) {
  const byRound = new Map();
  for (const m of matches) {
    if (!byRound.has(m.round)) byRound.set(m.round, []);
    byRound.get(m.round).push(m);
  }

  const rounds = Array.from(byRound.keys()).sort((a, b) => a - b);

  return `
    <section class="bracket-section">
      <h3 class="section-heading">${heading}</h3>
      <div class="bracket-scroll">
        <div class="bracket-columns ${stackedClass}">
          ${rounds
            .map((r) => {
              const rMatches = byRound.get(r);
              const title = rMatches[0]?.label || `Round ${r}`;
              return `
                <div class="round-col">
                  <div class="round-header">${escapeHtml(title)}</div>
                  <div class="round-matches">
                    ${rMatches.map((m) => renderMatchCard(tournament, m)).join('')}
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

function renderRoundRobinBody(t) {
  const standings = getRoundRobinStandings(t);
  const byRound = new Map();
  for (const m of t.matches) {
    if (!byRound.has(m.round)) byRound.set(m.round, []);
    byRound.get(m.round).push(m);
  }
  const rounds = Array.from(byRound.keys()).sort((a, b) => a - b);

  return `
    <div class="setup-grid">
      <section class="card">
        <h3 class="card-title">📊 Standings</h3>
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
                <td class="num">${row.wins}</td>
                <td class="num">${row.losses}</td>
                <td class="num">${row.played}</td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
      </section>

      <section class="card">
        <h3 class="card-title">🎮 Match Schedule</h3>
        <div style="display: flex; flex-direction: column; gap: 14px;">
          ${rounds
            .map(
              (r) => `
            <div>
              <div class="round-header" style="margin-bottom: 8px;">Round ${r}</div>
              <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px;">
                ${byRound
                  .get(r)
                  .map((m) => renderMatchCard(t, m))
                  .join('')}
              </div>
            </div>
          `
            )
            .join('')}
        </div>
      </section>
    </div>
  `;
}

function renderGrandPrixBody(t) {
  const standings = getGrandPrixStandings(t);
  const gpMatches = t.matches.filter((m) => m.bracket === 'gp');
  const gfMatch = t.matches.find((m) => m.bracket === 'gf');

  const byRound = new Map();
  for (const m of gpMatches) {
    if (!byRound.has(m.round)) byRound.set(m.round, []);
    byRound.get(m.round).push(m);
  }
  const rounds = Array.from(byRound.keys()).sort((a, b) => a - b);

  return `
    <div class="setup-grid">
      <section class="card">
        <h3 class="card-title">
          <span>📊 Points Standings</span>
          <span style="font-size:0.75rem;color:var(--text-muted);font-weight:600;">Top 4 → Grand Final</span>
        </h3>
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
              <tr style="${row.rank <= 4 ? 'background: rgba(52, 211, 153, 0.08);' : ''}">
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

      <section class="card">
        ${
          gfMatch
            ? `
          <div style="margin-bottom: 16px;">
            <h3 class="card-title">👑 Grand Final (Top 4)</h3>
            ${renderPodMatchCard(t, gfMatch)}
          </div>
        `
            : ''
        }

        <h3 class="card-title">🏎️ Qualifying Races (4/3/2/1 pts)</h3>
        <div style="display: flex; flex-direction: column; gap: 14px;">
          ${rounds
            .map((r) => {
              const sitOuts = t.meta.sitOutByRound?.[r] || [];
              return `
                <div>
                  <div class="round-header" style="margin-bottom: 8px;">
                    Round ${r}${sitOuts.length > 0 ? ` • Sitting out: ${escapeHtml(sitOuts.join(', '))}` : ''}
                  </div>
                  <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px;">
                    ${byRound
                      .get(r)
                      .map((m) => renderMatchCard(t, m))
                      .join('')}
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      </section>
    </div>
  `;
}

function renderMatchCard(t, m) {
  if (t.matchSize === 4) {
    return renderPodMatchCard(t, m);
  }
  const isFinal = m.bracket === 'gf' || (t.type === 'single' && m.bracket === 'wb' && m.round === t.meta.wbRounds);
  const swappable = appState.ui.swapMode && canSwapSlot(t, m.id);
  const hasBye = isBye(m.a) || isBye(m.b);

  return `
    <div class="match-card ${hasBye ? 'is-bye' : ''} ${isFinal ? 'is-final' : ''}">
      <div class="match-meta">
        <span>${escapeHtml(m.label)}</span>
        <span>${m.autoBye ? 'AUTO BYE' : m.winner ? 'FINAL' : 'TAP WINNER'}</span>
      </div>
      ${renderSlotButton(m, 'a', swappable)}
      ${renderSlotButton(m, 'b', swappable)}
    </div>
  `;
}

function renderPodMatchCard(t, m) {
  const swappable = appState.ui.swapMode && canSwapSlot(t, m.id);
  const realCount = m.slots.filter((s) => s && !isBye(s)).length;
  const isGp = m.bracket === 'gp';
  const needed = m.isFinal || isGp ? Math.min(3, realCount) : Math.min(2, realCount);
  const allPopulated = m.slots.every((s) => s !== null);
  const isDone = allPopulated && m.rankings.length >= needed;
  const statusText = m.autoBye
    ? 'AUTO BYE'
    : isDone
    ? 'FINAL'
    : !allPopulated
    ? 'WAITING'
    : m.isFinal || isGp
    ? `TAP 1ST–${needed === 3 ? '3RD' : '2ND'}`
    : 'TAP TOP 2';

  return `
    <div class="match-card ${m.autoBye ? 'is-bye' : ''} ${m.isFinal ? 'is-final' : ''}">
      <div class="match-meta">
        <span>${escapeHtml(m.label)}</span>
        <span>${statusText}</span>
      </div>
      ${m.slots.map((_, idx) => renderPodSlotButton(m, idx, swappable, isDone, allPopulated)).join('')}
    </div>
  `;
}

function renderPodSlotButton(m, idx, swappable, isDone, allPopulated) {
  const p = m.slots[idx];
  const isGp = m.bracket === 'gp';
  const rankPos = m.rankings.indexOf(idx); // 0 -> 1st, 1 -> 2nd, 2 -> 3rd, -1 -> unranked
  const isAdvancing = isGp ? rankPos !== -1 : rankPos === 0 || rankPos === 1;
  const isDropped = isDone && rankPos === -1 && !isGp;
  const isSelected =
    appState.ui.swapSelected &&
    appState.ui.swapSelected.matchId === m.id &&
    String(appState.ui.swapSelected.slot) === String(idx);

  const playable = !appState.ui.swapMode && !m.autoBye && allPopulated && p && !isBye(p);
  const disabled = !playable && !swappable;

  const classes = [
    'slot-btn',
    isAdvancing ? 'winner' : '',
    isDropped ? 'loser' : '',
    swappable ? 'swappable' : '',
    isSelected ? 'swap-selected' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const seedText = p && !isBye(p) && p.seed ? `#${p.seed}` : '';
  const nameText = p ? (isBye(p) ? 'BYE' : escapeHtml(p.name)) : 'TBD';

  const rankLabels = isGp ? ['🥇 +4', '🥈 +3', '🥉 +2'] : ['🥇 1ST', '🥈 2ND', '🥉 3RD'];
  const badgeHtml = swappable
    ? `<span class="slot-badge" style="color:var(--cyan);">${isSelected ? 'SELECTED' : '⇄'}</span>`
    : rankPos !== -1
    ? `<span class="rank-pill r${rankPos + 1}">${rankLabels[rankPos]}</span>`
    : isGp && isDone && p && !isBye(p)
    ? `<span class="rank-pill" style="opacity:0.7;">4TH +1</span>`
    : '';

  return `
    <button
      type="button"
      class="${classes}"
      data-match-id="${m.id}"
      data-slot="${idx}"
      ${disabled ? 'disabled' : ''}
    >
      <span class="slot-left">
        <span class="slot-seed">${seedText}</span>
        <span class="slot-name ${!p || isBye(p) ? 'tbd' : ''}">${nameText}</span>
      </span>
      ${badgeHtml}
    </button>
  `;
}

function renderSlotButton(m, slot, swappable) {
  const p = m[slot];
  const isWinner = m.winner === slot;
  const isLoser = m.winner && m.winner !== slot;
  const isSelected =
    appState.ui.swapSelected &&
    appState.ui.swapSelected.matchId === m.id &&
    appState.ui.swapSelected.slot === slot;

  const playable = !appState.ui.swapMode && !m.autoBye && m.a && m.b && !isBye(m.a) && !isBye(m.b);
  const disabled = !playable && !swappable;

  const classes = [
    'slot-btn',
    isWinner ? 'winner' : '',
    isLoser ? 'loser' : '',
    swappable ? 'swappable' : '',
    isSelected ? 'swap-selected' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const seedText = p && !isBye(p) && p.seed ? `#${p.seed}` : '';
  const nameText = p ? (isBye(p) ? 'BYE' : escapeHtml(p.name)) : 'TBD';

  return `
    <button
      type="button"
      class="${classes}"
      data-match-id="${m.id}"
      data-slot="${slot}"
      ${disabled ? 'disabled' : ''}
    >
      <span class="slot-left">
        <span class="slot-seed">${seedText}</span>
        <span class="slot-name ${!p || isBye(p) ? 'tbd' : ''}">${nameText}</span>
      </span>
      ${
        swappable
          ? `<span class="slot-badge" style="color:var(--cyan);">${isSelected ? 'SELECTED' : '⇄'}</span>`
          : isWinner
          ? `<span class="slot-badge">${m.autoBye ? 'ADV' : '✓ WIN'}</span>`
          : ''
      }
    </button>
  `;
}

function bindBracketEvents() {
  const main = document.getElementById('main-content');

  main.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.ui.filter = btn.dataset.filter;
      saveState();
      render();
    });
  });

  const toggleSwap = () => {
    appState.ui.swapMode = !appState.ui.swapMode;
    appState.ui.swapSelected = null;
    render();
  };

  document.getElementById('btn-swap-mode')?.addEventListener('click', toggleSwap);
  document.getElementById('btn-exit-swap')?.addEventListener('click', toggleSwap);

  document.getElementById('btn-layout-toggle')?.addEventListener('click', () => {
    appState.ui.mobileStacked = !appState.ui.mobileStacked;
    saveState();
    render();
  });

  document.getElementById('btn-reset-scores')?.addEventListener('click', () => {
    if (!confirm('Reset all match results? Your participants and matchups will be kept.')) return;
    const t = appState.tournament;
    for (const m of t.matches) {
      if (!m.autoBye) {
        if (t.matchSize === 4) m.rankings = [];
        else m.winner = null;
      }
    }
    propagateAll(t);
    appState.ui.swapMode = false;
    appState.ui.swapSelected = null;
    saveState();
    showToast('Scores reset');
    render();
  });

  main.querySelectorAll('.slot-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const matchId = btn.dataset.matchId;
      const slot = btn.dataset.slot;
      const t = appState.tournament;

      if (appState.ui.swapMode) {
        if (!canSwapSlot(t, matchId)) return;
        const prev = appState.ui.swapSelected;
        if (!prev) {
          appState.ui.swapSelected = { matchId, slot };
          render();
          return;
        }
        if (prev.matchId === matchId && prev.slot === slot) {
          appState.ui.swapSelected = null;
          render();
          return;
        }
        const ok = swapSlots(t, prev.matchId, prev.slot, matchId, slot);
        appState.ui.swapSelected = null;
        if (ok) {
          saveState();
          showToast('Matchup swapped!');
        }
        render();
        return;
      }

      if (setMatchWinner(t, matchId, slot)) {
        saveState();
        render();
      }
    });
  });
}

async function copyResultsSummary() {
  const t = appState.tournament;
  if (!t) return;
  const podium = getPodium(t);
  const lines = [
    `🏆 ${t.name}`,
    `🥇 1st: ${podium.first ? podium.first.name : 'TBD'}`,
    `🥈 2nd: ${podium.second ? podium.second.name : 'TBD'}`,
  ];
  if (podium.third) {
    lines.push(`🥉 3rd: ${podium.third.name}`);
  }
  const text = lines.join('\n');
  try {
    await navigator.clipboard.writeText(text);
    showToast('Results copied to clipboard!');
  } catch {
    showToast('Could not copy automatically');
  }
}

render();
