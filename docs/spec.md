# Volleyball Court Bot — Product Specification (Use Cases & Features)

## Main Goal
Help authorized **Organizers** run group volleyball sign-ups through Telegram: create weekly **Session** polls, collect votes in first-come-first-served order, select Sessions and finalize **Rosters**, auto-calculate split **Court Prices**, publish **Lineups** and **Payment Summaries** to the group chat, and track who has paid live in Telegram.

---

## Core Workflow
> **Create Poll** → **Sync & Monitor Votes** → **Stop Poll** → **Prepare Rosters, Review & Publish** → **Track Payments Live in Telegram** → **Archive Poll**

---

## 1. Access, Settings & Central Player Directory
- **Allowlisted Multi-Organizer Access & Cloud Sync:** Access is restricted to a hardcoded allowlist of authorized Google accounts (`shimopus@gmail.com`, `oulmacheva.a@gmail.com`). All polls, Players, and settings stay synced in the cloud across devices and Organizers.
- **Data Continuity & Rollout Safety:** The rewrite launches side-by-side with the legacy app behind a floating bottom-right switcher pill (defaulting to Legacy initially), sharing `rawUpdates` and `settings/telegram` while using clean `v2` collections (`v2Polls`, `v2Players`, `v2Settings`) and a temporary bridge for automatic New→Legacy fallback and explicit Legacy→New import of active polls. *(See [ADR 0002](./adr/0002-client-only-firebase-stack.md) and [ADR 0003](./adr/0003-side-by-side-rewrite-coexistence.md).)*
- **Configurable Settings (`v2Settings/app` & shared `settings/telegram`):**
  - **Telegram Bot Token:** Connects the app to the group's bot (shared in `settings/telegram`).
  - **Target Group Chats:** Manage saved Telegram chats and choose which chat receives polls and messages.
  - **Default Hourly Rate:** Default court cost per hour (e.g., $110/hour) used to initialize Session Court Prices.
  - **Court List:** Editable list of usual courts (e.g., VB1–3, MS4–7, BBallA/B).
  - **Payment Summary Title:** Default header title for generated Payment Summaries.
  - **Payment Instructions Template (`{zelle}`):** Default template (e.g., `Деньги переводим по Zelle: {zelle}`) that substitutes `{zelle}` with the selected **Collector**'s configured Zelle phone or email.
  - **Fallback Payment Instructions:** Default payment note used whenever the selected Collector has no Zelle value configured or no Organizers have Zelle set.
  - **Organizers & Default Collector:** Designate Players from the Central Player Directory (or create manual Players) as **Organizers** (`organizers`, alongside backwards-compatible legacy `organizerHandles` entries). Every configured Organizer is automatically marked **Paid** (`✅`) when generating Payment Summaries. Each Organizer can store a **Zelle** phone or email, and one Organizer can be selected as the **default Collector** (`defaultCollectorPlayerId`; if unset, the app picks the first Organizer with a non-empty Zelle value).
- **Central Player Directory:**
  - Automatically maintains a shared directory of every **Player** who has ever voted in a poll (name, Telegram handle, Telegram User ID) or been entered manually in any previous or current poll.
  - Lets Organizers search and pick known Players without re-entering their names or Telegram handles from scratch.
  - Adding a new manual Player automatically saves them to the Central Player Directory for immediate reuse across other Sessions and future polls.

---

## 2. Creating & Sending Court Polls
- **Poll Question:** Editable question pre-filled with a default prompt (e.g., `"Кто готов закоммититься на зал - голосуем! 🏐"`).
- **Structured Session Builder (1 to 10 Poll Options):**
  - Pick a **date**, **start time** (default 8:00 PM), **duration** (1 to 4 hours in 30-minute steps, default 2 hours), and **court** (from the configured court list).
  - Each Session's **Court Price** is calculated automatically from duration × hourly rate (or overridden per Session and resettable back to automatic calculation).
  - Adding another Session copies the previous Session's date, start time, and duration to speed up entry; individual Sessions can be cleared or removed.
- **Consistent Formatting & Confirmation Preview:** Formats each Session cleanly (e.g., `Tue 12/15 | 8PM - 10PM | VB1`) and shows a Telegram-style confirmation preview before publishing.
- **Smart Single-Session Handling:** Polls are sent as public, multi-answer polls. If only one Session is entered, a `"Can't make it ❌"` **Fallback Option** is shown upfront in the preview and sent directly on the first request; it has no Court Price and is automatically excluded from Rosters, Lineups, and cost splits.

---

## 3. Monitoring Active Polls & Syncing Votes
- **Polls Overview:** View all active polls with their current **Poll Stage** (`Live`, `Stopped`, or `Finalized`), per-Session vote counts and progress, creation date, and total unique voters.
- **Inspecting Vote Breakdown:** View who voted for each Session and in what order, along with live cost estimates per Player based on current votes and each Session's Court Price.
- **Automatic & Manual Vote Sync:** Syncs new, changed, and retracted votes from Telegram automatically (every 30 seconds and when returning to the app) as well as on demand via **Refresh Results**. *(See [ADR 0001: Telegram Poll Synchronization](./adr/0001-telegram-poll-synchronization.md) for how vote synchronization works.)*
- **First-Come-First-Served Order & External Changes:** Preserves voting order per Session and detects when a poll is closed directly in Telegram.
- **Stage-Focused View:** While a poll is `Live` or `Stopped`, votes and Roster controls are front and center. Once Lineups and the Payment Summary are published (`Finalized`), live payment tracking becomes the primary view while original poll results remain accessible whenever needed.

---

## 4. Archiving & Returning Polls from Archive
- **Archive Poll:** Move any finished or unwanted poll out of the active list into the archive (with confirmation). Archiving a `Live` poll stops voting in Telegram first (clearly noted in the confirmation) so archived polls are always closed and frozen.
- **Browse & Restore from Archive:** Switch to or reveal archived polls at any time, **return (unarchive)** any poll back to the active list (as `Stopped` or `Finalized`), or permanently delete it (with confirmation).

---

## 5. Stopping a Poll, Preparing Rosters & Publishing
- **Clear Stop-Before-Edit Requirement:** While a poll is `Live`, votes are read-only and it is clearly communicated that the poll must be **stopped** before making Roster changes.
- **Stopping a Poll:** Closes voting in Telegram, fetches any last-second votes, and unlocks the unified Roster preparation and publishing workflow.
- **Choose Sessions to Include or Exclude:** No fixed 12/18 caps; Organizers explicitly select which Sessions go into the final Lineups and exclude any Sessions that shouldn't be scheduled. Publishing requires **at least 3 selected Players** per included Session (blocking Sessions with ≤ 2 Players until more Players are added or the Session is excluded).
- **Confirm or Override Court Price per Session:** Each Session carries a set Court Price (saved automatically when adjusted).
- **Adjust Session Rosters (Unified with Review & Publishing):**
  - **Reorder Players** within a Session to adjust Lineup order.
  - **Unselect / re-select Players** for a specific Session so unselected Players do not go into that Session's Lineup (and are excluded from its cost split).
  - **Add Players from voters or the Central Player Directory:** Pick any Player who voted for another Session or anyone from the Central Player Directory of past/manual Players.
  - **Add a new manual Player:** Enter a manual Player (name + optional Telegram handle and optional Telegram User ID); they are immediately saved to the Central Player Directory so they can be added to other Sessions or future polls without re-entering details.
- **Automatic Cost-Split Recalculation:**
  - Whenever votes, selected Players, included Sessions, or a Session's Court Price change, the app automatically recalculates how much each Player owes.
  - All selected Players in a Session split that Session's full Court Price evenly, with each person's share **rounded up to the nearest $0.50** so the full Court Price is always covered.
  - Each Player's total payment is the sum of their rounded shares across all included Sessions they are playing in.
- **Live Preview & Publish to Telegram:**
  - Shows live previews of the exact messages that will be sent, updating immediately as you adjust Sessions, Court Prices, or Rosters:
    - **Lineup Messages:** One numbered Lineup message per included Session, tagging each Player by Telegram username or clickable Telegram User ID mention.
    - **Collector Selection & Payment Instructions:** Before publishing, pick the **Collector** (any configured Organizer) to auto-fill the `{zelle}` Payment Instructions Template with that Collector's Zelle (falling back to the configured fallback instructions if the Collector has no Zelle, or customizing the instructions inline).
    - **Payment Summary:** One consolidated, alphabetical **Payment Summary** message listing every playing Player, their total owed across all included Sessions, the editable title/payment instructions, a warning note if any included Session is missing a Court Price, and initial paid/unpaid markers (auto-marking configured Organizers as paid `✅` and everyone else as unpaid `❌`).
  - **Total to Collect (App-Only):** Displays the total amount to be collected across all Players right alongside the Payment Summary preview for Organizer verification — **not sent to Telegram**.
  - **Publish & Finalize:** Sends the Lineup messages and Payment Summary to Telegram and marks the poll **Finalized** so Lineups cannot be accidentally sent twice.

---

## 6. Live Payment Tracking
- **Structured Payment Tracker:** Inside a `Finalized` poll, view the live Payment Summary and manage payments through structured controls—every change automatically regenerates and updates the live Payment Summary message in Telegram cleanly:
  - Edit the **Header / Payment Note** (title and payment instructions).
  - Toggle **Paid / Unpaid** per Player to immediately flip `✅` / `❌` on Telegram.
  - Edit a Player's **name**, **Telegram handle**, **Telegram User ID**, or **dollar amount** inline.
  - **Add** a new Player (from the Central Player Directory or manually) or **remove** an existing one (with confirmation).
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
