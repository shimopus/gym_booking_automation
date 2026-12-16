# Volleyball Court Bot

Helps authorized organizers run group volleyball sign-ups in Telegram—from creating court-slot polls and finalizing rosters to publishing lineups, splitting court costs, and tracking payments live.

## Language

**Poll Option**:
Any selectable choice on a Telegram poll, which is either a Session or a Fallback Option.
_Avoid_: Slot, choice

**Fallback Option**:
The synthetic `"Can't make it ❌"` Poll Option added automatically to single-Session polls; shown for context only and excluded from Rosters, Lineups, and cost splits.
_Avoid_: Dummy option, placeholder option

**Session**:
A bookable volleyball court time slot defined by a date, start time, duration, court, and Court Price.
_Avoid_: Slot, court-slot, class

**Court Price**:
The total rental cost for a single Session (derived from duration × default hourly rate, or overridden per Session).
_Avoid_: price2h, session fee

**Poll Stage**:
A poll's lifecycle state: **Live** (accepting votes in Telegram), **Stopped** (closed to votes, Rosters editable), or **Finalized** (Lineups and Payment Summary published, live payment tracking active). Archiving is separate from Poll Stage, and archiving a Live poll stops it first.
_Avoid_: Poll status (when ambiguous with archived)

**Roster**:
The working list of selected Players for a Session being prepared by an organizer after a poll stops and before publishing.
_Avoid_: Vote list, lineup (when unpublished)

**Lineup**:
The published, numbered Player list sent to Telegram for an included Session.
_Avoid_: Roster (when published)

**Payment Summary**:
The consolidated, alphabetical Telegram message listing every playing Player's total owed across included Sessions, payment instructions, and Paid/Unpaid status.
_Avoid_: Summary payments (as entity name), bill list

**Player**:
A person in the Central Player Directory, whether discovered from Telegram poll votes or entered manually.
_Avoid_: Voter (for directory records), participant, user, walk-in

**Central Player Directory**:
The shared directory of known Players available for search and reuse across Sessions, polls, and payment entries.
_Avoid_: Contact list, user list

**Organizer**:
A Player designated in Settings who runs games, is automatically marked Paid in generated Payment Summaries, and may serve as the Collector receiving court-cost payments (e.g., via Zelle).
_Avoid_: Admin, host, organizer handle
