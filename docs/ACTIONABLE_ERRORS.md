# Actionable errors

How expected failures reach people. The words standard (what happened, what to do next, who to contact, no engineering words) is in [LANGUAGE.md](LANGUAGE.md) "Writing rules"; the two error rules there are the user-facing error standard: every error says what happened and what to do next (and, if nothing can be done, who to contact), and no engineering words reach people (say what happened instead).

## Behavior

Expected backend failures now use explicit ConvexError data, including shared contact validation. The shared frontend formatter preserves those messages, handles connection/session failures, and supplies contextual recovery text for unknown errors. Render boundaries and stored worker-status responses hide unclassified internal diagnostics. Parent invitations explain the one-hour cooldown and suggest checking inbox/spam; entered answers remain available after failure. These conventions cover the existing Student Status forms, actions and boundaries, not only invitations.

## Where it lives

- `src/lib/error-message.ts`: the shared frontend formatter.
- `src/components/dashboard/TileErrorBoundary.tsx`: the render boundary for dashboard tiles.
- `src/ContactAdminButton.tsx`: the Contact admin button shown for errors that carry a topic.
- [LANGUAGE.md](LANGUAGE.md) "Writing rules": the words standard.

Earlier verification notes: [docs/releases/RELEASE_2026-10-20_ACTIONABLE_ERRORS.md](releases/RELEASE_2026-10-20_ACTIONABLE_ERRORS.md)
