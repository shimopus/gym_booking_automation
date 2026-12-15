---
status: accepted
---

# Event-Sourced Telegram Poll Synchronization via Append-Only Raw Updates

Because Telegram's Bot API offers no way to query poll voters retroactively and permanently discards `poll_answer` events once acknowledged by `getUpdates`, the app stores every incoming update verbatim in an append-only Firestore `rawUpdates` collection keyed by `update_id` before advancing the shared `lastUpdateId` offset. While a poll is open, voter rosters and counts are projected client-side from `rawUpdates`; once the poll is stopped, the projected `voterAnswers` are snapshotted onto `polls/{pollId}` so organizers can make manual roster edits safely.

## Context

Synchronizing non-anonymous Telegram polls from a client-only web app (with no backend server) used by multiple allowlisted organizers hits four non-obvious constraints:

1. **No retroactive voter API:** Telegram's `Poll` object only exposes aggregate `voter_count` per option, never *who* voted. Voter identities and voting order arrive exclusively as transient `poll_answer` updates.
2. **Destructive offset consumption:** Calling `getUpdates?offset=N+1` permanently acknowledges all updates `<= N`. If a client fetches updates and loses or overwrites them before persisting, those votes are gone forever.
3. **Split update payloads:** `poll` updates carry aggregate counts and `is_closed` status without voter details; `poll_answer` updates carry `user` metadata and the voter's complete current `option_ids` array (`[]` indicates retraction) without aggregate counts.
4. **Multi-organizer / multi-tab concurrency:** Two organizers (or two open browser tabs) poll the same bot token and share the same Firestore documents.

## How Synchronization Works

1. **Paginated polling (`getUpdates`):** Triggered every 30s, on tab visibility change, when entering the polls view, and manually via **Refresh Results**. Requests `limit=100` with `allowed_updates=["poll","poll_answer"]` starting at `settings/telegram.lastUpdateId + 1`.
2. **Idempotent event persistence first:** Every returned update is written to `rawUpdates/{update_id}` tagged with `pollId`. Only *after* all updates in the batch are persisted is `max(update_id)` written to `settings/telegram.lastUpdateId`.
3. **Client-side projection for open polls (`!isStopped`):** The client subscribes to `rawUpdates` where `pollId == poll.id`, sorts ascending by `update_id` (Telegram's globally monotonic sequence), and replays every `poll_answer` in memory to compute `voterAnswers`, per-option `voter_count`, and `totalVoterCount`. Computed counts are stripped before saving `polls/{pollId}`.
4. **Snapshot & freeze on stop (`isStopped: true`):** When an organizer stops the poll (via `stopPoll`) or a `poll.is_closed` update arrives, the app runs a final `getUpdates` refresh, queries all `rawUpdates` for `pollId`, replays them into `finalVoterAnswers`, and writes `isStopped: true` + `voterAnswers` to `polls/{pollId}`. The live `rawUpdates` listener for that poll detaches, and `polls/{pollId}` becomes the editable source of truth for roster adjustments.

## Considered Options

- **Fold `poll_answer` directly into `polls/{pollId}.voterAnswers` on each poll cycle (Rejected):** With two organizers or multiple tabs polling concurrently, a full-document `setDoc` using stale React state silently overwrites votes fetched by another session—and because `lastUpdateId` already advanced on Telegram, those overwritten votes cannot be recovered.
- **Server-side Telegram webhook (e.g., Cloud Function) writing to Firestore (Deferred):** Eliminates browser polling, 24-hour inactivity loss, and `getUpdates` concurrency conflicts, at the cost of deploying and maintaining backend infrastructure and webhook secrets. Importantly, keeping the `rawUpdates` collection schema makes migrating ingestion to a webhook later a drop-in swap with zero frontend projection changes.
- **Append-only `rawUpdates` + client-side projection + freeze-on-stop (Chosen):** Requires zero backend hosting, makes concurrent writes of the same `update_id` idempotent, preserves full voting history for deterministic replay/bug fixes, and creates a clean ownership boundary between live Telegram state and post-stop organizer edits.

## Consequences

- **24-hour polling window:** Telegram retains uncollected updates for ~24 hours. If no organizer opens the app for more than 24 hours while a poll is open, missed `poll_answer` updates are permanently lost.
- **Simultaneous `getUpdates` races:** Two clients polling at the exact same moment can receive Telegram `409 Conflict` errors or fetch overlapping batches. Keying `rawUpdates` by `update_id` prevents data loss, and `lastUpdateId` updates should be strictly monotonic (`Math.max`) so a slower client cannot move the offset backward.
- **Per-option voting order is fixable without data migration:** The current replay stores a single `votedAt = update_id` per user, so editing a vote to add a second session resets that player's priority on their original session. Because `rawUpdates` retains the complete `poll_answer` sequence, fixing this to track the earliest continuous `update_id` per `(userId, optionId)` requires only changing the replay function.
- **Storage cleanup:** Permanently deleting a poll must continue batch-deleting its matching `rawUpdates` documents so old event logs do not accumulate indefinitely.
- **Externally created polls:** Polls discovered solely through `poll` updates have no `messageId`, so the app can track them but cannot invoke `stopPoll` on them.
