# Tests

- `yarn test` — unit tests (vitest): posting limit, geo / Japan detection, formatting, the area feed, the on-device outbox (with fake IndexedDB), and the worklet's input level stage.
- `yarn e2e` — a browser smoke test of the real UI (needs `yarn build && yarn start` running, and Chrome; see scripts/e2e-smoke.mjs).
- `yarn test:rules` — Firestore security rules (posting limit and record shape) against the Firebase emulator (needs Java and firebase-tools; see tests/rules/).
