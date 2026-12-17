# Volleyball Court Bot

Helps authorized Organizers run group volleyball sign-ups in Telegram—from creating court Session polls and finalizing Rosters to publishing Lineups, splitting Court Prices, and tracking payments live.

## Architecture

- **Client-only SPA:** React, TypeScript, Vite, Tailwind CSS, and Firebase (Google Auth + Cloud Firestore).
- **Firebase & Telegram config:** Firebase project settings live in `firebase-applet-config.json`. Telegram bot tokens, saved group chats, Organizers, and court defaults are configured in the in-app **Settings** modal (stored in Firestore for allowlisted Google accounts).
- **Side-by-side coexistence:** Mounts Legacy (`src/`) and New v2 (`src/v2/`) behind a lazy-loaded switcher (`src/shell/AppShell.tsx`). See `docs/spec.md`, `GLOSSARY.md`, and `docs/adr/`.

## Run Locally

**Prerequisites:** Node.js 20+ (CI runs on Node 24)

1. Install dependencies:
   ```bash
   npm install
   ```
2. Start the development server (port `4137` by default):
   ```bash
   npm run dev
   ```
3. Run verification checks:
   ```bash
   npm run lint
   npm test
   npm run build
   ```
