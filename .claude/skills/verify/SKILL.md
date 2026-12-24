---
name: verify
description: Prove a Flux change works before calling it done — types, lint, unit tests, production build, then the real page in a browser. Use after any code change, before committing to main, and when asked "does it work?", "verify", "check it", "verifică".
---

# Verify — prove it, don't assume it

`main` is the working branch and it deploys, so this is the only gate before users see a change.

## Safety first

- Use placeholder or local values only. Never run migrations, `supabase/reset-data.sql` or a seed
  against the hosted Supabase project while verifying.
- No paid or outbound calls: leave Anthropic, Stripe, Twilio, Resend and TomTom keys unset.
- **This repo is public.** No key, email, plate, VIN or real document in a test, fixture or screenshot.

## 1. See what changed

`git status --short` and `git diff`. Say in one line who is affected, on which page or route, and
what they should now see.

## 2. Always

```bash
npm run typecheck && npm run lint && npm test
```

## 3. Build and open it

Any change to pages, components, config or dependencies. Placeholders are the ones CI uses:

```bash
export NEXT_PUBLIC_SUPABASE_URL=https://placeholder.supabase.co NEXT_PUBLIC_SUPABASE_ANON_KEY=placeholder \
  SUPABASE_SERVICE_ROLE_KEY=placeholder NEXTAUTH_SECRET=placeholder-secret-placeholder-secret \
  NEXTAUTH_URL=http://localhost:3000 AUTH_TRUST_HOST=true
npm run build
npm run test:e2e -- smoke.spec.ts public-pages.spec.ts
```

- Playwright serves the **last build**, and reuses a server already on port 3000. Rebuild after every
  edit and stop old servers, or you are testing old code.
- The build downloads Geist from `fonts.googleapis.com`. If that host is blocked, the build fails for
  that reason alone: report PARTIAL, do not change the fonts.
- If the managed Chromium is missing, point `PLAYWRIGHT_CHROMIUM_PATH` at an installed one.
- Pages behind login redirect to `/login` without a real Supabase. `authed-flow.spec.ts` is **skipped**
  unless `E2E_TEST_EMAIL` and `E2E_TEST_PASSWORD` are set. Skipped is not passed: say so.
- Look at a screenshot of the changed page, desktop and phone width.

## 4. Check the rules the tools do not

- API route: `auth()` and the `session?.user?.id` check come first; every user query has
  `.eq("user_id", session.user.id)`. Test it signed out (401) and with another user's ID.
- Strings: the key exists in all five files in `src/lib/i18n/locales/` (en, ro, de, fr, hu).
- Webhooks: a missing or wrong secret is refused; an unconfigured one returns 503.
- New migration: next number, RLS enabled on new tables, `npm run migrations:registry` run.
- `docs/FEATURES.md` updated in the same commit.

Then try to break it with at least two of: empty input, a very long value, a double submit, a reload
halfway, a zero or decimal-comma cost, an upstream API that fails.

## 5. Report

If something fails, fix the cause and rerun from step 2. Never skip or loosen a test to get to green.

```
Verdict: PASS | FAIL | PARTIAL
Checked: <command or action> → <what actually happened>
Tried to break: <case> → <result>
Not checked: <what, and why>
```

**PARTIAL is the honest verdict whenever a step could not run or was skipped.**
