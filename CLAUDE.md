@AGENTS.md

# Flux — Rules for AI Agents

> Full architecture reference: read **CODEBASE_CONTEXT.md** before writing any code.

## Non-negotiable security rules

1. Every API route → `auth()` + check `session?.user?.id` first.
2. Every DB query on user data → `.eq("user_id", session.user.id)`.
3. `getValidAccessToken(vehicleId, userId)` — always pass `userId` (ownership check inside).
4. `callbackUrl` redirects → validate `startsWith("/")` before `router.replace()`.
5. Webhook secrets → `x-webhook-secret` header only, never query params. Fail closed (503) if unconfigured.
6. Rate limit → `checkRateLimit(userId, bucket, max)` from `src/lib/rate-limit.ts`.

## Non-negotiable i18n rules

- All visible strings → `useTranslations("namespace")` in client, `getTranslations` in server.
- Add keys to **all 5** locale files at once: `en.json`, `ro.json`, `de.json`, `fr.json`, `hu.json`.
- Path: `src/lib/i18n/locales/`.

## Adding a command (checklist)

`CommandName` (history.ts) → `CommandCapabilities` (brands/types.ts) → `COMMAND_CAP_MAP` (brands/command-map.ts) → `TESLA_COMMAND_MAP` (brands/tesla/command-map.ts) → `TeslaCommand` (types/tesla.ts) → tesla profile → mock engine switch case.

## Code style

- No `any` — use `unknown` + type guards.
- No comments unless the WHY is non-obvious.
- No abstraction beyond what the task needs. Three similar lines > premature helper.
- `npx tsc --noEmit` must pass before committing.
- `npm run lint` must pass before committing (CI fails on errors).

## Documentation rule (non-negotiable)

Every feature you build or change MUST be documented in `docs/FEATURES.md`.
Add or update a section with: **what it does**, **how to use it** (the API
route or UI entry point), **key files**, and **dependencies**. Keep entries
short and skimmable — the goal is fast, cheap onboarding for the next reader.
Update this doc in the SAME commit as the feature.

## Incubator de idei

La finalul unei sesiuni cu schimbări importante, actualizează fișa acestui proiect din
incubator și rândul lui din Sheet-ul „Incubator de idei” (Google Drive, folderul
**Dragos + Agnes / Incubator de idei**).

- Fișa proiectului: **„Fișă - Flux”**.
- Citește mai întâi **„00 CITEȘTE - reguli incubator”** și respectă-l întocmai:
  secțiunile sunt fixe, cele de stare se rescriu (nu se adaugă la ele), jurnalul primește
  un singur rând pe sesiune, fără cod, comenzi, căi de fișiere sau secrete.
- În Sheet se schimbă doar **Stare**, **Următorul pas** și, dacă s-a schimbat,
  **Problema rezolvată**. Notele 1-5 și rândurile altor proiecte nu se ating.
