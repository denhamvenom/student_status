# Venom Status assistant tools (MCP server)

A small local program that lets an assistant such as Claude Code use a Venom Status **assistant key**. It runs on your own computer and talks to Venom Status over HTTPS. It has four tools:

| Tool | What it does |
|---|---|
| `whoami` | Shows which key this is, what it can see and change, and when it expires. |
| `list_operations` | Lists what the key may do, with the arguments each operation takes. |
| `run_operation` | Runs one operation. Use `dry_run: true` to preview a change without making it. A real change either happens right away or waits for the Coach to approve it, depending on the key's confirmation setting. |
| `check_request` | Checks a change that is waiting for the Coach: waiting, approved, denied, expired or failed. |

Venom Status decides what the key may do. This program only passes requests along and shows Venom Status's own plain-language errors.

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
