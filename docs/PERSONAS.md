# Venom Status persona kit

Persona runs find what a real person trips on; they do not prove correctness. Owner asked for this page on December 16, 2026. It is a guide for the lead; run it only when CLAUDE.md or I ask.

## 1. When

- After a user-facing change: run only the roles that use the changed screens, once per new or changed screen or flow.
- Not after backend-only changes or small fixes.
- Whole-app audit: at most one worker per role (5: Parent, Student, Coach, Mentor, Travel Lead) plus one code audit. The lead tells me the count before dispatching.
- Models are fixed: **Parent and Student on Haiku; Coach, Mentor and Travel Lead on Sonnet.** One named role per worker. Never Opus.
- Data is fictional only.

## 2. Two modes

**Quick look.** `http://localhost:5173/?review=<role>` with role `student`, `parent`, `coach`, `travelLead` or `mentor` (DEVELOPMENT.md). These are static, fictional sample pages with no forms, wizards or payments, and buttons may go nowhere. Use them for layout and wording only, never for "can they finish it".

**Flow test.** Developer sign-in on the development deployment `third-bandicoot-18`, with the seven fictional accounts (DEVELOPMENT.md "Developer sign-in"): Coach, Mentor, Travel Lead, Travel Lead with Money editing access, Parent, Parent with staff access, Student. Fee and payment entry needs the Money editing account.
- The key lives in the ignored `private-data/` folder of the shared `student-status-app` checkout (worktrees do not have it). My OK is needed each time a persona uses it, and the lead writes that OK and the key file's path into the brief.
- Never echo the key, put it in a report or screenshot, or read browser storage to find it. The panel keeps it for that tab only.
- Sign-in limit: 30 attempts a minute across everyone (`convex/developerSignIn.ts:14-15`, applied at line 33, key `all`). No retry loops.

## 3. Setup

**Host step (the lead, once per round, before dispatch):**
1. Use a fresh `wt-<name>` worktree of the branch under test that has `node_modules` and `.env.local`. Never the shared `student-status-app` checkout (it may be weeks old). Freeze the worktree during the runs.
2. A worker scoped to that one file writes the folder name on the first line of `.pandacode/run-dir` in `C:\dev\denham-venom` (the folder that holds the worktrees). The lead never edits files.
3. Start or restart PandaCode's Run terminal (it must restart after `run-dir` changes). The root `pandacode-run.sh` serves the app on 5173 and Timeclock on 5174.
4. For a flow test, sync dev to that commit (announced, one at a time, per CLAUDE.md) and run `developerSignIn:ensurePersonas`.
5. Stop the server after the last report. **The lead starts and stops it. Persona workers never start, stop or restart a server.**

Port 5173 uses `strictPort` (`vite.config.ts:26`): a second server fails instead of moving, so there is one server for all personas. The config binds `127.0.0.1`; DEVELOPMENT.md uses `localhost`. I have not confirmed that both reach the page, so the lead opens the URL once and names the working one in the brief.

**Persona workers** run non-read-only with `files: []` and write only under `<absolute temp folder>\<persona>\<round>\`, a full path the lead writes into the brief (never write the literal `%TEMP%`: it is cmd syntax, and Git Bash and PowerShell take it as text and create a folder named `%TEMP%`). `files: []` reserves the checkout, so they run one at a time. Each uses chrome-devtools tools and **views every screenshot it cites** (a blank or 1-byte file is not evidence).

**Devices:** Student phone 390×844 touch, first. Parent phone. Coach desktop 1440×900. Mentor desktop, then phone. Travel Lead desktop, then phone.

## 4. Briefs

The persona text is verbatim; the lead adds the mode, device, account and tasks.

- **Parent**: parent of a 9th-grade rookie, not tech-savvy. Confused by jargon, small buttons, multi-step flows. Wants: where/when their kid must be, and cost.
- **Student**: 9th grader, phone-native, weak on PC. Mobile viewport first. Expects tap-friendly, app-like UI; skips long text.
- **Coach**: very busy; fastest way to view, edit, bulk-handle data and see the big picture. Flags anything over a few clicks.
- **Mentor**: only their subteam, who of it is clocked in, next event. Flags clutter.
- **Travel Lead**: Mentor needs plus Coach-level duties; enters fundraising fees/payments fast and accurately. Flags slow or error-prone entry.

**Starting tasks** for a whole-app audit. Screens are named as the app menu shows them. The lead picks the tasks per change; a task whose screen is missing is skipped and reported, not guessed.

| Role (account) | Tasks |
|---|---|
| Student (Student) | 1 Say what you must do next from Home. 2 Open Events and find the next event and what it costs. 3 Sign up for an event. 4 Open Money and say what you owe. 5 Open Attendance and say how you are doing. |
| Parent (Parent) | 1 Say where and when your child must be next. 2 Open Money and say what it costs and what is unpaid. 3 Open Permission forms and say what is missing. 4 Open Attendance for your child. 5 Find the "Ask a Coach" button and say what it does. |
| Coach (Coach) | 1 From Team, find a student who is not ready. 2 Open Join requests and approve one. 3 Create a new event (wizard). 4 Open Attendance fixes and find a record to correct. 5 Open Team reports and say the big picture in one sentence. |
| Mentor (Mentor) | 1 From Home, find who of your subteam is clocked in (Who's here now). 2 Find the next event (Next event). 3 Open Schedule and say what you are going to and what you can join (Going, Join, Created by me). 4 Open Team report and say what it shows. |
| Travel Lead (Travel Lead with Money editing access; Travel Lead for read-only tasks) | 1 Open Fundraising and add a fee. 2 Enter a payment for a student. 3 Open Event readiness for the next event and say who is not ready. 4 Open Permission forms and say who has not signed. 5 Open Drivers. |

## 5. Report

One page, at `<absolute temp folder>\<persona>\<round>\report.md` (the folder from the brief) and as the final message. No code suggestions: say what you saw and did.

```
Persona / role / device / build commit:
Task | Tried? | Taps or clicks | Result (done, stuck, gave up)
Where I got stuck (screen, what I expected, what happened):
What I could not find:
Severity per item: High (cannot finish), Medium (slow or confused), Low (annoyed)
Screenshots (full absolute paths, each viewed: yes/no):
```

## 6. Rules

- Fictional data only. No keys or links with tokens in screenshots or reports.
- The development deployment sends real email (invites, Contact admin and similar). Never submit anything that emails without my OK for that run; the lead writes that OK into the brief.
- Change no roles or settings unless the brief says so.
- A Sonnet builder checks every Haiku-reported problem by hand before anyone fixes it. Haiku reports have been wrong.
- Quick-look findings about behavior are not findings: those screens cannot act.

## 7. Added December 17, 2026

- **Which personas to run:** the persona-to-screen matrix and the "changed area to personas to run" index are in [PERSONA_SCREENS.md](PERSONA_SCREENS.md).
- **Test URL:** the Run terminal serves `http://localhost:5173` (Student Status) and `http://localhost:5174` (Timeclock). Sign in on `localhost`, not `127.0.0.1` (TIMECLOCK_BACKEND_HANDOFF.md, the sign-in origin note; DEVELOPMENT.md, the `?review=` line); the lead still opens the URL once, as section 3 says. Login is developer sign-in with the fictional accounts only; they use the reserved `developer.example.invalid` domain (DEVELOPMENT.md, "Developer sign-in").
- `DEVELOPER_SIGN_IN_KEY` is a secret: the owner's OK is needed before anyone reads or rotates it; never print it; never set it on production.
- The development deployment's Resend sends real email. Get the owner's OK before submitting Contact admin and similar forms on dev.
- `?review=` screens are static and cannot test flows; use a developer sign-in run (the key OK goes in the brief).
- PandaCode `readOnly` workers run in plan mode and cannot use the browser or write screenshots. A persona run needs a non-readOnly worker scoped to a screenshots folder.
- Haiku persona runs misfire (loading screens, the wrong sign-in button, stray files). Brief tightly and stop after two runs, then ask the lead.
