# Volleyball Court Bot — Product Specification (Use Cases & Features)

## Main Goal
Help authorized organizers run group volleyball sign-ups through Telegram: create weekly court-slot polls, collect votes in first-come-first-served order, select sessions and finalize rosters, auto-calculate split court costs, publish lineups and payment lists to the group chat, and track who has paid live in Telegram.

---

## Core Workflow
> **Create Poll** → **Sync & Monitor Votes** → **Stop Poll** → **Prepare Rosters, Review & Publish** → **Track Payments Live in Telegram** → **Archive Poll**

---

## 1. Access, Settings & Player Directory
- **Allowlisted Multi-Admin Access & Cloud Sync:** Access is restricted to a hardcoded allowlist of authorized Google accounts (`shimopus@gmail.com`, `oulmacheva.a@gmail.com`). All polls, players, and settings stay synced in the cloud across devices and organizers.
- **Data Continuity & Rollout Safety:** The rewrite launches side-by-side with the legacy app behind a top-bar switcher (defaulting to Legacy initially), sharing `rawUpdates` and `settings/telegram` while using clean `v2` collections (`v2Polls`, `v2Players`, `v2Settings`) and a temporary bridge for automatic New→Legacy fallback and explicit Legacy→New import of active polls. *(See [ADR 0002](./adr/0002-client-only-firebase-stack.md) and [ADR 0003](./adr/0003-side-by-side-rewrite-coexistence.md).)*
- **Configurable Settings:**
  - **Telegram Bot Token:** Connects the app to the group's bot.
  - **Target Group Chats:** Manage saved Telegram chats and choose which chat receives polls and messages.
  - **Default Hourly Rate:** Default court cost per hour (e.g., $110/hour) used to initialize session prices.
  - **Court List:** Editable list of usual courts (e.g., VB1–3, MS4–7, BBallA/B).
  - **Payment Instructions:** Default payment header/note (e.g., Zelle phone number and message) included in every payment summary.
  - **Organizer Handle(s):** Telegram username(s) automatically marked as paid when generating payment summaries.
- **Central Player Directory:**
  - Automatically maintains a shared list of every player who has ever voted in a poll (name, Telegram handle, Telegram identity) or been entered manually in any previous or current poll.
  - Lets organizers search and pick known players without re-entering their names or Telegram handles from scratch.
  - Adding a new manual player automatically saves them to the directory for immediate reuse across other sessions and future polls.

---

## 2. Creating & Sending Court Polls
- **Poll Question:** Editable question pre-filled with a default prompt (e.g., `"Кто готов закоммититься на зал - голосуем! 🏐"`).
- **Structured Slot Builder (1 to 10 options):**
  - Pick a **date**, **start time** (default 8:00 PM), **duration** (1 to 4 hours in 30-minute steps, default 2 hours), and **court** (from the configured court list).
  - Each session's **court price** is calculated automatically from duration × hourly rate.
  - Adding another option copies the previous option's date, start time, and duration to speed up entry; individual options can be cleared or removed.
- **Consistent Formatting & Confirmation Preview:** Formats each option cleanly (e.g., `Tue 12/15 | 8PM - 10PM | VB1`) and shows a Telegram-style confirmation preview before publishing.
- **Smart Single-Option Handling:** Polls are sent as public, multi-answer polls. If only one Session is entered, a `"Can't make it ❌"` **Fallback Option** is shown upfront in the preview and sent directly on the first request; it has no Court Price and is automatically excluded from Rosters, Lineups, and cost splits.

---

## 3. Monitoring Active Polls & Syncing Votes
- **Polls Overview:** View all active polls with their current stage (`Live`, `Stopped`, or `Finalized`), per-session vote counts and progress, creation date, and total unique voters.
- **Inspecting Vote Breakdown:** View who voted for each session and in what order, along with live cost estimates per player based on current votes and each session's court price.
- **Automatic & Manual Vote Sync:** Syncs new, changed, and retracted votes from Telegram automatically (every 30 seconds and when returning to the app) as well as on demand via **Refresh Results**. *(See [ADR 0001: Telegram Poll Synchronization](./adr/0001-telegram-poll-synchronization.md) for how vote synchronization works.)*
- **First-Come-First-Served Order & External Changes:** Preserves voting order per session and detects when a poll is closed directly in Telegram.
- **Stage-Focused View:** While a poll is open or being prepared, votes and roster controls are front and center. Once lineups and payments are published, payment tracking becomes the primary view while original poll results remain accessible whenever needed.

---

## 4. Archiving & Returning Polls from Archive
- **Archive Poll:** Move any finished or unwanted poll out of the active list into the archive (with confirmation). Archiving a `Live` poll stops voting in Telegram first (clearly noted in the confirmation) so archived polls are always closed and frozen.
- **Browse & Restore from Archive:** Switch to or reveal archived polls at any time, **return (unarchive)** any poll back to the active list (as `Stopped` or `Finalized`), or permanently delete it (with confirmation).

---

## 5. Stopping a Poll, Preparing Rosters & Publishing
- **Clear Stop-Before-Edit Requirement:** While a poll is still live, votes are read-only and it is clearly communicated that the poll must be **stopped** before making roster changes.
- **Stopping a Poll:** Closes voting in Telegram, fetches any last-second votes, and unlocks the unified roster preparation and publishing workflow.
- **Choose Sessions to Include or Exclude:** No fixed 12/18 caps; organizers explicitly select which Sessions go into the final Lineups and exclude any Sessions that shouldn't be scheduled. Publishing requires **at least 3 selected players** per included Session (blocking sessions with ≤ 2 players until more players are added or the Session is excluded).
- **Confirm or Override Court Price per Session:** Each session carries a set court price (saved automatically when adjusted).
- **Adjust Session Rosters (Unified with Review & Publishing):**
  - **Reorder players** within a session to adjust lineup order.
  - **Unselect / re-select players** for a specific session so unselected voters do not go into that session's lineup (and are excluded from its cost split).
  - **Add players from voters or the Central Player Directory:** Pick any player who voted for another session or anyone from the central directory of past/manual players.
  - **Add a new manual player:** Enter a walk-in player (name + optional Telegram handle); they are immediately saved to the Central Player Directory so they can be added to other sessions or future polls without re-entering details.
- **Automatic Cost-Split Recalculation:**
  - Whenever votes, selected players, included sessions, or a session's court price change, the app automatically recalculates how much each player owes.
  - All selected players in a session split that session's full court price evenly, with each person's share **rounded up to the nearest $0.50** so the full court price is always covered.
  - Each player's total payment is the sum of their rounded shares across all included sessions they are playing in.
- **Live Preview & Publish to Telegram:**
  - Shows live previews of the exact messages that will be sent, updating immediately as you adjust sessions, prices, or rosters:
    - **Lineup Messages:** One numbered roster message per included session, tagging each player by Telegram username or clickable name.
    - **Payment Summary:** One consolidated, alphabetical **Summary Payments** message listing every playing participant, their total owed across all included sessions, the editable header/payment instructions, a warning note if any included session is missing a price, and initial paid/unpaid markers (auto-marking configured organizer handle(s) as paid `✅` and everyone else as unpaid `❌`).
  - **Total to Collect (App-Only):** Displays the total amount to be collected across all players right alongside the payment preview for organizer verification — **not sent to Telegram**.
  - **Publish & Finalize:** Sends the lineup messages and payment summary to Telegram and marks the poll **Finalized** so lineups cannot be accidentally sent twice.

---

## 6. Live Payment Tracking
- **Structured Payment Tracker:** Inside a finalized poll, view the live payment summary and manage payments through structured controls—every change automatically regenerates and updates the live payment message in Telegram cleanly:
  - Edit the **Header / Payment Note** (title and payment instructions).
  - Toggle **Paid / Unpaid** per player to immediately flip `✅` / `❌` on Telegram.
  - Edit a player's **name**, **Telegram handle**, or **dollar amount** inline.
  - **Add** a new person (from the Central Player Directory or manually) or **remove** an existing one.
  - View the live **Total to collect** (app-only, not sent to Telegram).

---

## 7. Look & Feel
Preserve the clean, lightweight, modern aesthetic of the current app:
- **Color Palette & Visual Tone:** Bright light-mode interface on a soft off-white canvas with crisp white cards, thin subtle gray borders, and gentle shadows.
  - **Indigo** for primary actions, active tabs, vote progress bars, vote counts, and prices.
  - **Emerald green** for positive/active states (`Live` indicators with a subtle pulsing dot, included players, `Paid` badges, and publish actions).
  - **Soft red** reserved for destructive or stop actions (stopping a poll, removing a player, or deleting permanently).
  - **Neutral charcoal and muted grays** for clear typography hierarchy, with compact uppercase labels for metadata and section headings.
- **Layout & Navigation:**
  - Centered workspace with generous whitespace and large, soft rounded corners across cards, inputs, modals, and pill badges.
  - Minimal top header with the app title/subtitle on the left and account status, Sign In/Out, and a compact Settings button on the right.
  - Main tabbed container with full-width underline tabs (e.g., **Active Polls** with a compact count pill, and **Create Poll**).
- **Scannable Cards & Controls:**
  - **Poll Cards:** Two-column responsive grid with subtle hover elevation, pill status badges (`Live`, `Stopped`, `Finalized`), compact per-session vote bars, and a light footer showing date and total votes.
  - **Section Hierarchy:** Distinct sections separated by thin colored vertical accent bars (indigo for payments, green for lineups, gray for poll breakdown).
  - **Compact Player Chips & Payment Rows:** Voters shown as numbered, scannable chips (green-tinted when included, muted gray when unselected); payment rows styled as clean white cards with circular initial avatars, inline-editable fields that blend in until clicked, and clear Paid/Unpaid toggle buttons.
- **Modals, Previews & Micro-Interactions:**
  - Centered modals over a softly dimmed, blurred backdrop for settings, poll workspace, and confirmations.
  - Telegram-style preview cards framed on a light neutral surface before sending polls or messages.
  - Minimalist line icons paired with buttons, inline spinners during Telegram actions, smooth bar/modal transitions, and lightweight inline or modal confirmations (avoiding jarring browser popups).
  - **Mobile-Friendly:** Grids and form rows stack cleanly into clearly labeled cards on narrow screens with touch-friendly tap targets.

---

## Intentionally Out of Scope (For Now)
- **Editing published lineups after sending** (e.g., substituting a sick player post-publish — deferred for a future iteration).
- **Restoring polls from Telegram links or message IDs.**
- **Standalone Message Editor tab:** Payment updates live directly inside each poll.
- **Fixed 12/18 player caps & "Ignore minimums" debug toggle:** Replaced by explicit Session include/exclude and per-player selection (with a minimum of 3 selected players per included Session).
- **Separate Trash bin & undo banners:** Replaced by **Archive** and **Return from Archive**.
- **Raw free-form text editing on payment summaries:** Replaced by structured header and player controls so manual edits and paid checkmarks never conflict.
- **Separate full-screen "Manage Votes" overlay:** Replaced by unified roster editing as part of preparing and publishing lineups once a poll is stopped.
