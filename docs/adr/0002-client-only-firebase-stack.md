---
status: accepted (collection layout superseded by ADR-0003)
---

# Client-Only SPA on Existing Firebase Project with Schema Continuity

The rewrite stays a client-only React + TypeScript + Vite + Tailwind SPA backed by the existing Firebase project (Google Auth + Cloud Firestore) with no custom backend server, keeping `rawUpdates` and `settings/telegram` shared with the legacy app while using clean `v2` collections for rewrite data during side-by-side rollout. *(See [ADR 0003](./0003-side-by-side-rewrite-coexistence.md) for the updated collection layout, Legacy ↔ New switcher, and fallback bridge.)*

## Context

This app is a private tool for two allowlisted organizers (`shimopus@gmail.com`, `oulmacheva.a@gmail.com`) and already has a configured Firebase project (`firebase-applet-config.json`), Google Sign-In setup, and live Firestore data. Running a dedicated backend server would add hosting, secret management, and operational overhead disproportionate to a two-user tool.

## Key Constraints

- **Stack:** React, TypeScript, Vite, Tailwind CSS, and Firebase client SDK (Auth + Firestore). Drop unused legacy server/AI dependencies (`express`, `better-sqlite3`, `@google/genai`, etc.).
- **Access Control:** Update `firestore.rules` to allowlist both verified Google accounts (`shimopus@gmail.com`, `oulmacheva.a@gmail.com`) for `polls`, `rawUpdates`, `settings`, and the new `players` collection.
- **Backward-Compatible Firestore Collections:**
  - `settings/telegram`: Preserve `tgBotToken`, `tgChatId`, `defaultHourlyPrice`, and `lastUpdateId`; treat new settings (saved chats, court list, payment instructions, organizer handles) as optional with sensible defaults.
  - `polls/{pollId}`: Preserve existing fields (`id`, `messageId`, `question`, `options`, `createdAt`, `isStopped`, `voterAnswers`, `optionVoterOrder`, `sentSummaries`, `sentLineups`); treat new fields (`archived`, excluded options/players) as optional so older poll documents render cleanly.
  - `rawUpdates/{updateId}`: Keep unchanged per [ADR 0001](./0001-telegram-poll-synchronization.md).
  - `players/{playerId}`: New collection for the Central Player Directory, populated automatically from votes and manual entries.

## Considered Options

- **Introduce a backend server / Cloud Functions for Telegram API proxy and webhooks (Deferred):** Keeps the bot token off the client and removes Telegram's 24-hour polling window, but adds deployment and maintenance overhead not justified right now. Because `rawUpdates` is already event-sourced, ingestion can move to a webhook later without redesigning the frontend.
- **Start with a clean-slate database or breaking schema (Rejected):** Would disrupt live polls and require one-off data migration for no practical gain.

## Consequences

- The Telegram bot token is fetched into the browser session of allowlisted organizers; this is acceptable given the strict hardcoded 2-user allowlist in `firestore.rules`.
- New UI and domain logic must gracefully default missing optional fields on pre-existing Firestore documents.
- Removing the legacy server packages keeps builds, installs, and deployment strictly static-frontend simple.
