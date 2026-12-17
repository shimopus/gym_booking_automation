# Coding Standards

Review guidelines for changes in this repository (mechanical secret/PII pattern checks run automatically via `npm run lint` and `.githooks/pre-commit`).

## Synthetic Data & Privacy

- **Defaults, UI placeholders, and test fixtures use synthetic data:** Use clearly dummy values (`555-01xx`, `example.com`, `-1001111111111`, `-1002222222222`, `-1001234567890`, `Main Group`, `org_handle`). Keep live group chats, real payment details, and real Organizers in Firestore `v2Settings/app`, never in source defaults or tests.
- **Single source of truth for allowlisted emails:** Import `ALLOWLISTED_EMAILS` in test helpers and tests instead of repeating literal allowlisted email strings.

## Domain & Architecture

- **Domain vocabulary:** Use the canonical terms in `GLOSSARY.md` (`Session`, `Court Price`, `Fallback Option`, `Poll Stage`, `Roster`, `Lineup`, `Payment Summary`, `Player`, `Central Player Directory`, `Organizer`) and avoid the listed synonyms.
- **ADR boundaries:** Respect existing architectural decisions in `docs/adr/` — including keeping `src/` Legacy → `src/v2/` reads strictly one-way so Legacy can be retired cleanly per ADR-0003.
