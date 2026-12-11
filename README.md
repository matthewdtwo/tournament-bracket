# Tournament Bracket

A mobile-friendly, zero-dependency tournament bracket generator built for couch gaming parties (Mario Kart, Smash Bros, FIFA, etc.).

## Features

- **Tournament Formats**:
  - **Single Elimination** (with optional 3rd Place Match)
  - **Double Elimination** (Winners Bracket, Losers Bracket, and optional Grand Finals Reset)
  - **Round Robin** (live standings table + full round schedule)
- **Easy Participant Entry**: Add players one-by-one, bulk-paste a list from group chat, or load a sample Mario Kart 8 roster.
- **Move & Swap Matchups**: Reorder seeds in setup, shuffle randomly, or use **Swap Matchups** mode directly on the bracket to swap any Round 1 players (or BYEs).
- **1st, 2nd & 3rd Place Podium**: Live podium banner crowns the top finishers and lets you copy results to clipboard.
- **Mobile-First & Offline-Ready**: Big touch targets, stacked/tree view toggle, and automatic `localStorage` persistence.

## Running Locally

Because the app uses ES6 modules, serve it with any static HTTP server:

```bash
python3 -m http.server 8080
```

Then open `http://localhost:8080` in your browser (or from your phone on the same Wi-Fi).
