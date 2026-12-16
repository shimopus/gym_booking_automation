---
status: accepted
---

# Side-by-Side Rewrite Coexistence with Clean `v2` Collections and Shared `rawUpdates`

The rewrite launches alongside the existing legacy app in the same GitHub Pages deployment behind a lazy-loaded floating bottom-right switcher pill (defaulting to Legacy initially), storing rewrite data in clean `v2Polls`, `v2Players`, and `v2Settings` collections while **sharing `rawUpdates` and `settings/telegram` (`tgBotToken`, `lastUpdateId`)** with Legacy and bridging polls through a removable `legacyBridge` module.

## Context

We want pristine, strict schemas for the rewrite (no legacy `price2h`, numeric `chatId`, `deletedPolls` collection, or historical data migration) while guaranteeing that if a poll published in the New app hits a bug mid-week, organizers can flip immediately back to Legacy without losing votes or payment state—and can also take over an active poll started in Legacy to finalize it in the New app.

Because Telegram's `getUpdates` API is a single destructive queue per Bot Token ([ADR 0001](./0001-telegram-poll-synchronization.md)), two apps sharing the same bot **cannot** maintain independent `rawUpdates` or `lastUpdateId` offsets without silently consuming and destroying each other's `poll_answer` events.

## Decision

1. **Lazy-loaded dual mount (`src/legacy/` + `src/v2/`):** Only one app mounts in a browser tab at a time (switched via a floating bottom-right pill layered below modals, persisted in `localStorage`, and overridable with `?app=legacy` / `?app=new`), preventing concurrent `getUpdates` loops within the same tab. Legacy is the initial default until the rewrite is validated live.
2. **Shared Telegram sync boundary:** Both apps read/write `rawUpdates/{update_id}` and `settings/telegram` (`tgBotToken`, monotonic `Math.max` `lastUpdateId`).
3. **Clean rewrite collections:** The New app owns `v2Polls`, `v2Players` (populated organically with no legacy backfill), and `v2Settings`. `firestore.rules` allowlists both organizers (`shimopus@gmail.com`, `oulmacheva.a@gmail.com`) across both legacy and `v2` collections.
4. **Removable two-direction `legacyBridge`:**
   - **New → Legacy fallback (automatic):** Mirrors New polls into legacy `polls/{pollId}` on **Create**, **Stop**, and **Publish** so switching to Legacy at any stage (`Live`, `Stopped`, or `Finalized`) shows the poll immediately with votes or payment tracking intact.
   - **Legacy → New import (explicit):** Surfaces an *Import from Legacy* action whenever legacy `polls` contains `Live` or `Stopped` (unpublished) polls not yet in `v2Polls` (confirming target `chatId` defaulted from `settings/telegram.tgChatId`, mapping `price2h` → `courtPrice`, recognizing `"Can't make it ❌"` as a Fallback Option, and normalizing legacy fake timestamp manual IDs).

## Considered Options

- **Share legacy `polls` directly via a translation codec (Rejected):** Gives full two-way sync and brings old polls over, but locks Firestore documents into legacy field names (`price2h`, `sentSummaries`) indefinitely.
- **Pure isolated `v2` collections with no mirror, relying on Legacy's "Restore from Telegram Link" (Rejected):** Legacy's restore only recovers votes while a poll is still `Live`; on an already-`Stopped` poll it saves empty `voterAnswers: {}`, and it cannot recover a `Finalized` Payment Summary.

## Consequences

- Fallback to Legacy is **one-way after handoff**: once an organizer falls back to Legacy and makes edits there, those Legacy edits do not flow back into `v2Polls`; finish that poll in Legacy.
- Already-`Finalized` Legacy polls stay in Legacy for payment tracking rather than being imported (avoiding legacy raw HTML parsing in the rewrite).
- Once the New app is proven in production, retiring Legacy is a single clean removal of `src/legacy/` and `legacyBridge` with zero schema migration or leftover legacy fields in `v2Polls`, `v2Players`, or `v2Settings`.
