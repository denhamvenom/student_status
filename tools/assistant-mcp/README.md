# Venom Status assistant tools (MCP server)

A small local program that lets an assistant such as Claude Code use a Venom Status **assistant key**. It runs on your own computer and talks to Venom Status over HTTPS. It has four tools:

| Tool | What it does |
|---|---|
| `whoami` | Shows which key this is, what it can see and change, and when it expires. |
| `list_operations` | Lists what the key may do, with the arguments each operation takes. |
| `run_operation` | Runs one operation. Use `dry_run: true` to preview a change without making it. A real change either happens right away or waits for the Coach to approve it, depending on the key's confirmation setting. |
| `check_request` | Checks a change that is waiting for the Coach: waiting, approved, denied, expired or failed. |

Venom Status decides what the key may do. This program only passes requests along and shows Venom Status's own plain-language errors.

## What a key can do

`list_operations` always has the current list, with the arguments each operation takes. A key sees only the areas a Coach gave it. Each change runs through the same steps and checks as the button in the app, as the Coach who owns the key.

| Area (scope) | Read | Change |
|---|---|---|
| Roster (`roster`) | `roster.list`, `roster.get` | `roster.update` (names, subteam, Travel Team, Room type, active), `roster.setGroups` (CAD, Leadership) |
| FIRST registration (`first`) | `first.list` | `first.verify`, `first.verifyMany` (up to 50 students) |
| Events (`events`) | `events.list`, `events.get`, `events.readinessList`, `events.readiness` | `events.create`, `events.updateDetails`, `events.cancel`, `events.updateSettings`, `events.editStudents`, `events.updateShiftSettings`, `events.checkOffRequirement` (up to 100 students) |
| Attendance (`attendance`) | `attendance.month` | none |
| Permission forms (`permissions`) | `permissions.status` | none (a key never signs as a parent or records a signed form) |
| Rooms and travel (`rooms`) | `rooms.workspace` | none |
| Fees and payments (`fees`) | `fees.charges`, `fees.owedSummary` | `fees.addCharge` (up to 50 students), `fees.recordPayment`, `fees.correctCharge`, `fees.setDueDate` |
| Student funds (`funds`) | `funds.balance`, `fundraisers.list`, `fundraisers.get` | `fundraisers.create`, `fundraisers.postTotals` (up to 100 students) |
| Health information (`health`) | `health.status` | never |
| Announcements (`announcements`) | `announcements.list` | `announcements.create` |

Never possible with any key: keys, roles, accounts and sign-in emails, linking parents, season changes, permanent deletions, signing as a parent, approving requests, Zeffy, Team Calendar or other connection settings, payouts and transfers of money out of a student's account, and editing recorded payments.

### How a change works

1. Preview it with `dry_run: true`. Venom Status builds one sentence and a line per student or setting from its own records. If Venom Status would refuse the change (for example a student who isn't on the roster, or a check with no number), it says why right away and nothing reaches the Coach.
2. Run it for real. With a key that confirms changes, the Coach gets a notification and approves exactly the preview. "Confirm sensitive changes only" covers Fees and payments, Student funds, Permission forms and Announcements, and also `events.create` and `events.editStudents`, because they can add or cancel fees. If the records change before then, approval is refused and you should check again and ask again.
3. Money changes (`fees.addCharge`, `fees.recordPayment`, `fees.correctCharge`, `fundraisers.create`, `fundraisers.postTotals`) take a `requestKey` you make up, 8 to 100 characters, such as `raffle-2026-12-02-part1`. Sending the same change again with the same key never makes it twice. Use a new key for each new change.
4. Lists have a limit (shown in `list_operations`). Split a longer list into several requests and send the next one after the previous one is done.

### Example: post fundraiser totals from a spreadsheet

The Coach keeps a "Freezer Raffle" sheet with one row per student and the total each has raised so far:

| Student | Raised |
|---|---|
| Ava Example | $125.50 |
| Ben Example | $40.00 |
| Cam Example | $0.00 |

Ask the assistant: "Post the Freezer Raffle totals from this sheet." It should:

1. `run_operation` `fundraisers.list` to find the Freezer Raffle `fundraiserId`, and `roster.list` to match each name to a `studentId`. Ask the Coach about any name that doesn't match exactly one student.
2. Turn each amount into cents. The sheet's amount is the student's **total** so far, not this week's increase.
3. Preview:

```json
{
  "operation": "fundraisers.postTotals",
  "dry_run": true,
  "args": {
    "fundraiserId": "<from fundraisers.list>",
    "rows": [
      { "studentId": "<Ava's id>", "grossCents": 12550 },
      { "studentId": "<Ben's id>", "grossCents": 4000 },
      { "studentId": "<Cam's id>", "grossCents": 0 }
    ],
    "reason": "Freezer Raffle totals sheet, December 2",
    "requestKey": "freezer-raffle-2026-12-02"
  }
}
```

The preview names the fundraiser and its split, the totals (gross, student credit, team share), and a line per student such as `Ava Example: gross $0.00 → $125.50, Fundraising credit $0.00 → $75.30, team share $50.20`. A student whose Fundraising credit would go down after it was already spent shows "Will be held"; a Coach sorts that out in the app.

4. Run the same request without `dry_run`. Up to 100 students fit in one request; for more, send the next group after `fundraisers.get` shows the latest posting finished.

## 1. Get a key (a Coach)

In Venom Status, open **Admin → Assistant keys → Create an assistant key** and answer the questions. The key is shown **once**, so copy it right away. It starts with `vsk_`. A key made on the development site works only on the development site.

Also note the site address Venom Status runs on for that deployment. It ends in `.convex.site` and is **not** the address you open in the browser.

## 2. Install once

You need [Bun](https://bun.sh). From the app repository:

```
cd tools/assistant-mcp
bun install
bun run typecheck
```

This folder has its own `package.json`; it adds nothing to the app.

## 3. Add it to Claude Code

Replace the placeholders. Use the full path to `src/index.ts` in your copy of the repository.

### On the development PC

```
claude mcp add venom-status --scope user \
  --env VENOM_STATUS_URL=https://YOUR-DEPLOYMENT.convex.site \
  --env VENOM_STATUS_ASSISTANT_KEY=vsk_YOUR_KEY_HERE \
  -- bun run C:\path\to\repo\tools\assistant-mcp\src\index.ts
```

Use a key made on the **development** site with this address. Check it with `claude mcp list`, then ask Claude: "Use whoami to show which Venom Status key you have."

### On the always-on laptop

1. Install Bun and Claude Code, and get a copy of the repository (or just this `tools/assistant-mcp` folder). Run `bun install` inside it.
2. Add the server the same way, with the laptop's path:

```
claude mcp add venom-status --scope user \
  --env VENOM_STATUS_URL=https://YOUR-DEPLOYMENT.convex.site \
  --env VENOM_STATUS_ASSISTANT_KEY=vsk_YOUR_KEY_HERE \
  -- bun run /path/to/tools/assistant-mcp/src/index.ts
```

3. Give the laptop its **own** key (for example named "Laptop assistant"), so you can renew or revoke it without touching the dev PC's key. Choose **Confirm every change** or **Confirm sensitive changes only** for a laptop that runs unattended, so changes wait for you to approve them in Venom Status.

Claude Code keeps the key in its own settings file on that computer. Keep that computer's account private, and never put the key in the repository, a chat or a screenshot.

## Settings

| Setting | Meaning |
|---|---|
| `VENOM_STATUS_URL` | The Venom Status site address, `https://YOUR-DEPLOYMENT.convex.site`. |
| `VENOM_STATUS_ASSISTANT_KEY` | The whole key, `vsk_…`. |

If a setting is missing or wrong, the tools say so in plain words and what to do. The program never prints the key.

## When something goes wrong

- **"didn't accept this assistant key"**: it was revoked, has expired or is for a different deployment. A Coach can renew it or create a new one in Venom Status.
- **"doesn't have … access"**: a Coach can change what the key can see and change (Edit on the Assistant keys page).
- **A change is "waiting for the Coach"**: the Coach gets a notification that opens the request. It also shows on the Coach's Home and on Assistant keys → Waiting for your approval, as one sentence of what will happen with a line for each student or setting. Approve makes exactly that change; Deny changes nothing. If the records change before the Coach answers, approving is refused and the assistant should check again and ask again. Requests expire after 24 hours.
- **"Couldn't reach Venom Status"**: check the internet connection and the address.

## Developing this tool

```
bun run typecheck
bun test
```
