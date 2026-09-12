# FEATURES — Flux Feature Catalog

> Fast-onboarding map of what Flux does, where each feature lives, and what it depends on.
> Flux is a Next.js SaaS for EV owners (Tesla-first): live vehicle state, remote commands, AI cost tracking, a per-vehicle document vault, energy tariffs, a charger map, and trip planning.
>
> For architecture and data flows read `CODEBASE_CONTEXT.md`. For third-party wiring read `docs/SYSTEMS.md`. For the OCR pipeline read `docs/COST-INTELLIGENCE.md`.

**Live vs mock:** Almost everything runs against a mock simulator by default. Live Tesla integration is gated by the `LIVE_INTEGRATIONS` env var (`isLiveEnabled("tesla")` in `src/lib/live-integrations.ts`). With it unset, vehicle state, commands, and charging history are served by the mock engine, and the `/api/tesla/*` routes return **410**. The Tesla Fleet API code is in-tree but dormant (see `docs/VEHICLE-CONNECTION.md`).

---

## Contents

- [Stack](#stack)
- [App map](#app-map)
- [1. Authentication](#1-authentication)
- [2. Vehicles / Garage](#2-vehicles--garage)
- [3. Dashboard (live vehicle state)](#3-dashboard-live-vehicle-state)
- [4. Charging](#4-charging)
- [5. Commands (remote control)](#5-commands-remote-control)
- [6. Costs & OCR](#6-costs--ocr)
- [7. Document ingestion (email + WhatsApp)](#7-document-ingestion-email--whatsapp)
- [8. Per-vehicle Document Vault](#8-per-vehicle-document-vault)
- [9. Energy & tariffs](#9-energy--tariffs)
- [10. Charger Data Platform (PostGIS)](#10-charger-data-platform-postgis)
- [11. Charging map](#11-charging-map)
- [12. Trip planner](#12-trip-planner)
- [13. Unified Map (`/map`)](#13-unified-map-map)
- [14. Insights](#14-insights)
- [15. Settings](#15-settings)
- [16. Billing / subscription](#16-billing--subscription)
- [17. Multi-channel notifications](#17-multi-channel-notifications-feature-flagged)
- [18. Display currency conversion](#18-display-currency-conversion)
- [19. Internationalization (i18n)](#19-internationalization-i18n)
- [20. PWA (installable app)](#20-pwa-installable-app)
- [21. Public pages (landing + product)](#21-public-pages-landing--product)
- [22. Design system & UX foundation](#22-design-system--ux-foundation)
- [23. Platform endpoints & infra](#23-platform-endpoints--infra)
- [24. Security hardening](#24-security-hardening)
- [25. Testing](#25-testing)
- [26. v2 redesign (`/v2`)](#26-v2-redesign-v2)

---

## Stack

| Layer | Technology | Notes |
|-------|-----------|-------|
| Framework | Next.js 16.2.6 (App Router) | `after()` for background work; `src/proxy.ts` (Proxy convention, not `middleware.ts`) |
| Language | TypeScript strict | no `any` |
| UI | React 19 | |
| Auth | NextAuth (Auth.js) v5 | Google OAuth + email/password credentials; JWT sessions |
| Database | Supabase (Postgres + RLS + PostGIS) | admin client server-side only |
| Storage | Supabase Storage | private `documents` bucket |
| Client state | TanStack Query v5 | vehicle state polling, all data hooks |
| i18n | next-intl v4 | 5 locales: `ro` (default), `en`, `de`, `fr`, `hu` |
| Styling | Tailwind CSS v4 + shadcn/ui | dark-only theme (`forcedTheme="dark"`) |
| AI / OCR | Anthropic Claude (`@anthropic-ai/sdk`) | `claude-sonnet-4-6` vision; **only `ANTHROPIC_API_KEY`** |
| Payments | Stripe (`stripe` v22) | checkout, portal, webhooks |
| Maps | Leaflet + react-leaflet (+ markercluster) | charger map, trip map |
| Push | `web-push` | VAPID web push notifications |

**External services:** Anthropic Vision (OCR), Stripe (billing), Supabase (DB/storage), Cloudmailin (inbound email), WhatsApp media inbound, OSRM / ORS / TomTom (routing), Nominatim + Photon (geocoding), Open-Meteo (weather), BNR (RON exchange rates), Tibber (optional live tariffs), OpenChargeMap / Overpass / BNetzA / NDW / IRVE / Austria ArcGIS / TomTom / ChargePrice (charger data), Resend + Twilio (notification channels), Tesla Fleet API (dormant).

---

## App map

Dashboard pages live under `src/app/(dashboard)/` (auth-gated layout):

| Route | Page | Feature |
|-------|------|---------|
| `/dashboard` | Main vehicle dashboard | live SOC, range, location, cards |
| `/garage` | Garage | add / list / deactivate vehicles |
| `/charging` | Charging | charge ring, limit slider, scheduled charging, session history |
| `/commands` | Commands | remote vehicle commands |
| `/costs` | Costs | OCR cost dashboard (Energie + Auto tabs) |
| `/documents` | Documents | per-vehicle document vault |
| `/insights` | Insights | savings, CO₂, activity, battery health, efficiency |
| `/energy` | Energy | tariff prices + smart-charge timing |
| `/charging-map` | Charging map | station map browser |
| `/map` | Unified map | station browser (Explore) + trip planner (Plan). `/trip` redirects here |
| `/settings` | Settings | locale, currency, home, tariff, vehicles, billing, notifications, account |
| `/about-data` | About your data | privacy / data transparency page |

Public pages outside the dashboard group: `/` (landing), `/pricing` (product), `/login`, `/register`.

Nav: desktop `Sidebar` (sections Vehicle / Costs / Planning + Settings/About); mobile `BottomNav` (Car · Map · Charging · More) with a `SlideUpMenu` "More" sheet for secondary destinations.

---

## 1. Authentication

**What:** Email/password and Google sign-in via NextAuth v5. Sessions are JWT; the JWT callback resolves the Supabase `auth.users` UUID at sign-in and bakes it into the token (bridged by `ensureSupabaseUserId`). Write routes (tariffs settings, vehicle PATCH/DELETE) re-resolve via `ensureSupabaseUserId` for safety.

**How to use:** UI `/login`, `/register`. API: `POST /api/auth/register` (creates Supabase auth user, IP rate-limited 5/hr), `GET/POST /api/auth/[...nextauth]` (NextAuth handlers).

**Deep links:** the `(dashboard)` layout sends anonymous visitors to `/login?callbackUrl=<path>` (path read from the `x-pathname` header set in `src/proxy.ts`). `LoginForm` validates `callbackUrl.startsWith("/")` before `router.replace()`, so an off-origin value is ignored. This is what makes bookmarks into `/trip` and `/map?mode=plan` survive sign-in.

**Key files:** `src/lib/auth.ts`, `src/app/api/auth/register/route.ts`, `src/lib/supabase/ensure-user.ts`, `src/components/auth/LoginForm.tsx`.

**Dependencies:** NextAuth, Google OAuth, Supabase Auth.

---

## 2. Vehicles / Garage

**What:** Add, list, deactivate, and delete vehicles. New vehicles are created in **mock** mode (`data_source: "mock"`) and seeded with an initial snapshot. Free tier is capped at 1 active vehicle (`canAddVehicle`). Deactivation soft-deletes (`is_active = false`) preserving all data; deletion is a hard `DELETE` with confirmation. When `LIVE_INTEGRATIONS` is unset the garage empty state offers "Add demo vehicle" as the single primary CTA (the dead Tesla-connect button is hidden). The Add Vehicle modal includes an optional VIN field — `decodeTeslaVin` parses model/variant/year client-side to auto-fill the dropdowns (VIN is never sent to any API).

**How to use:** UI `/garage` (card `⋮` menu → Deactivate) and Settings → Vehicles (active rows + collapsible inactive list with Reactivate / Delete). API: `GET /api/vehicles` (list, user-scoped; `?include_inactive=true` returns inactive too, with `scenarioId` for mock vehicles), `POST /api/vehicles` (add mock vehicle + seed snapshot), `GET/PATCH/DELETE /api/vehicles/[vehicleId]` (PATCH accepts `is_active` and `scenarioId`; reactivation guarded by `canAddVehicle`).

**Key files:** `src/app/api/vehicles/route.ts`, `src/app/api/vehicles/[vehicleId]/route.ts`, `src/lib/mock/seed.ts`, `src/lib/subscription.ts`, `src/lib/brands/tesla/vin-decoder.ts`, `src/components/onboarding/AddVehicleModal.tsx`, `src/components/garage/VehicleCardMenu.tsx`, `src/components/settings/InactiveVehiclesList.tsx`, `src/hooks/useVehicles.ts`.

**Dependencies:** Supabase. Tesla Fleet API only when a vehicle is connected live.

### Scenario switcher (demo vehicles)

Lets users change a mock vehicle's simulated driving behaviour without losing odometer continuity. On switch the `mock_vehicle_state` row is reseeded from `createInitialSnapshot` while the odometer carries over. Valid scenarios: `commuter`, `weekend-errands`, `road-trip`, `vacation`. API: `PATCH /api/vehicles/[vehicleId]` with `{ scenarioId }` (400 if vehicle is not `data_source === "mock"` or the ID is invalid). Key files: `src/components/settings/ScenarioPicker.tsx`, `src/lib/mock/scenarios.ts`, `src/lib/mock/seed.ts`.

### Global vehicle context

A localStorage-persisted React context (`VehicleContext`, key `flux:selectedVehicleId`) replaces URL-param vehicle switching. Single-vehicle users see only the car name; multi-vehicle users get a switcher in TopBar, Sidebar, and the mobile SlideUpMenu. Selection persists across navigation and refresh. Key files: `src/contexts/vehicle.tsx`, `src/app/(dashboard)/layout.tsx`, plus all page clients that read `selectedVehicleId`.

---

## 3. Dashboard (live vehicle state)

**What:** Real-time vehicle state — SOC, range, location, climate, doors/windows, tires, software, scores, battery health, weather-derated range. Polls every 30 s. A "Live" badge dot pulses while a background refetch is in-flight; mobile pull-to-refresh (`usePullToRefresh`, 70 px threshold on the `<main>` scroll container) triggers an immediate refetch. SOC and odometer are clamped/guarded so a corrupt JSONB value renders `—` rather than a giant number; the location chip shows a human-readable city via `mockLocationLabel`. A first-run onboarding overlay (`OnboardingOverlay`, `localStorage["flux-onboarding-v2"]`) and a dismissible getting-started checklist greet new users.

**How to use:** UI `/dashboard`. API: `GET /api/vehicles/[vehicleId]/state` (rate-limited, ownership-checked; live → Tesla `/vehicle_data`, mock → `tick(snapshot)`), plus `GET .../battery-health` and `GET .../weather`.

**Key files:** `src/hooks/useVehicle.ts`, `src/app/api/vehicles/[vehicleId]/state/route.ts`, `src/lib/mock/engine.ts`, `src/hooks/usePullToRefresh.ts`, `src/lib/mock/location-label.ts`, `src/components/vehicle/*` (StatsGrid, BatteryHealthCard, DoorsWindowsCard, TirePressureCard, WeatherRangeCard, ScoresCard, SentryDashcamCard, SoftwareCard, CommandPanel), `src/components/onboarding/{OnboardingOverlay,GettingStartedCard}.tsx`, `src/app/(dashboard)/dashboard/dashboard-client.tsx`.

**Dependencies:** Supabase, Tesla Fleet API (live), mock engine (default), TanStack Query, framer-motion.

### Battery state-of-health API

`GET /api/vehicles/[vehicleId]/battery-health` returns `{ date, sohPct }[]` from `battery_health_history` (ownership-checked). Backfilled by `recordBatteryHealth` (called from the state route). Displayed by `BatteryHealthCard`.

### Weather & range derating API

`GET /api/vehicles/[vehicleId]/weather` returns weather at the vehicle's last-known location and a `derating` object. The model is piecewise-linear, calibrated against real cold-weather data: 15→0°C at −1%/°C; 0→−10°C at −1.5%/°C; below −10°C at −2%/°C. Trip planning uses real Open-Meteo data (section 12); this dashboard endpoint uses the mock weather provider. **Known gap:** no elevation/altitude derating. Key files: `src/app/api/vehicles/[vehicleId]/weather/route.ts`, `src/lib/external/weather/{providers/mock-weather.ts,derating.ts}`.

---

## 4. Charging

**What:** Charge ring (`CircularProgress`), charge-limit slider, scheduled-charging toggle + time, and session history. Charge limit / scheduled charging are issued through the command system (section 5). Scheduled charging persists: `VehicleState` carries `scheduledChargingEnabled` + `scheduledChargingStartMinutes`, the mock engine persists them, and `/state` returns them so the toggle survives reloads (Save gated on `isPending` only — works for mock users). History rows prefer `cost_ron` (converted via `fromRON`) over `cost_eur`, and format dates with the app locale.

**How to use:** UI `/charging` (server passes the 20 most recent `charging_sessions` rows; live state fetched client-side via `useVehicle`). API: `POST /api/vehicles/[vehicleId]/charging-history` (live → `fetchTeslaChargingHistory`, mock → simulated sessions). The manual "Sync from Tesla" button toasts on failure.

**Key files:** `src/app/(dashboard)/charging/{page.tsx,charging-client.tsx}`, `src/app/api/vehicles/[vehicleId]/charging-history/route.ts`, `src/lib/tesla/charging-history.ts`, `src/types/vehicle.ts`.

**Dependencies:** Supabase, Tesla Fleet API (live), `CircularProgress`/`GlassCard` design system.

---

## 5. Commands (remote control)

**What:** Remote commands: lock/unlock, climate on/off + temp, honk, flash, charge limit/amps, start/stop charging, charge port open/close, vent/close windows, sentry on/off, remote start, schedule charging/departure, precondition max, and `share_navigation` (Send to Tesla → maps to Tesla `navigation_gps_request`). Every command is gated on `BrandCapabilities`. `useVehicleCommand` applies optimistic cache updates (lock/unlock, climate, charging, set_charge_limit) with rollback on error, redirects to `/login` on 401, and maps failures to stable i18n keys (`commands.error_rate_limit`, `error_vcp_required`, `error_proxy_missing`, `error_not_supported`) so raw Tesla Fleet text never leaks.

**A revoked grant is detected on the data call, not only on refresh.** Revoking at tesla.com invalidates the access token immediately, but the stored row still has a future expiry — so `getValidAccessToken` returns the dead token without refreshing and raises no `TeslaAuthError`. `fetchVehicleData` now maps Tesla's **401** (and **403**, which on a data endpoint means a scope was never granted) to `TeslaAuthError`, so the route answers 409 and the dashboard shows "access revoked → reconnect" instead of "check your connection". `sendVehicleCommand` does the same on 401. Pinned by tests in `src/lib/tesla/__tests__/map-vehicle-data.test.ts`.

**`virtual_key_paired` finally means something.** The column has existed since migration 008 with a `useVirtualKeyPair` hook and a PATCH endpoint, and nothing ever read or wrote it. It is now set `true` the first time the car accepts a signed command — the only proof of pairing available, since Tesla exposes no way to ask — so the dashboard prompts a live car that has never had one work, and stops once one does.

**Virtual Key pairing lives in the app, not only in `/debug`.** The URL is per **domain**, not per vehicle — one link pairs every car — but each car must be approved individually by whoever sits in it, so an admin-only panel was the wrong home. The dashboard shows it as a card under the quick actions, and only after a command has actually been refused with `VCP_REQUIRED`: Tesla offers no way to ask whether a car is paired, so a permanent prompt would be clutter for everyone who already did it. **There is no unpair API** — removal is the car's Locks screen, or revoking the app under Tesla account security, which immediately ends command access. `DELETE /api/tesla/connection` does the latter.

**Two causes behind one Tesla error.** `412 Vehicle Command Protocol required` means either "nothing signed this command" or "signed, but the car has not paired the key". The routes split them on whether `TESLA_PROXY_BASE_URL` is set — `PROXY_NOT_CONFIGURED` (operator deploys the proxy) vs `VCP_REQUIRED` (owner pairs the Virtual Key on their phone). One message covered both and named the Virtual Key, which is the wrong fix for the commoner case. `/debug` → "Go live with Tesla" builds the pairing link from `TESLA_REDIRECT_URI`'s host via `teslaVirtualKeyUrl()`.

**Signing proxy (`tesla-proxy/`).** Deployable on **Coolify** (`docker-compose.yaml`, one secret to fill in) or **Fly** — see `tesla-proxy/README.md`. It runs two processes on purpose: `tesla-http-proxy` only speaks TLS (upstream omitted an `--insecure` flag deliberately) while both platforms terminate the public certificate at their edge and forward plain HTTP, so pointing them at each other yields a bare `400`. The signing proxy binds loopback `127.0.0.1:8443` with a self-signed cert and Caddy publishes plain HTTP on `$PORT` in front of it; verification is skipped only on that loopback hop. Needs a publicly reachable hostname with a valid certificate, because the callers are Vercel functions with no fixed egress IPs.

**The proxy URL must be https.** `teslaProxyBaseUrl()` throws on a plaintext `TESLA_PROXY_BASE_URL` instead of using it, because every command sends the driver's live Tesla access token in an `Authorization` header — a token that can unlock and start the car — and over http that crosses the internet readable. Coolify's generated hostname arrives as `http://` until TLS is switched on for it, so this is the realistic mistake. Loopback is exempt for local development. `/debug` surfaces it as a warning and marks the `TESLA_PROXY_BASE_URL` step unmet, rather than letting it be discovered when a command fails.

**Getting the signing key in.** `TESLA_PRIVATE_KEY_FILE` (a mounted file) is preferred over `TESLA_PRIVATE_KEY` (raw PEM or single-line base64); the file wins when both are set. A PEM is five lines, and both env-var routes mangle that — a `.env` holds one line per variable, so a pasted PEM arrives **empty**, and Coolify additionally injects each env var as an `ARG` with its value as the default, printing it in the deployment log. The entrypoint validates with `openssl ec` and reports empty, unreadable-mount and not-a-key separately, so the log names the actual fault instead of blaming the key.

**Commands reflect the car, and pairs are one control.** The first version of `AllCommands` rendered a button per command, so Sentry on / Sentry off sat side by side looking identical, nothing changed appearance after a command succeeded, and the panel could not answer the question it exists for — did that work. Opposing pairs (`start`/`stop_charging`, `vent`/`close_windows`, `activate`/`deactivate_sentry`, `precondition_max` on/off) are now single stateful toggles driven by `VehicleState`, carrying the app's existing active treatment. `precondition_max` had **no off control at all** — the plumbing existed in the command map and the mock engine and no button reached it, so max defrost could be started and never stopped. `lock`/`unlock` and `climate_on`/`climate_off` were removed from the grid: `CommandPanel` owns them, and rendering both meant two independent mutations for one command 40px apart.

**Values are tapped, not dragged.** Charge limit and charging current are `Chip` rows of their real values (50–100 in tens; Tesla's 5/8/12/16/24/32/40/48). A range input gave 27px of travel per 5% inside a vertically scrolling page, which iOS frequently reads as a scroll. Tapping a value *is* the command, so the Apply step disappears with it. Cabin temperature keeps a control — a ±stepper with two 44px targets — because "one more degree" is meaningful there. Every remaining Apply button is `bg-primary`: `bg-secondary` on a card is roughly 1.25:1 in the dark theme, so the one control that committed the value was invisible in daylight.

**Controls seed from the car, or show a skeleton.** Temperature opened at a hardcoded 21 °C and scheduled charging at 23:00 while `driverTempC` and `scheduledChargingStartMinutes` both exist — a driver checking a 01:00 schedule saw "23:00", assumed it was wrong, and one tap made it wrong. Nothing renders a fabricated default now.

**All 22 commands are now reachable.** Eighteen of them were mapped, capability-flagged, rate-limited and audited end to end, and had no button anywhere: `CommandPanel` rendered exactly four (lock/unlock, climate, honk, flash). `AllCommands` on `/commands` adds the rest, grouped Access / Charging / Climate / Windows / Security, with sliders for charge limit (50–100 %), charging current (1–48 A) and cabin temperature (15–28 °C), time pickers for scheduled charging and departure (sent as minutes past local midnight), and an address box for `share_navigation` that resolves through `/api/geocode` because Tesla's `navigation_gps_request` takes coordinates, not text. `unlock` and `remote_start` keep the confirmation step.

The dashboard reaches the same set through a fourth quick-action button that expands `AllCommands` in place. `/commands` alone was not enough: on a phone it sits two taps inside the "more" overflow, so the app looked like it could do three things. Expanding beats navigating away from the screen showing the battery you are deciding against.

**Not every command can go through the signing proxy.** The proxy switches on the command name and answers `400 invalid_command` locally — without contacting Tesla — for anything it does not implement. `navigation_gps_request` is one: `pkg/proxy/command.go` handles `navigation_request` (returning `ErrCommandUseRESTAPI`, which the proxy then forwards) and has no case for the GPS variant. So "send to navigation" could never work on a proxied car. `CommandEntry` now carries `signed?: false`, `share_navigation` sets it, and `sendVehicleCommand` routes those straight to Tesla's REST endpoint addressed by numeric id. Nothing is lost: Tesla's own note in that file is that sharing endpoints "often require server-side processing, which prevents strict end-to-end authentication".

**Command routing has a test now** (`src/lib/tesla/__tests__/command-routing.test.ts`, 52 cases). It asserts URL, vehicle tag and body for every entry in `TESLA_COMMAND_MAP`, with and without `TESLA_PROXY_BASE_URL`. This decision had broken twice with nothing to catch it — commit `f08b316` sent the numeric id to a proxy that only accepts a 17-character VIN, and `share_navigation` above. Verified to fail without the fix.

**403 on a command is an auth error**, matching what the data path already did. The branch claimed the same reasoning in a comment while checking only 401; on a command endpoint a 403 means the grant never carried the scope, which no retry fixes.

**Window commands and coordinates.** `window_control` takes `lat`/`lon` as a proximity check on **Tesla's REST endpoint** — it closes windows only for a caller near the car, and `0, 0` fails that for `close`. **Through the signing proxy they are ignored entirely**: the proxy reads only `command` and calls `VentWindows`/`CloseWindows`, under an upstream comment saying coordinates are not required for vehicles on this protocol. The UI passes the car's own position, which matters on the direct path and is inert on the signed one. An earlier version of this entry claimed `0, 0` was why closing windows failed on a proxied car — that was wrong, and no such failure was ever observed.

**How to use:** UI `/commands` (full set) and `CommandPanel` on the dashboard (quick row). API: `POST /api/vehicles/[vehicleId]/commands` (UUID validate → rate limit → auth → ownership → capability check → live `sendVehicleCommand` or mock `applyCommand`). Adding a command: see the checklist in `CLAUDE.md`.

**Key files:** `src/app/api/vehicles/[vehicleId]/commands/route.ts`, `src/lib/brands/{command-map.ts,tesla/command-map.ts}`, `src/lib/mock/engine.ts`, `src/components/vehicle/{CommandPanel,AllCommands}.tsx`, `src/hooks/useVehicleCommand.ts`, `src/lib/api/vehicles.ts` (`shareNavigation` helper unifies the share_navigation + optional precondition_max sequence).

**Refresh-token single-flight now spans instances.** Tesla rotates the refresh
token on use, so two lambdas refreshing at once do not merely waste a call — the
loser writes a token Tesla has already invalidated, and the next refresh fails
`invalid_grant`, which reaches the driver as "reconnect your Tesla". The guard
was a `Map` in module scope, which is empty in the instance that races the one
holding it: `/state`, `/commands` and the cron each run in a different lambda.
A Redis `SET NX` with a 15 s TTL now fronts it; a caller that loses the lock
waits for the fresher row to appear (250 ms → 4 s) instead of making its own
call. Best-effort in both directions — no Redis configured means the previous
behaviour exactly, and a waiter that times out refreshes anyway, because a stuck
lock must never be able to lock someone out of their car.

**Per-command argument bounds.** `args` is an open record, so
`set_charge_limit` with `percent: 3`, negative amps, or a 40 °C cabin were built
into a request and sent. `ARG_BOUNDS` in the commands route validates the
commands that carry a number (percent 50–100, amps 0–48, temp 15–28, schedule
minutes 0–1439, navigation lat/lng) and answers 400. The car should not be the
thing validating this.

**Command errors are classified by body, not only by status.** Tesla answers **403** both for a missing scope and for `Vehicle Command Protocol required`. Treating every 403 as `TeslaAuthError` shadowed the VCP split entirely, because `commands/route.ts` checks `instanceof TeslaAuthError` before it string-matches — so an operator who simply had not deployed the signing proxy was told to re-authorise Tesla, which cannot fix it. `sendVehicleCommand` now checks the body first. Pinned by `src/lib/tesla/__tests__/command-errors.test.ts`, which asserts the classification *and* the route's branch order, since the defect lived in the interaction between the two.

**One argument name per command.** `args` is `Record<string, unknown>` from the button to the Tesla request body, so a UI sending `{limitPct}` to a builder reading `args.percent` type-checks and fails at runtime. It did: `/charging` sent `limitPct`, `TESLA_COMMAND_MAP` read `percent ?? 80`, and **every live charge-limit change reached the car as 80%** behind a success toast. The mock engine also read `limitPct`, so the simulator and its unit test agreed with the UI and all three were wrong about the car. Standardised on `percent` (Tesla's own field name) across `charging-client`, `mock/engine`, `useVehicleCommand` and the tests, with `src/lib/brands/__tests__/command-args.test.ts` asserting that the Tesla body builder and the mock engine respond to the same key — neither alone can catch a rename.

**Shared: `ConfirmCommandDialog` + `SENSITIVE_COMMANDS`** (`src/components/vehicle/ConfirmCommandDialog.tsx`). The dialog was byte-identical in two components and the sensitive-command set existed in *three* places, the third being `security-alert.ts`, which exports `isSensitiveCommand()` but imports the Supabase admin client so no component can use it. A security-relevant list whose natural home is the server copy would have drifted with the UIs left behind.

**`src/lib/time.ts`** — `minutesFromMidnight` / `minutesToHhmm`. Three screens converted `<input type="time">` to Tesla's minutes-past-midnight independently, with three different malformed-value fallbacks. One turned a cleared input into `0`, silently scheduling charging for midnight; it returns `null` now and the Apply button is disabled.

**Not draining the battery.** Every poll of a linked car is a `vehicle_data`
call, and `fetchVehicleData` answers a 408 by sending `wake_up` — so an open tab
keeps the car awake, and a Tesla that never reaches deep sleep loses roughly ten
times more charge per idle day. Four things stop that:

1. TanStack does not run intervals while the tab is hidden, so a backgrounded
   phone or a buried tab polls nothing at all.
2. `useVehicle` stops polling after **10 idle minutes** (`IDLE_PAUSE_MS`) — for a
   focused tab nobody is touching, which is the case the browser cannot detect.
   A deliberate touch or keypress resumes it; a `visibilitychange` does not.
3. A failed poll stops the interval instead of retrying every 30 s: an
   unreachable car is asleep, out of signal or unlinked, and each retry would
   wake it. The error card's Retry is the way back.
4. Screens that need a value rather than a stream (the trip planner) pass
   `poll: false` and never start an interval.

A pause must also actually stop polling, and two things defeated it. `armIdleTimer()` ran unconditionally in an effect whose deps include `active`, so pressing "let it sleep" re-armed the countdown on an already-paused hook; ten minutes later it set `pausedByIdle`, and the next tap auto-resumed — the control survived exactly ten minutes and then silently started waking the car with the indicator back to green. And `refetchInterval` is scheduled **per observer, not per query**: `useVehicleNotifications`, `useSmartChargeNotifications` and `SmartChargeCard` each mounted their own `useVehicle` on the same key beside the pause button, so the dashboard kept polling regardless. Those three pass `poll: false` now — they read state, they are not pollers.

The `live` parameter that gates 2–3 **defaulted to `false`**, and only the
dashboard and the map passed it — `/commands`, `/charging`, `/insights` and the
energy cards each polled a real car every 30 s with no idle cut-off. It defaults
to `true` now: an opt-in protection that every call site has to remember is not
a protection. The dashboard additionally shows a manual "let it sleep" control
(`SleepControl`), and that pause is sticky — only idle pauses auto-resume.

**Where is my car.** The dashboard location row is tappable and opens
`/map?lat=…&lng=…&car=1`. That mode is framed for walking, not browsing:

- `FitCarAndWalker` fits the car and the walker together with padding, capped at
  zoom 17 — the default zoom 10 is tens of kilometres across, right for finding
  chargers and useless for finding a car. With no fix yet it drops to zoom 17 on
  the car alone. `CenterOnUser` and `FitStations` stand down so nothing fights it.
- Geolocation is requested with `enableHighAccuracy` and a 10 s timeout instead
  of the 3 s coarse fix used for browsing, and it does **not** re-centre — a
  network fix landing a second later would yank the map off the framing.
- A dashed green line joins the two. Deliberately straight and dashed: it is a
  bearing and a distance, not a route. A solid line would promise a footpath
  nothing computed.
- A banner shows the distance (`haversineMeters`, rounded to 10 m under a
  kilometre) and hands walking directions to the phone's maps app, which knows
  about crossings and one-way footpaths. A denied or failed fix says so rather
  than promising indefinitely that it is still looking.
- `fitBounds` padding is asymmetric (`175` top, `96` bottom): the banner and
  mode card cover the top ~160px, so uniform padding put the northern pin
  behind the banner announcing how far away it was. The locate button also
  stops re-centring in this mode — it flew to zoom 11 and `FitCarAndWalker`
  will not re-fit coordinates it has already handled, so there was no way back.

Reading the parameters into initial state rather than an effect means panning
away is not undone on re-render.

**Dependencies:** Tesla Fleet API (live, needs VCP proxy for post-2021 cars), mock engine (default).

---

## 6. Costs & OCR

**What:** Upload or email energy bills / charger receipts. Claude Vision (`claude-sonnet-4-6`) extracts provider, period, kWh, cost, and per-field confidence. Costs are converted to RON (BNR exchange rates), attributed to a vehicle (home-bill share vs public-receipt session match), and aggregated into cost-per-km and a petrol comparison. Confidence below `0.7` flags `needs_review` (missing confidences default to 0). Document types include energy bills, public receipts, **service** and **parking** (no `valid_until`; processor uses `valid_from`/now as the exchange-rate reference). Car-document types route to the vault (section 8) instead of `energy_costs`. The energy-cost creation logic (currency, attribution, session match, insert) is factored into `createEnergyCostRecord(documentId, vehicleId, parsed)` so it can be reused. **Energy receipt uploaded to the vault:** when a `home_bill`/`public_receipt` is uploaded via the document vault (`source: "vault-upload"`) it is NOT added to costs automatically — it is parked (`needs_review`) and the vault shows an "Add to costs?" card; confirming calls `POST /api/vehicles/[vehicleId]/vault/[documentId]/add-to-costs`, which creates the cost (guarded against duplicates) and moves the doc out of the vault. The card also has a "Not now" button that calls `POST /api/vehicles/[vehicleId]/vault/[documentId]/dismiss`, which changes `source` to `"upload"` so the prompt disappears without creating a cost record or deleting the file.

**How to use:** UI `/costs` — split into **Energie** and **Auto** tabs (KPI chips, monthly bar chart, document timeline; FAB toggles the upload card). Manual entry: Auto tab → Add manually → `POST /api/vehicles/[vehicleId]/vault` with `source: "manual"`. API:
- `POST /api/documents` — file upload (10 MB max; processes in background via `after()`); `GET /api/documents` lists with signed URLs (user-scoped + ownership-checked; stuck docs >5 min map to `error: processing-timeout`).
- `GET/DELETE /api/documents/[documentId]`.
- `POST /api/documents/recover` — claim unmatched documents.
- `GET /api/costs` — aggregation (total, home/public split, `costPerKmBlended`, petrol comparison, monthly trend; `homeKwh`/`publicKwh` both use `vehicle_kwh_attributed ?? total_kwh ?? 0`). Every RON figure it returns is already this vehicle's share — see below. `GET /api/costs/export` — CSV.

**Constants:** `PETROL_PRICE_RON = 7.5` (static RO national average; BNR has no fuel rate), `PETROL_L_PER_100KM = 7`.

### The OCR pipeline has tests now

It is the paid product and it had none. The boundary being tested is the one with
a non-deterministic system: whatever the model returns arrives at a zod schema,
and the pipeline's job is to turn a good response into a correct record and any
other response into something **visibly incomplete** — never into something
plausible and wrong, because a document filed `done` with a field quietly missing
is one nobody looks at again. The rule throughout: *every field is either right,
or the document is marked for review.*

`document-parser.ts` now exports `parseEnergyResponse`, `parseCarResponse` and
`stripJsonFence`, so the schemas are reachable without an API call — behind one
they were untestable, so they were untested.

**The corpus** (`__tests__/fixtures/extractions.ts`) is the JSON the extractor
returns for documents this app meets: a Romanian RCA, an ITP with a mileage, a
service invoice printing two readings, a UK MOT in miles, a dashboard photo, a
combined gas-and-electricity bill, a euro fast-charge receipt, a bank statement
that must be turned away — plus responses malformed the way a model malforms
them: no confidence block, confidences as strings or above 1, an unknown
category, an unknown document type, a mileage that is really the invoice total.
Every payload is invented; **no real policy number, plate or person is in that
file, and none may be added.**

**What it does not test is the model's reading accuracy.** That needs real
documents and real API calls. So the honest claim is: the pipeline's *handling*
of extraction output is verified, the extraction itself is not — and 39
assertions cover the former.

**Two defects surfaced while writing them:**

- **A misread date discarded the whole extraction.**
  `new Date("2026-13-45").toISOString()` throws, deep inside the cost-record
  writer, so one bad digit filed the document `error` and lost the expiry date,
  the amount and the provider with it. Dates are now nulled individually and the
  document goes to `needs_review` — which is fixed in a second, where `error`
  means uploading again.
- **A date that does not exist became a different date.** JavaScript rolls
  `2026-02-30` over into March 2nd rather than refusing it. On the `valid_until`
  of an insurance policy, two days is the difference between covered and not, so
  a plain date must now round-trip (February 29th still passes in a leap year).

**Key files:** `src/lib/ai/document-parser.ts`,
`src/lib/ai/__tests__/document-parser.test.ts`,
`src/lib/ai/__tests__/fixtures/extractions.ts`,
`src/lib/costs/__tests__/confidence.test.ts`, `src/lib/costs/processor.ts`
(`isVehicleDoc` is exported to be tested — it is the fork that decides vault vs
cost vs review).

### `energy_costs.cost_ron` means one thing

**This vehicle's share of the document, in RON.** Already attributed — reading
code must not multiply by `vehicle_kwh_attributed / total_kwh` again.

Four writers disagreed about that column and nothing could tell, because each
put a plausible number into a money column and each was locally consistent. The
pipeline wrote the attributed share; `/api/costs` re-applied the ratio on top,
so **a home bill where the car took 30% was counted as 9%**; a manual edit
overwrote it with the entire household bill; the demo seeder did the same, which
is why every demo car's cost per kilometre was about double its own charging.

Attributed wins because choosing it loses nothing: `original_amount ×
exchange_rate` is the document as issued and stays on every row. The reverse does
not hold — a figure that must be recomputed at each read site is a figure that
*will* be recomputed differently at each read site.

Migration `054` writes the meaning onto the columns themselves (including
`charging_sessions.cost_ron`, which is a session's **full** cost — one consumer,
no share to take — so the two stop being read as the same thing).
`cost-ron-meaning.test.ts` reads all four writers together in 14 assertions; six
of them fail against the code as it was.

**Three more defects fell out of the same decision:**

- **The savings chip and the cost/km chip no longer use different bases.** There
  was a `totalCostRon` and an `attributedTotalCostRon`, so one screen could show
  a cost per kilometre that did not reconcile with its own petrol saving. There
  is one total now.
- **`costPerKmHome` / `costPerKmPublic` are gone.** Each divided one source's
  cost by **all** the kilometres driven, which is that source's contribution to
  the blended figure wearing a name it cannot support. Splitting it honestly
  needs the kilometres driven on home energy, and nothing records which electrons
  moved a car. Both were unused.
- **The kilometres a paying customer actually has.** This route only ever looked
  at `trips`, and a car nothing reads has none — the Tesla integration is
  withdrawn and derivation needs telemetry. So `totalKm` was 0 for precisely the
  people who pay, every cost-per-kilometre figure was null for them, and the
  screen said "no data" about a car whose mileage the driver had typed in twice.
  It now reads `odometer_readings` too (last minus first, two minimum — one
  reading is a position, not a distance) and **prefers them over trips**: a
  reading is what the driver saw on the dashboard, a derived trip is an inference
  from snapshots.
- **The day lost at the period edge.** `lte("started_at", "2026-09-30")` compares
  against midnight, so the last day's kilometres vanished while its costs stayed
  and cost/km came out high for no visible reason (`endOfDay()`). And a billing
  period is a span, so the window test is now overlap: an Aug 15 – Sep 15 bill
  used to disappear from September entirely, leaving a month of kilometres with
  no cost against them — which reads as free driving, not as a missing bill.

**Key files:** `src/lib/ai/document-parser.ts`, `src/lib/ai/prompts/{document-extraction,car-document-extraction}.ts`, `src/lib/costs/{processor,attribution,session-matcher}.ts`, `src/lib/costs/__tests__/cost-ron-meaning.test.ts`, `supabase/migrations/054_cost_ron_means_one_thing.sql`, `src/lib/external/bnr/client.ts`, `src/app/api/costs/route.ts`, `src/app/api/documents/[documentId]/route.ts`, `src/app/(dashboard)/costs/costs-client.tsx`, `src/components/costs/{IngestCard,DocumentStatusCard}.tsx`.

**Dependencies:** Anthropic Vision, Supabase Storage, BNR exchange-rate XML.

---

## 7. Document ingestion (email + WhatsApp)

**What:** Each vehicle has an auto-generated inbound email address. Cloudmailin forwards attachments via webhook; the document is stored and queued for OCR. A parallel WhatsApp media webhook feeds the same pipeline.

**How to use:**
- `POST /api/documents/inbound-email` — authenticated by the **`x-webhook-secret` header only** (env `EMAIL_WEBHOOK_SECRET`); fails closed (503) if unset. The `?secret=` query-param fallback was removed. Vehicle resolved by `+subaddress` short-ID → user email local part → sender email → subject nickname; unmatched docs go to `unmatched/` for recovery.
- `POST /api/documents/inbound-whatsapp` — HMAC-secured WhatsApp media ingest. Configured via `WhatsAppPhonePicker` in settings.

**Key files:** `src/app/api/documents/{inbound-email,inbound-whatsapp}/route.ts`, `src/lib/costs/vehicle-email.ts`, `src/lib/costs/processor.ts`.

**Dependencies:** Cloudmailin (also accepts Mailgun / SendGrid multipart), Supabase, Anthropic Vision.

---

## 8. Per-vehicle Document Vault

**What:** Stores any vehicle- or driver-related document per vehicle. Known specific types (RCA & CASCO, ITP, rovinieta, vignettes, bridge/highway tolls, car tax, service, tires, fuel, parking, etc., plus `talon` — permanent / no expiry) are recognised directly. **Everything else is still handled** via a two-field model returned by OCR: a free-text `label` (short human-readable name in Romanian, e.g. "Carte Verde", "TÜV Germania", "Permis de conducere", "Constatare amiabilă") and a `category` for grouping (`insurance`, `registration`, `inspection`, `tax`, `toll`, `operating`, `maintenance`, `financing`, `incident`, `driver`, `other`). This covers EU-wide and driver documents that aren't in the fixed type enum without per-type code changes. Claude Vision OCR also extracts plate, validity dates, issuer, amount, `seria_polita` and `bonus_malus`. Expiry status (days remaining, expired flag) is computed per document. Bank transfers and non-vehicle docs classify as category `other`. Romanian insurer detection includes Grawe, Certasig, Axeria, plus insolvent-insurer flags.

**How to use:** UI `/documents` — vehicle selector; documents are grouped by category (Insurance, Inspection, Registration & papers, Taxes, Tolls, Service, Operating, Financing, Incidents & fines, Driver documents, Other) and sorted with processing docs first then newest-first. Each card shows the type/AI label, expiry status, plate, issuer, view/delete. Upload via the same `POST /api/documents` pipeline (OCR auto-classifies, runs the expert car prompt for vehicle/driver/unknown docs, and writes a `vehicle_doc_meta` row). When OCR returns no type, the client infers a category from filename keywords (shown with a `~` prefix). API: `GET /api/vehicles/[vehicleId]/vault` (returns `VaultDocument[]` with `label` + `category`, ownership-checked, rate-limited 300/hr), `POST /api/vehicles/[vehicleId]/vault` (manual entry), `PATCH /api/vehicles/[vehicleId]/vault/[documentId]` (edit metadata).

**Vault extras (on `/documents`):**
- **Coverage Shield** — SVG progress ring showing % of mandatory RO docs (RCA, ITP, Rovinieta) present and valid; lists missing/expired.
- **Calendar export (ICS)** — `GET /api/vehicles/[vehicleId]/vault/calendar` returns a `text/calendar` file of all expiry dates with 30-day and 7-day alarms.
- **Insolvent-insurer warning** — red banner when a doc was issued by Euroins România or City Insurance (`INSOLVENT_INSURERS`).
- **RCA renewal link** — when an RCA expires within 45 days, a "Compare renewal prices →" link to iasig.ro appears.

**Key files:** `src/types/costs.ts` (`DocumentType`, `DocumentCategory`, `VaultDocument` with `label`/`category`), `src/lib/ai/prompts/{car-document-extraction,document-extraction}.ts` (both prompts return `label` + `category`), `src/lib/ai/document-parser.ts` (`parseCarDocument`, `CATEGORY_VALUES`), `src/lib/costs/processor.ts` (`isVehicleDoc` category-based routing; re-runs car prompt for vehicle/driver/unknown docs), `src/app/api/vehicles/[vehicleId]/vault/{route,calendar/route,[documentId]/route}.ts` (`deriveCategory` fallback), `src/hooks/useVaultDocuments.ts`, `src/app/(dashboard)/documents/{page.tsx,documents-client.tsx}` (category grouping, filename inference), `supabase/migrations/025_vehicle_doc_meta.sql`, `030_documents_manual_source.sql`. `label`/`category` are stored inside `documents.parsed_json` — no migration required.

**Dependencies:** Anthropic Vision, Supabase Storage, TanStack Query, next-intl.

---

## 9. Energy & tariffs

**What:** Per-user electricity tariff provider; computes the cheapest contiguous charging window ("smart charge") and a daily price curve. The smart-charge algorithm only scans `fromHour..ceiling` (no backward overnight scan) and honours an optional `departureHour` constraint. Tibber prices are DST-safe (`parseLocalHour` reads the ISO `HH` field) and drop zero/missing prices (treated as "no data", not free charging).

**How to use:** UI `/energy` (`SmartChargeCard` hero, `PriceCurveChart` recharts area chart, collapsible Departure card); provider picker in `/settings`. API: `GET /api/tariffs/prices` (resolves user provider, builds forecast + recommendation), `GET/PUT /api/tariffs/settings` (read/set active provider; PUT returns 500 on upsert error).

**Key files:** `src/lib/external/tariffs/{recommend.ts,registry.ts,providers/*}`, `src/components/energy/{SmartChargeCard,PriceCurveChart}.tsx`, `src/app/(dashboard)/energy/energy-client.tsx`.

**Dependencies:** Tibber GraphQL (live, optional `TIBBER_TOKEN`). Other providers (Octopus, aWATTar, Electrica, E.ON RO, Enel RO, Hidroelectrica) are mock price curves.

---

## 10. Charger Data Platform (PostGIS)

**What:** A fast, deduplicated, confidence-scored charging-station dataset stored in **PostGIS**, fed by hybrid ingestion (lazy cache-through on request + scheduled bulk imports) from open/free sources: OpenChargeMap (global), OpenStreetMap/Overpass, **BNetzA** (Germany), **NDW** (Netherlands), **IRVE** (France, data.gouv.fr), **Austria** (ArcGIS), and **TomTom EV** (only when `TOMTOM_API_KEY` is set). ChargePrice enriches pricing. Replaces slow per-request live aggregation.

**Pipeline:** `fetchAllSources(bbox)` (sources in parallel) → `clusterChargers` (spatial ≤60 m + fuzzy operator/connector/name match; same-site force-merge at 25 m; upstream OCM per-field overwrite) → `computeConfidence` → batched `upsert_chargers_batch` RPC (content-hash skips unchanged rows). Orchestrated by `ingestArea(bbox)` / `ensureAreaFresh(bbox)` (Upstash Redis tile + country freshness). Availability (`operational`/`offline`/`stale`/`unknown`) is derived from OCM status + last-verified date (stale after 90 days). Charger tables are **shared reference data — not user-scoped** (a deliberate, documented exception to the `.eq(user_id)` rule).

**Query APIs** (auth + rate-limited `chargers` bucket, Zod-validated; return `Charger[]`):
- `GET /api/chargers?bbox=minLng,minLat,maxLng,maxLat&minKw&connector&limit` — viewport query; returns current rows immediately and refreshes stale tiles in the background via `after()`.
- `GET /api/chargers/nearby?lat&lng&radius&minKw&connector&minConfidence&limit` — `ST_DWithin` + distance sort; triggers lazy ingest.
- `GET /api/chargers/search?q&country&limit` — trigram name/operator search (DB only).
- `GET /api/chargers/[id]` — single canonical charger.
- `GET /api/chargers/stats` — session-authed; `{ totalChargers, fastChargers, lastRefresh }` for the Settings "Charger network" health card.

**Bulk imports (scheduled):** `GET /api/internal/warm?country=<cc>` (Bearer `CRON_SECRET` or `x-webhook-secret`; fails closed 503) runs `bulkImportCountry` for a covered country (ro, de, fr, at, nl, hu) from its official open-data source + OCM, deduped over a 1°×1° grid, then marks the country bulk-fresh for 48 h. Vercel crons fire per country (see `vercel.json`). `GET /api/internal/ingest-stats` returns the last 50 `ingest_runs` rows + summary for observability (same secret auth).

**Key files:** `src/lib/chargers/{types,tiles,normalize,dedup,confidence,query,repository,countries}.ts`, `src/lib/chargers/ingest/{ocm,overpass,bnetza,ndw,irve,austria,tomtom,chargeprice,bulk,index}.ts`, `src/app/api/chargers/{route,nearby,search,stats,[id]}/route.ts`, `src/app/api/internal/{warm,ingest-stats}/route.ts`, `vercel.json`, `supabase/migrations/017_chargers.sql` … `022_batch_upsert_chargers.sql`, `src/lib/chargers/__tests__/`.

**Dependencies:** Supabase (PostGIS + pg_trgm; apply migrations 017–022), Upstash Redis, official open-data APIs. Env: `OPEN_CHARGE_MAP_API_KEY` (recommended), `TOMTOM_API_KEY` / `CHARGEPRICE_API_KEY` (optional), `CRON_SECRET` and/or `INGEST_WEBHOOK_SECRET`.

**Deduplication — four mechanisms, kept disjoint so they compose.** OCM is effectively the only source along the Greece → Bulgaria → Romania corridor, and its community submissions describe one site several ways. Clustering only ever matches an *incoming* record against stored ones — it never reconciles two stored rows with each other — so every runtime rule needs a SQL counterpart to clean up rows already saved.

| Pass | Runtime rule (`dedup.ts`) | SQL cleanup | Radius |
|---|---|---|---|
| Same operator | operator similarity ≥ 0.5 | `dedupe_chargers_batch` (034) | 40 m |
| Same bay, different names | hardware agreement overrides the name conflict | `dedupe_same_site_names` (038) | 15 m |
| Brand split across fields | one row's operator appears in the other's name/operator, plus hardware agreement | `dedupe_same_site_brand` (039) | 40 m |
| Coincident coordinates | force-merge | `021` grid pass | ~11 m |

The brand rule exists because sources disagree about *which field* holds the network: OCM had one Shell forecourt as `name: "SHELL Nea Kerdilia" / operator: "NRGincharge"` and `name: "nrg - Shell" / operator: "Shell ΠΑΡΑΣΚΕΥΟΠΟΥΛΟΣ"`. Operator-to-operator similarity reads ~0.09 there, so the pair looked like two networks. Guards: only tokens ≥5 chars count, generic words (`charging`, `station`, …) are stoplisted, the shared token must be somebody's declared **operator** (a shared place name is not a brand claim), and the hardware must agree — so a 350 kW Ionity bay on a Shell forecourt is never absorbed by the host's 60 kW one. Non-Latin operator names yield no tokens in either implementation and so can never merge on this rule.

**Server logging.** `src/lib/debug-log.ts` has two entry points. `logServer(level, scope, message, context)` writes one JSON line to the platform log and nothing else — use it on request paths, where a burst of errors would bury the pipeline events in the table. `recordDebugLog(...)` does both: the same line, plus a row in `debug_logs` for the panel to show. One line of JSON rather than a prettified object because Vercel's log viewer is a text search over raw output: `"scope":"ndw"`, `"level":"error"` and `"flux":true` each find exactly the matching events, where a multi-line object matches nothing. `errorContext(err)` narrows an unknown catch value to `{ name, detail, stack }` with the stack capped at four frames.

**Which one the Tesla paths use.** `recordDebugLog`, not `logServer` — `vehicles/commands`, `vehicles/state`, `vehicles/charging-history`, `tesla/callback` and `tesla/partner`. The panel is the only screen available on a trip, and a command failing is precisely what has to be readable there; logged with `logServer` they reached Vercel only, so "check /debug → Activity" pointed at a panel that could never show them. The original worry about burying ingest events no longer applies now that the panel collapses repeats and `prune_debug_logs` caps the table at 500.

**Roadmap (`src/lib/roadmap.ts`).** The short form of `docs/TODO.md`: the handful of things between here and paying customers, each with one next action. Rendered at the top of `/debug` under "Where we are". Every milestone that can be observed from the running deployment carries a `check` resolved against the debug config, so the list cannot quietly go stale; ones that cannot are marked "manual" (dashed circle) and are the ones to review by hand. Edit this file, not the panel.

**Debug panel sections.** Four groups, in the order they get used: **🚗 Car** (Tesla go-live checklist, granted scopes, Virtual Key pairing, Tesla/vehicle logs), **⚡ Chargers** (populate, dedupe/cache maintenance, source probe, charger logs and ingest runs), **📋 Progress** (roadmap milestones, migrations), **🔧 Tools** (configuration, API caller, OCR). A single flat list meant the area being debugged was always buried under whichever one was noisiest.

**Section reports.** Each of the first three has a **Report** button producing a handful of plain-text lines — setup counts, scopes, distinct log entries with age — instead of the ~900-line JSON, which buries its own findings and is mostly irrelevant to any given question. "Raw JSON" is still there, demoted, for when the shape of the data *is* the question. The signing keypair is excluded from both.

**Debug panel layout (`/debug`, admin-only).** Opens as a status screen, not a control board: a single "next step" line (bootstrap → unapplied migrations → first unmet Tesla prerequisite), then warnings, then the charger totals. Everything else is a collapsed `Panel` with a badge saying whether it needs attention, so the page is readable on a phone — Migrations, Go live with Tesla, Configuration, Populate chargers, Maintenance (dedupe + freshness cache), Check the sources (probe **and** raw upstream response, previously two sections), Call an API route, Activity (logged errors **and** ingest runs, previously two sections), Test OCR. "Copy all" carries every panel's last result, which is how findings get shared — with one deliberate exclusion, below.

**"Call an API route" panel** summarises a non-JSON response instead of dumping it: status, content-type, byte count and a 200-character tag-stripped excerpt. A wrong `/api/` path makes Next.js render the app's HTML 404 — ~200 KB of markup, scripts and the whole locale bundle — which buried the one useful fact (the status) and made the result impossible to paste anywhere. A 404 or 405 also gets a one-line hint. GET/POST toggle, because several routes worth poking at are POST-only.

**Activity panel.** Pulls 200 log rows rather than 50, collapses repeats (grouped by `level|scope|message` with a `×N` count), and **splits by area** — "Tesla & vehicle" first, then "Charger sources". A flat list is always dominated by whichever subsystem is noisiest, which is never the one being debugged; the Tesla group renders even when empty, because "nothing logged" answers the question when you are waiting for a command failure to show up. Each entry carries a relative age and anything past 24h is dimmed, since a two-day-old error reads as current when only an absolute timestamp is shown. Ages are computed against the payload's `generatedAt`, not `Date.now()` — pure, and they do not drift while the page sits open. Ingest runs are capped at 12.

**Configuration panel** reports only non-Tesla settings. The seven Tesla env vars live in "Go live with Tesla" instead, where they appear in dependency order with what each one blocks; listing them in both places made Configuration the longest thing on the page while saying less.

**Signing-keypair generator (`POST /api/internal/debug/tesla-keypair`).** Mints the EC P-256 pair Tesla requires and returns the private half as single-line base64 plus the public half as PEM. It exists because the halves go to two different hosts and neither is a shell — from a phone the alternative is finding a machine with `openssl`. Admin-only, rate limited to 5, `Cache-Control: no-store`, generated only on an explicit press, and **stored nowhere**: not in the database, not in a log (only the fact that one was minted), and explicitly kept out of "Copy all", which is meant to be pasted into a chat. Node's `sec1` encoding is what yields `BEGIN EC PRIVATE KEY`, which is both what Tesla expects and what the proxy entrypoint checks for. The panel warns when a car is already linked, because regenerating means redoing both halves: the new public key has to be deployed and confirmed served before pressing Register, or Tesla re-fetches the old one and re-registers it over itself.

**Call an API route** runs a GET against the app from the browser with the caller's own session — a request they could already make by typing the URL, so there is no server route and none of the SSRF surface a server-side fetcher would have. Restricted to `/api/` and GET so it stays a diagnostic.

**Running a cleanup:** the debug panel's dedupe button runs 034 + 038 + 039 in a loop until they stop finding duplicates (`POST /api/internal/debug/dedupe`). All three are idempotent.

**Migration 043 keeps provenance.** Deleting a duplicate used to cascade its `charger_sources` rows away, so the survivor never learned a second source had corroborated it and its confidence stayed lower than the evidence warranted — visible as chargers outnumbering source rows (6,300, then 1,160 after the first big dedupe). Each pass now re-points the duplicate's refs to the surviving row before deleting, and recomputes `source_count` from the table instead of trusting the value `upsert_chargers_batch` wrote from the payload. Verified on a fixture: 11 chargers → 8, source refs stay at 11, and the survivors' counts rise to match. Remaining gap: in a chain longer than the merge radius the chosen neighbour can itself be deleted in the same pass, and those refs still cascade; re-ingest recovers them.

**Migration 041 is required for any of them to finish.** Each pass carries an equality predicate — `operator_id` for 034, `round(max_power_kw)` for 038/039 — and the planner preferred a hash join on it over `chargers_geo_gix`, pushing `ST_DWithin` into the join filter. On 22k rows that measured 57 s / 36 s / 381 s, all past the statement timeout, surfacing as *"canceling statement due to statement timeout"*. Rewriting the correlated `EXISTS` as `CROSS JOIN LATERAL (… LIMIT 1)` makes the subquery non-flattenable, so the planner uses the nested loop and the spatial index; 039 additionally reads the brand tokens from `operator_brand` / `site_brand` generated columns instead of calling `charger_brand_tokens()` per pair. Same rows deleted, 381 s → 0.22 s. If you add a spatial dedupe pass, use the LATERAL shape — a correlated `EXISTS` next to an equality predicate will silently lose the index.

**Migration 042** indexes `charger_sources.charger_id`. Migration 017 indexed the `(source, source_ref)` uniqueness constraint but never the foreign key, and `charger_connectors` got its index while this table was missed — so every `ON DELETE CASCADE` sequentially scanned the table. Deleting a 2,000-row dedupe batch: **1,716 ms → 25 ms**.

**Apply migrations in id order.** Most of these files are `create or replace function`, so applying an older one afterwards silently overwrites a newer definition. This happened in the field: 041 rewrote four dedupe functions, 038 was applied eight seconds later, and its slow `dedupe_same_site_names` came back — the panel showed everything "applied" while the dedupe kept timing out. `POST /api/internal/debug/migrations` now returns **409** when a newer migration is already applied, listing which ones; pass `force: true` to override deliberately.

> The legacy live-aggregation routes `GET /api/charging-map` and `GET /api/charging-stations` were **deleted** — no callers remained after the bbox charger queries replaced them. See section 23.

---

## 11. Charging map

**What:** Full-screen AmpWhere-style station browser. Pins are CSS `DivIcon` markers (SVG renders blank on mobile WebKit) wrapped in a `MarkerClusterGroup`; power-tier colours (red 350+/orange 150+/green 50+/blue <50/grey offline). The map queries the **viewport bbox** on every pan/zoom (`MoveWatcher` on `moveend`+`zoomend`, micro-move-skip, memoized markers to stop flicker) against `GET /api/chargers`. Basemap is CARTO Voyager. A floating filter bar (min power · connector) feeds the query and React Query key; a "List" button opens `StationListSheet` (distance-sorted, debounced search via `/api/chargers/search`). Tapping a pin opens `ChargerDetailSheet` (power, connectors, address, status dot with `~` estimated-availability disclaimer, Directions, and **Send to Car** when a Tesla is in the garage). Auto-locate (silent 3 s timeout) resets the query area to the user; cold/never-ingested areas show a pulsing "looking for stations" badge and poll up to 3× at 4 s.

**Send to Car:** `vehiclesApi.shareNavigation` POSTs `share_navigation` (destination) and — for non-Supercharger stations ≥50 kW — `precondition_max` in parallel. Falls back to the first Tesla in the garage (demo mode).

**How to use:** UI `/charging-map`. The page consumes `GET /api/chargers` (PostGIS); availability is simulator-derived, not a live operator feed.

**Key files:** `src/components/charging-map/{StationMap,ChargerDetailSheet,StationListSheet}.tsx`, `src/app/(dashboard)/charging-map/charging-map-client.tsx`, `src/lib/api/chargers.ts`, `src/lib/external/charging-networks/availability.ts`.

**Dependencies:** Leaflet, react-leaflet-cluster, leaflet.markercluster, sonner, the Charger Data Platform (section 10).

---

## 12. Trip planner

**What:** ABRP-style planner: routes origin → destination, inserts charging stops when weather-derated range runs low, and shows cost + petrol comparison. Uses a 10% default safety reserve (user-configurable `arrivalSocPct`, 0–50) and an 80% default charge target. Plans across **alternative roads** (TomTom → ORS → OSRM, up to 3) × **charging strategies** (`fastest` ~70% top-ups vs `balanced` ~95%), runs combinations in parallel, dedupes by `roadIndex + stop-station-ids + rounded-time`, and returns sorted `variants[]` plus a recommended `plan`. A second routing pass routes through the chosen stops so the polyline and distance reflect detours. Variant chips get semantic badges (Fastest / Fewest stops / Cheapest).

**Accuracy details:**
- **Real-road station search:** stop search points are sampled along the actual route polyline (`pointAlongRoute`), not a straight line.
- **Real charge curves:** SoC-dependent DC curve integrated per stop (`charge-curve.ts`, `TESLA_NMC_CURVE`); slow stations cap power.
- **Personal consumption calibration:** `getPersonalEfficiency` computes kWh/100km from the vehicle's `charging_sessions` + `trips` (needs ≥200 km / ≥5 kWh, plausible 8–45 kWh/100km) and feeds range, energy cost, and derating; falls back to spec.
- **Trip energy cost:** even no-stop trips show realistic energy (`tripEnergyKwh` from distance/derated-range × capacity) priced at the user's home tariff (`tripEnergyCostEur`, default ~€0.20/kWh).
- **Connector-aware scoring:** `filterUsableStations` drops offline / low-confidence / incompatible-connector / `maxKw <= 0` stations; `scoreStation` weights effective kW minus detour (`detourKm * 2`) and price penalties. Zero-coverage gaps emit a `warning` naming the km range.
- **Real weather:** `getWeatherAsync` (Open-Meteo, 30-min cell cache) drives derating.
- **Reliability badge:** OCM `DateLastVerified` / `IsOperational` → offline / stale / good / unknown badge on `StopCard` + `StationDetailSheet`.
- **Send to Tesla:** when the planned vehicle is a Tesla and the route is feasible, a button POSTs `share_navigation` with **all charging stops as waypoints** (full route in one call); `precondition_max` is automatically called at departure for any non-Supercharger DC stop. Tesla handles Supercharger preconditioning internally. A manual "Pornește precondiționare" button is always visible as a fallback. **Share route** hands the whole plan — origin, destination and every charging stop as waypoints — to the OS share sheet as a Google Maps directions link, so it can go to the Tesla app or any navigation app, and works with no Tesla linked; it falls back to copying the link where Web Share is unavailable, and fires preconditioning on the same terms as the Fleet API path. A one-time dismissable disclaimer explains the behavior difference between Supercharger and non-Tesla stops.
- **Saved routes:** users can save up to 10 planned routes (auto-named "Origine → Destinație", renameable). Entry points: bookmark button in the desktop sidebar, above the mobile search form, and in the mobile results-sheet handle — all open the same bottom sheet. Save button locks into a "saved ✓" state; only the chosen variant is persisted, with its polyline thinned to 400 points — a full-geometry 3-variant snapshot would exceed the 100 KB request cap on any real road trip. Snapshots are shape-validated on load (variants and their plans, not just the containers); an unreadable one clears the plan rather than leaving the previous route on screen. Delete uses an inline styled confirm (no `window.confirm`). Client state lives in `src/hooks/useSavedRoutes.ts` (TanStack Query). Stored in `saved_routes` table (Supabase, RLS + `user_id` index, migration 032+033). API: `GET/POST /api/saved-routes` (payload capped at 100KB, labels at 300 chars), `PATCH/DELETE /api/saved-routes/[id]`.

- **One route per origin/destination pair (migration 040).** The "saved ✓" lock was the only guard and it is set *after* the POST resolves, so two taps inside the round-trip both saved; a retry, a second tab, or re-saving a loaded route defeated it entirely. `saved_routes.route_key` is now a **generated** column — `md5` of the origin and destination rounded to 4 decimals (~11 m, so re-geocoding the same place lands on the same key) — with a unique index on `(user_id, route_key)`. `POST` upserts on it: re-saving a trip **refreshes** the stored plan and returns 200, a new route returns 201. Only a new key counts against the 10-route cap, so a driver holding ten can still refresh. The key is computed by `public.saved_route_key(...)`, called as an RPC by the API and used by the generated column, so the two definitions cannot drift. Applying 040 also deletes any duplicates already stored, keeping the most recent of each group. Client-side, a `useRef` guard closes the double-tap window synchronously (React state cannot) and all four save buttons now disable and spin while in flight.

**Corridor stations:** `fetchCorridorStations` sources stops from the PostGIS platform (per-segment bbox sampling) with an OCM fallback for non-bulk countries and a final Overpass fallback. `TripMap` also draws every charger *on the way* alongside the numbered stops — filtered to within 5 km of the driven line (the underlying query is by bounding box, which on a long trip is mostly nowhere near the road), power-tier coloured, and tapped for name and kW. **Long-pressing the map** (Leaflet `contextmenu`, so a touch long-press or a desktop right-click) loads chargers for a ~25 km box around that point and merges them in — requested areas are exempt from the corridor filter, since asking for somewhere off-route is the point. The request also warms the area server-side, because the read path ingests a cold bbox from every source before answering. A pulsing ring marks which area is loading.

**Address search (geocoding):** `GET /api/geocode?q=&lat=&lng=&cc=` proxies Nominatim → Photon (fuzzy fallback) with optional bias point + country filter; quota 600 req/h/user (debounced typeahead). Reverse geocoding (`/reverse`) powers "Use my location". Network errors surface a localized message instead of raw `Failed to fetch`.

**UX:** map-first compressed form (origin/destination first; SOC + vehicle behind an "Options"/"Advanced" disclosure); recent destinations (`localStorage`, LIFO ×5); user-configurable petrol comparison (`localStorage["flux_fuel_comparison"]`); collapsible results panel; full keyboard nav + combobox ARIA on `GeocodingSearch`; desktop sidebar (lg+) with `StatStrip` results. `ModelSpec.supportedConnectors` is `["ccs2","tesla"]` for all Tesla models.

**How to use:** UI `/map?mode=plan`. API: `POST /api/trip-plan` (vehicle/origin/SOC/destination/`arrivalSocPct` → `planTripVariants`; `maxDuration = 30`), `GET /api/geocode`.

**Key files:** `src/app/api/trip-plan/route.ts`, `src/lib/external/routing/{planner,corridor-stations,charge-curve,reliability,types}.ts`, `src/lib/external/routing/providers/{osrm-router,ors-router,tomtom-router}.ts`, `src/app/api/geocode/route.ts`, `src/components/trip/{GeocodingSearch,TripMap,StopCard,CostSummary,StationDetailSheet,ReliabilityBadge}.tsx`, `src/app/(dashboard)/map/map-client.tsx`, `src/lib/{fuel-comparison,brands/models}.ts`.

**Dependencies:** OSRM (`router.project-osrm.org`), ORS (`OPENROUTESERVICE_API_KEY`, optional), TomTom (`TOMTOM_API_KEY`, optional), Nominatim + Photon, Open-Meteo, the Charger Data Platform, Leaflet, sonner, tariff registry.

---

## 13. Unified Map (`/map`)

**What:** A single full-screen map that unifies the trip planner and charger browser into one sheet-based UI (ABRP / Google Maps style), with `?mode=plan` / `?mode=explore`. A draggable bottom sheet has measured snap points; in plan mode results render as a per-route accordion in a minimal top card (no bottom sheet), and the explore station list is an opt-in "List · N" pill. Reuses `TripMap`, `StationMap`, `ChargerDetailSheet`, `StationDetailSheet`, `GeocodingSearch`, `StopCard`, `CostSummary`, and the shared `map-ui.tsx` primitives — no planning/station logic is duplicated. Detail sheets open as true modals (z above the main sheet); alt-route polylines are a single tappable wide dashed band; PWA-standalone safe-area offsets keep the sheet/controls above the floating nav.

**How to use:** UI `/map`. Tap "Map" in nav. Explore: filter pills + station list. Plan: origin/destination + Advanced (SOC + vehicle) + Plan → tappable route variants.

**Key files:** `src/app/(dashboard)/map/{page.tsx,map-client.tsx}`, `src/components/map/map-ui.tsx`.

**Dependencies:** Framer Motion, react-leaflet, TanStack Query, next-intl. Same `POST /api/trip-plan` + `GET /api/chargers`.

---

## 14. Insights

**What:** A single analytics page (`/insights`) aggregating 4 dimensions over a selectable period (7d / 30d / 1y / all):
1. **Savings & CO₂** — RON saved vs petrol (7 L/100km × 7.5 RON/L), litres avoided, kg CO₂ (2.36 kg/L), tree-equivalents.
2. **Activity** — km driven, drive hours, trip count, kWh charged, monthly mileage chart.
3. **Battery health** — current SoH %, SoH sparkline, vampire drain (%/h while parked).
4. **Efficiency** — avg Wh/km, Wh/km by temperature bucket, projected range.

**How to use:** UI `/insights` (Sidebar / mobile More). API: `GET /api/vehicles/[vehicleId]/stats` (trips + charging + snapshots), plus `/api/costs`, `/api/vehicles/[vehicleId]/battery-health`, `/api/vehicles/[vehicleId]/state`.

**Mock data pipeline:** the simulator now feeds the analytics tables: `trips.energy_used_kwh`/`efficiency_kwh_per_100km` computed on trip close (with temperature factor), `vehicle_snapshots` written per 10-min bucket (`maybeRecordSnapshot`), standby/vampire draw (~0.6%/day) in parked physics, and shared `seasonalTempC(lat, date)`.

**Key files:** `src/app/(dashboard)/insights/{page.tsx,insights-client.tsx}`, `src/app/api/vehicles/[vehicleId]/stats/route.ts`, `src/hooks/useStats.ts`, `src/types/stats.ts`, `src/lib/mock/persistence.ts`.

**Dependencies:** TanStack Query, recharts.

---

## 15. Settings

**What:** Preferences (locale, currency, install app), home location, tariff provider, vehicles (scenario + deactivate/reactivate), charger-network health, WhatsApp phone, notifications, billing, and account danger zone (export / delete). Crash-resilient: the server component does only an auth check; `SettingsClient` fetches all data via TanStack Query and falls back to defaults if any call fails. iOS-style collapsible sections (`localStorage`-persisted), single-label rows, `appearance-none` selects.

**How to use:** UI `/settings`. API: `GET/PATCH /api/me/preferences`, `GET /api/user/export` (GDPR export, rate-limited 5/period), `DELETE /api/user/delete`, `GET/PUT /api/tariffs/settings`, `GET /api/me/notification-preferences`. After Stripe checkout, `?checkout=success` shows a toast and is stripped from the URL.

**Key files:** `src/app/(dashboard)/settings/{page.tsx,settings-client.tsx,danger-zone.tsx}`, `src/components/settings/*`, `src/app/api/me/preferences/route.ts`, `src/app/api/user/{export,delete}/route.ts`.

**Dependencies:** TanStack Query, Supabase (via API routes), next-intl. `/about-data` is a companion read-only transparency page.

### Capability context endpoint

`GET /api/me/capabilities` returns `{ hasVehicle, hasLiveVehicle, hasTariff, hasCommandsReady, hasProSubscription }` so clients gate UI in one fetch. Unauthenticated callers get all-false defaults (not 401). Key files: `src/app/api/me/capabilities/route.ts`, `src/lib/capabilities.ts`.

---

## 16. Billing / subscription

**One answer to "is this user pro".** `getSubscriptionTier(userId)` is it: the stored `profiles.subscription_tier`, or `pro` when the account's email is in `ADMIN_EMAILS` — the maintainer needs a mock vehicle to develop against plus a real linked car, and paying themselves through Stripe for the second slot is silly. Reuses the allowlist that already gates the debug surface rather than adding a second notion of "the owner".

`GET /api/me/capabilities` read the column directly and so disagreed with it: the same account was pro for the vehicle cap and free for every capability the UI renders from — Settings' plan row, the free-slot check, the document limit, the add-vehicle modal. It now calls the function. If you add a third caller, call the function too.

**What:** Stripe-backed Free/Pro tiers. Free: 1 vehicle, 3 documents/month. Pro lifts both. Tier read from `profiles.subscription_tier`.

**How to use:** UI in `/settings` and `/pricing` (`UpgradeButton`, `ManageSubscriptionButton`, both i18n + toast on error). API:
- `POST /api/billing/checkout` — Stripe Checkout (`{ tier: "pro" | "pro_annual" }`).
- `POST /api/billing/portal` — Stripe customer portal.
- `POST /api/billing/webhook` — signature-verified, idempotent via `stripe_events`.

**GDPR export fix:** `charging_sessions`, `command_events`, `energy_costs` have no `user_id` column (owned through `vehicles`); export fetches the user's vehicle IDs first, then filters child tables by `.in("vehicle_id", …)`.

**Key files:** `src/lib/stripe.ts`, `src/lib/subscription.ts` (`getSubscriptionTier`, `canAddVehicle`, `canUploadDocument`), `src/app/api/billing/*`, `src/app/api/user/export/route.ts`, `src/components/billing/*`.

**Dependencies:** Stripe (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRO_MONTHLY_PRICE_ID`, `STRIPE_PRO_ANNUAL_PRICE_ID`). Routes fail with 503 if price/webhook secret is missing.

---

## 17. Multi-channel notifications (feature-flagged)

**What:** Background-aware alerts that reach the user when the app is closed. The poll-vehicles cron checks each stationary vehicle every 15 min, fetches weather at its location, runs a pure alert engine (rain + open windows, freeze/snow, heat ≥35°C, hail/severe storm), and dispatches matching alerts through every enabled channel: **Web Push**, **Email** (Resend), **WhatsApp** (Twilio). A per-(vehicle, alert-type) session key prevents re-firing within one parking session.

**Status:** Ships dark behind `NEXT_PUBLIC_NOTIFICATIONS_ENABLED`. When unset/false the settings card is hidden, notification API routes return 404, and the cron no-ops. The rain+windows alert now works on live cars too — `mapVehicleData` reads `fd_window`/`fp_window`/`rd_window`/`rp_window` (it returned `windowsOpen = null` regardless of what Tesla sent), so the alert is no longer mock-only. It still needs all four reported: a half-asleep car yields `null` and the alert holds rather than guessing.

**How to use:** Settings → *Notificări* card (toggle channels + alert types; Test button sends an instant push). Ops: set `NEXT_PUBLIC_NOTIFICATIONS_ENABLED=true`, `CRON_SECRET`, VAPID keys, `RESEND_API_KEY`, Twilio creds. Cron `POST /api/cron/poll-vehicles` runs `0 6 * * *` (daily; `vercel.json` is the truth — this said `*/15` for a long time and was simply wrong) with `Authorization: Bearer <CRON_SECRET>`. Push management: `POST /api/push/subscribe`, `POST /api/push/test`, `GET /api/push/vapid-public-key`. Prefs: `GET/PATCH /api/me/notification-preferences`.

**Key files:** `src/lib/feature-flags.ts`, `src/types/notifications.ts`, `src/lib/notifications/{alert-engine,dispatch,email,whatsapp,preferences}.ts`, `src/lib/push/send.ts`, `src/lib/i18n/notify.ts`, `src/app/api/cron/poll-vehicles/route.ts`, `src/app/api/push/*/route.ts`, `src/app/api/me/notification-preferences/route.ts`, `src/hooks/{usePushNotifications,useNotificationPreferences}.ts`, `src/components/settings/NotificationsCard.tsx`, `public/sw.js`, `supabase/migrations/026`–`028`, `vercel.json`.

**Dependencies:** `web-push`, Resend REST, Twilio REST, Open-Meteo, Supabase admin, TanStack Query.

---

## 18. Display currency conversion

**What:** All money in the UI converts to the user's preferred currency (Settings → Currency, `profiles.display_currency`). Storage stays canonical (costs in RON, trip/charging estimates in EUR); conversion happens only at render via BNR rates, falling back to the canonical currency until rates load. Subscription prices on `/pricing` stay in EUR. Number formatting uses the correct IETF locale per language (`de-DE`, `fr-FR`, `hu-HU`, `ro-RO`, `en-GB`).

**How to use:** Pick a currency in Settings. API: `GET /api/exchange-rates` (auth + rate-limited; `{ display, ronPerEur, ronPerDisplay }`). Covered: costs KPIs/chart, trip planner, map route summary, charging history, smart-charge savings.

**Key files:** `src/app/api/exchange-rates/route.ts`, `src/hooks/useCurrency.ts`, `src/lib/currency/format.ts`, `src/lib/external/bnr/client.ts` (zero-rate guard).

**Dependencies:** BNR client (`exchange_rates` cache table), `usePreferences`.

---

## 19. Internationalization (i18n)

**What:** Full UI translation across 5 locales — `ro` (default), `en`, `de`, `fr`, `hu` — via next-intl. Locale stored in the `flux_locale` cookie.

**How to use:** `useTranslations("namespace")` (client) / `getTranslations` (server). Locale switching via `LocalePicker` in settings.

**Key files:** `src/lib/i18n/config.ts`, `src/lib/i18n/locales/{en,ro,de,fr,hu}.json`.

**Rule:** Every visible string must exist in all 5 locale files.

**Page titles too:** a route's `metadata.title` is a visible string. Use `export async function generateMetadata()` with `getTranslations`, not a hardcoded literal — `/map` shipped a Romanian-only `"Hartă · Flux"` title that every locale saw in the browser tab. Covered by `e2e/i18n.spec.ts`.

---

## 20. PWA (installable app)

**What:** Installable home-screen app on Android and iOS. A network-first service worker (`flux-v1` cache) pre-caches `/` and `/dashboard` and serves them offline; old caches pruned on activate; `push` + `notificationclick` handlers for section 17. An install banner handles Android (`beforeinstallprompt`, captured at module scope via `useSyncExternalStore`) and iOS (Share-sheet hint). The Web App Manifest is served by Next.js from `src/app/manifest.ts` (`start_url=/dashboard`, splash `#09090b`). Settings → Preferences → Install app always offers install. PWA-standalone media query disables iOS rubber-band overscroll.

**Key files:** `public/sw.js`, `src/lib/pwa/use-install-prompt.ts`, `src/components/pwa/{ServiceWorkerRegistrar,InstallPrompt,InstallAppButton}.tsx`, `src/app/manifest.ts`, `src/app/(dashboard)/layout.tsx`, `public/icon-192.png`, `public/icon-512.png`.

**Dependencies:** framer-motion. Requires HTTPS in production for SW registration.

---

## 21. Public pages (landing + product)

**What:**
- **Landing (`/`)** — cinematic dark redesign: Nav · Hero (animated SVG road + Aurora background) · Social Proof (`CountUp`) · Vehicle feature · Bento grid · Cost Intelligence · Trip Planner · CTA · Footer. Framer Motion scroll animations; logged-in users redirect to `/dashboard`.
- **Product (`/pricing`)** — full product page: ProductNav, ProductHero, AnyEvBar (multi-brand), FeatureExplainers (5), RoadmapSection ("coming soon" cards incl. car-admin hub: insurance, vignettes, tolls, tax, reminders, non-EV — see `docs/INTEGRATIONS-CAR-ADMIN.md`), PricingSection (monthly/annual toggle), TrustStrip, FaqSection, FeedbackSection (`POST /api/feedback` → `feedback` table; public, rate-limited by user ID or IP), ProductFooter.

**Key files:** `src/app/page.tsx`, `src/components/landing/*`, `src/app/pricing/page.tsx`, `src/components/product/*`, `src/app/api/feedback/route.ts`, `supabase/migrations/023_feedback.sql`.

**Dependencies:** Framer Motion, next-intl, lucide-react, `UpgradeButton`.

---

## 22. Design system & UX foundation

**What:** "Flux 2027" dark-only design system. Dark theme is forced (`ThemeProvider forcedTheme="dark"`); the light/dark toggle is removed. A custom `FluxLogo` SVG replaces the generic icon in Sidebar/TopBar/favicon. Shared primitives: `GlassCard`, `CircularProgress`, `PageWrapper`, animation variants, the floating-pill auto-hiding `BottomNav` (`useScrollDirection`), `SlideUpMenu` (2-column "More" grid), and `map-ui.tsx` (`DesktopSidebar`, `StatStrip`). CSS tokens, `.glass-card`/`.data-card`/`.action-card`/`.auth-input` utilities, ambient body tinting, and slim/compact mobile layouts live in `globals.css`.

**Cross-cutting UX/correctness:** route-level loading skeleton (`(dashboard)/loading.tsx`), root crash boundary (`global-error.tsx`), optimistic command UI, iOS safe-area handling (`viewportFit: "cover"`, `env(safe-area-inset-*)`), accessibility pass (12px text floor, `role="alert"` live regions, 44px tap targets, focus traps on overlays/modals, combobox/listbox ARIA on geocoding, slider/select `aria-label`), and per-locale number formatting.

**Key files:** `src/app/globals.css`, `src/components/ui/{glass-card,circular-progress}.tsx`, `src/components/layout/{page-wrapper,BottomNav,TopBar,Sidebar,SlideUpMenu}.tsx`, `src/hooks/useScrollDirection.ts`, `src/lib/animations/variants.ts`, `src/components/providers.tsx`, `src/components/ui/FluxLogo.tsx`, `src/app/(dashboard)/{loading.tsx,layout.tsx}`, `src/app/global-error.tsx`.

**Dependencies:** Framer Motion, Tailwind CSS v4.

---

## 23. Platform endpoints & infra

- **Tesla Fleet API (dormant):** `GET /api/tesla/connect`, `GET /api/tesla/callback`, `POST /api/tesla/refresh` — all return **410** unless `isLiveEnabled("tesla")`. `GET /api/tesla-public-key` serves the command-signing public key (proxied to `/.well-known/appspecific/com.tesla.3p.public-key.pem` via `next.config.ts` rewrites). Tesla token refresh is single-flighted per vehicle (`src/lib/tesla/tokens.ts`).
- **`apiFetch` error messages:** HTTP/2 carries no reason phrase, so `res.statusText` is `""` for everything Vercel serves. The fallback chain used `??`, which skips only null/undefined — the empty string won, and any error without a JSON body (a 504 from an exceeded `maxDuration`, above all) reached the UI as an empty message. Callers written `msg || t("some_hint")` then rendered their hint as if it were a diagnosis: a planner timeout surfaced as "try a higher battery percentage". Now `||`, with the status appended (`"Request failed (504)"`). Pinned by `src/lib/__tests__/api-fetch.test.ts`.
- **Typed API client layer (`src/lib/api/`):** all client HTTP calls go through one typed module per resource (`vehicles`, `chargers`, `documents`, `me`, `tariffs`, `costs`, `trip`); `apiFetch` (`src/lib/api-fetch.ts`) is imported only here. `apiFetch` redirects to `/login` on client 401.
- **Rate limiting:** `checkRateLimit(userId, bucket, max)` in `src/lib/rate-limit.ts` (Upstash Redis).
- **Tesla charging history: `pageNo` starts at 1.** `dx/charging/history` numbers pages from one and answers a zero with **400 "Invalid page no"** — which every sync did from August onward. It was read for weeks as the endpoint being closed to personal accounts; it was an off-by-one in one line. A genuine 403 (some charging endpoints are restricted to business fleets) is still handled separately and still reports `CHARGING_HISTORY_UNAVAILABLE`.
- **Waking the car is opt-in, and it is one endpoint.** `vehicle_data` answers **408** while a Tesla is asleep, and `fetchVehicleData` used to respond by POSTing `wake_up` and retrying. That made *every read a wake*: opening any screen pulled a parked car out of deep sleep, however carefully the client avoided polling — reducing the interval could never have fixed it, because the interval was never the mechanism. `allowWake` now defaults to **false** and only `POST /api/vehicles/[vehicleId]/wake` passes true (auth + ownership, 10/hour, counted). A background read of a sleeping car throws `TeslaAsleepError`; the state route answers it with the last stored reading, `isOnline: false` and `lastSeenAt` so the age is visible. Pinned by `src/lib/tesla/__tests__/no-background-wake.test.ts`.
- **Live readings are stored** (`src/lib/tesla/last-known.ts`, throttled to one per five minutes per vehicle) in `vehicle_snapshots`. Before this the live path persisted nothing, which is *why* a read of a sleeping car had to wake it — there was no other answer to give. It also gives linked cars the history `/insights` was computing from a table only the simulator wrote to.
- **`GET /api/internal/debug/tesla-calls`** (admin) returns hourly counts of what actually reached Tesla — reads, wakes, commands — for the last 24 h, from `src/lib/tesla/call-log.ts` (Redis, 48 h TTL). Rendered by the **Somnul mașinii** panel, first in `/debug`. This exists because "the app does not keep the car awake" is not a claim code can credibly make about itself: every client-side guard is an assertion, and this is a measurement taken at the last point before the request leaves. `wake` is the number to read — it should be zero on a day nobody pressed the button.
- **`flux:letItSleep`** (`src/lib/vehicle-sleep.ts`) is one persisted, app-wide switch, read through `useSyncExternalStore` and synced across tabs. It replaces the per-hook pause, which lived in `useVehicle`'s own React state and so covered exactly one mounted hook and died on the next navigation — a control that looked like a promise and was not one. When on, `useVehicle` sets `enabled: false`, so it stops the fetch itself rather than just the interval.
- **`GET /api/vehicles/[vehicleId]/charging-history`** returns the stored sessions for one car. Added because `/charging` had no way to ask per car: the page fetched history for the FIRST vehicle by `created_at` while the client rendered live state for the SELECTED one, so with two cars linked the list belonged to a different car than the battery above it. Auth + ownership checked before the query — `charging_sessions` carries no `user_id` of its own. Read through `useChargingHistory(vehicleId)`.
- **`/debug` is in Romanian**, including the roadmap it renders (`src/lib/roadmap.ts`). It is admin-only and read on a phone by one person, in Romanian, while it was the one page opened when something is wrong — being English made it the slowest to read. Code comments stay English.
- **`/debug` is five sections, each answering one question.** 🚗 Car (are we contacting it, is it linked, what went wrong) → ⚡ Chargers (how many, from where, do the feeds still answer) → 📋 Progress (what is left, which migrations applied) → ⚙️ Setup (which env vars the deployment can see, read-only) → 🔧 Tools (one-off probes; no badges, because nothing there describes a state). Every panel carries a one-line `purpose` saying what it is for — before that, knowing what a panel did required opening it and reading the contents, which is most of what made the page a pile rather than a tool. The sleep panel had been filed under *Progress*, whose blurb read "where the project stands, and the database schema"; Configuration sat under *Tools*, whose blurb said nothing there describes a state.
- **Debug badges count what their panel contains.** One number — every error row in `debug_logs` — was rendered as both *"44 errors logged"* on **Check the sources**, a panel that displayed no logs at all, and *"44 failed runs"* on **Charger activity**, where every recent run had status `ok`. So the panel announced 44 problems and offered no way to read one, and the number it announced was not measuring either thing it named. Logs are grouped three ways now (Tesla / charger connectors / everything else), the connector group renders inside the panel whose badge counts it, that badge distinguishes today from older, and failed runs come from `recentRuns`. Stale matters here: all 44 were four days old, from connectors that have since recovered.
- **Log context is readable on a phone.** Entries dumped `JSON.stringify(context)` on one line, which for a Tesla error is a serialised stack of minified webpack chunk paths with the one useful sentence buried inside it. `detail` is shown as prose, the remaining fields as `key=value`, and the stack sits behind a tap — it has never once helped, the frames being minified.
- **The to-do list lives in the panel, grouped by gate.** `/debug` → *Where we are* renders `src/lib/roadmap.ts`: gate 1 *before a second car is linked*, gate 2 *before anyone pays*, gate 3 *what differentiates the product*, each with a per-gate "N left" count. Items that can be checked against the running deployment are; the rest report as manual. Every item that is not merely a task carries a `cost` — what breaks if it is skipped — because on a flat list "add the Stripe keys" and "the signing proxy is an open relay" looked like peers. **Copy progress report** carries the gates and the costs too, so the list survives being pasted into a message. Long form: `docs/NEXT-STEPS.md`.
- **RLS state is inspectable from the panel** (`/debug` → Migrations → Row-level security). `GET /api/internal/debug/rls` lists every table in `public`, which lack RLS, their owner, whether an extension owns them, and — the part the advisor's wording hides — whether `anon`/`authenticated` hold write privileges, shown in red. `POST` runs the sweep. It exists because the alternative was pasting SQL into Supabase's editor, which is not something you can do from a phone, and this app is operated from one. Backed by migration `048`, whose three functions return rows precisely because `exec_sql` returns void and a `DO` block's `NOTICE` output would never reach the panel.
- **The migration registry is generated.** `npm run migrations:registry` rewrites `src/lib/migrations/registry.ts` from `supabase/migrations/*.sql`, excluding `001`–`033` (applied by hand, before the runner) and `037` (which creates the runner). The SQL stays inlined rather than read at runtime — only imported files are bundled, so a filesystem read works locally and returns nothing in production — but the file was maintained by hand and had stopped at `044`, leaving `045`–`048` in the repo and unrunnable from `/debug`, which is the only place they were going to be run from. Run it after adding a migration and commit the result.
- **Function EXECUTE is revoked from `anon`/`authenticated`** (migration `047`). Migration 031 enabled RLS on the charger tables and it did not help: ~20 `SECURITY DEFINER` functions across 018–044 run as their owner, and PostgREST exposes every function the caller holds EXECUTE on at `/rest/v1/rpc/<name>`. EXECUTE defaults to PUBLIC, so the browser-shipped anon key reached `chargers_in_bbox`, `upsert_charger`, `upsert_chargers_batch` and the dedupe family with RLS not consulted — two of which mutate data. Revoked schema-wide rather than by listing twenty signatures, plus `alter default privileges` so the next function does not reopen it. Safe because no application code uses those roles: every access goes through a route holding the service-role key, `src/lib/supabase/client.ts` is imported by nothing, and no client component calls `.rpc()`. A function you *want* browser-callable now needs an explicit grant — which is the point.
- **Push subscriptions are owned** (migration `045`). `endpoint` was globally unique and the upsert conflicted on it alone, so posting someone else's endpoint rewrote that row's `user_id`: the victim lost their subscription and the attacker's notifications were delivered to the victim's browser. The conflict target is `(user_id, endpoint)` now, so a foreign endpoint can only ever create a row of your own.
- **Deleted as dead code** (each verified unreferenced first): `POST /api/tesla/command` and `GET /api/tesla/vehicle` — authenticated endpoints that spent Fleet API quota and drove a real car with weaker handling than the route actually in use (no `buildBody` mapping, no `recordCommandEvent`, no security alert, no 409 reauth); `GET /api/charging-map` and `GET /api/charging-stations`, superseded by the bbox charger queries; `src/lib/currency/convert.ts`, `src/hooks/useVirtualKeyPair.ts`, and `src/components/vehicles/VehicleIcon.tsx`. The last also removes `src/components/vehicles/` — two directories one letter apart from `src/components/vehicle/` is a trap, and the singular one is where every live component lives.

---


### Linking, re-authorising, and OAuth errors

**What:** `GET /api/tesla/connect` starts the PKCE flow; `GET /api/tesla/callback`
finds the car's region, upserts the `vehicles` row (matched on `tesla_vehicle_id`,
so linking twice never creates a duplicate) and **upserts** `tesla_tokens` on
`vehicle_id` — that table has a unique index there, so re-linking an existing car
would otherwise fail on the last step and throw the fresh tokens away.

**Re-authorising:** revoking Flux in the Tesla account makes token refresh fail;
`getValidAccessToken` raises `TeslaAuthError`, `/api/vehicles/[id]/state` answers
**409 `TESLA_REAUTH_REQUIRED`** (not 401 — `apiFetch` logs the user out of Flux on
401), and the dashboard swaps its error card for "reconnect". That link carries
`?reauth=1`, which is what lets `/connect/tesla` skip its "you already have a
vehicle → /dashboard" guard; the same exemption applies to `?error=`, so callback
failures are now visible instead of being redirected away. With `reauth` set the
page shows its own title/description/CTA rather than the onboarding copy.

**Error copy:** each of the seven callback failures (`missing_params`,
`state_mismatch`, `token_exchange`, `fleet_api_rejected`, `no_vehicles`,
`vehicle_save`, `token_save`) has an `onboarding.connectTesla.err_<code>` string in
all five locales; unknown codes fall back to the generic `error` message.

**Key files:** `src/app/api/tesla/{connect,callback}/route.ts`,
`src/app/connect/tesla/page.tsx`, `src/components/onboarding/ConnectTeslaStep.tsx`,
`src/lib/tesla/{auth,tokens}.ts`, `src/app/(dashboard)/dashboard/dashboard-client.tsx`.

**Dependencies:** Tesla Fleet API, Supabase, `LIVE_INTEGRATIONS=tesla`.

### Scopes and what a linked car actually reports

**What:** `TESLA_SCOPES` requests every scope the Fleet API offers — `openid`,
`offline_access`, `user_data`, `vehicle_device_data`, **`vehicle_location`**,
`vehicle_cmds`, `vehicle_charging_cmds`, `energy_device_data`, `energy_cmds`.
`TESLA_PARTNER_SCOPES` stays at the original four for the `client_credentials`
partner token (see `docs/VEHICLE-CONNECTION.md` for why they differ).

**Location needs both halves:** the `vehicle_location` scope *and* `location_data`
in the `vehicle_data?endpoints=` list. Tesla split location out of
`vehicle_device_data` in Nov 2024; firmware 2023.38+ omits position unless the
endpoint is named. Missing either, the car answers normally with null coordinates.

**Grants can be narrower than the request.** Tesla's consent screen is a tickbox
per permission, so the granted set is read from the token response and stored on
`tesla_tokens.scopes` (it used to be a hardcoded list that did not even match the
request). The refresh call sends no `scope` at all — OAuth forbids widening a
grant on refresh, so pinning the full list would reject every refresh for a
partial grant. `/debug` → "Go live with Tesla" shows granted vs missing per car
and warns when `vehicle_location` is absent.

**`mapVehicleData` now maps what it receives.** Doors, windows, frunk/boot, tyre
pressures, speed, shift-derived motion state, pending software update, dashcam,
passenger temp, seat/steering heating — all previously hardcoded `null` while
Tesla was sending them. Three conversions are pinned by tests: `tpms_pressure_*`
is **bar** (×100 → kPa), `drive_state.speed` is **mph**, and openings are
**numbers where 0 is closed**, not booleans. Partial reports map to `null` rather
than a confident "closed" — a half-asleep car naming two of four doors says
nothing about the other two.

**Key files:** `src/lib/tesla/constants.ts`, `src/lib/tesla/api.ts`,
`src/types/tesla.ts`, `src/lib/tesla/__tests__/map-vehicle-data.test.ts`.

**Tesla account safety:** linking grants the full scope set, so a linked account
exposes live location and profile details plus
unlock, climate, charge port and remote start. Tokens are encrypted at rest
(AES-256-GCM). Three controls sit on top: `DELETE /api/tesla/connection` revokes
each refresh token at Tesla and deletes the stored rows (Settings → Advanced →
Tesla; vehicles fall back to the simulator, trips/costs/documents are kept);
`GET /api/vehicles/[id]/command-history` surfaces the `command_events` audit
under the controls on `/commands`; and `unlock` / `remote_start` ask for
confirmation before firing, then notify the owner on success via
`alertOnSensitiveCommand` (`src/lib/notifications/security-alert.ts`).

### Partner key diagnostics (what Tesla holds vs what we serve)

**What:** four different values are all called "the public key", and only their
disagreement explains why a *signed* command comes back `your public key has not
been paired with the vehicle`:

1. `TESLA_PUBLIC_KEY` — the variable.
2. What `https://<domain>/.well-known/appspecific/com.tesla.3p.public-key.pem`
   actually answers. **This is the only one Tesla reads.**
3. What the signing proxy holds (`GET {TESLA_PROXY_BASE_URL}/proxy-public-key`,
   derived at container boot from the private key in hand).
4. What Tesla stored for the domain (`GET /api/1/partner_accounts/public_key`).

A command can only succeed when all four are identical. (3) mattering at all is
the trap: a proxy running the wrong private key returns the *same* message as a
genuinely unpaired car, so the owner is sent to re-pair a car that was already
paired correctly.

**How to use:** `/debug` → Car → **Check status** renders the four side by side,
first 8 hex chars each, red where they differ from the domain, with a one-line
`verdict` naming the one to fix. The env-var-only reading it replaced *assumed*
what the domain served rather than fetching it, which made a broken route and a
stale Tesla record indistinguishable. Raw JSON is behind a `<details>`; **Copy
car report** prints all four on two lines. When the proxy is the odd one out the
panel also offers its PEM to copy (both raw and `\n`-escaped one-line, since
Vercel's editor takes one line) — adopting the proxy's key is the exit that
needs no private key you may no longer hold. A `warning` field flags
`env ≠ domain` separately: harmless today, but the next deploy that picks the
variable up republishes a different key and unpairs the car.

**Is the car actually paired:** `/debug` → Car → **Check pairing** calls
`POST /api/1/vehicles/fleet_status` per live VIN with that car's own token, and
reports Tesla's `key_paired_vins` / `unpaired_vins` verdict plus
`vehicle_command_protocol_required` and firmware. Every other pairing signal in
the app is inference — `virtual_key_paired` is only set *after* a signed command
succeeds — so this is the sole authoritative answer, and three-valued (a VIN in
neither list is `unknown`, not "unpaired").

**Where the published key comes from:** `TESLA_PUBLIC_KEY` →
`src/app/api/tesla-public-key/route.ts`, reached by a rewrite in
`next.config.ts`. Never add a route at the `.well-known` path itself — the
rewrite wins *and* `.gitignore`'s `*.pem` matches the directory name, so the
file is shadowed and untracked at once. That combination hid the real bug for
weeks: the rewrite served a PEM hardcoded in source since June while every
rotation went into the variable and changed nothing. `cache-control` is now
`no-store` (was `max-age=3600`, which could serve a rotated-away key for an hour).

**Show published key** (`/debug` → Car) fetches the URL three ways — as Tesla
does, with a cache-busting query, and the route directly — and prints the PEM
text with `x-vercel-cache`/`age`. A phone cannot open an
`application/x-pem-file` download, so this was otherwise unverifiable on the
device the app is tested from.

**Key files:** `src/app/api/internal/debug/tesla-partner/route.ts`,
`src/app/api/internal/debug/tesla-fleet-status/route.ts`,
`src/app/.well-known/appspecific/com.tesla.3p.public-key.pem/route.ts`,
`src/app/(dashboard)/debug/debug-client.tsx`, `tesla-proxy/Dockerfile`
(`/proxy-public-key`).

**Dependencies:** `/proxy-public-key` needs the current `tesla-proxy` image — an
older container answers 404 and the proxy row reads `none`.

### Email as identity (verification)

**What:** `/api/documents/recover` hands over unmatched inbound documents whose
`sender_email` matches the caller. That treated an email address as proof of
identity while nothing proved it: `/api/auth/register` creates every account
with `email_confirm: true` and sends no verification mail, because login goes
through `signInWithPassword` and Supabase refuses an unconfirmed address.
Register a stranger's address — nothing prevented it, and the address being
unregistered is exactly *why* their document went unmatched — and their
documents were claimable, PII and all. Gating on `auth.users.email_confirmed_at`
would have read as a fix and changed nothing, since registration always sets it.

**An `ADMIN_EMAILS` address counts as verified.** Not a loophole: that list is
an environment variable, so being on it means whoever controls the deployment
vouched for the address — stronger evidence than a click in an inbox, since
anyone who can edit it already owns everything the gate protects. It also keeps
the gate honest: without it a solo deployment cannot claim its own documents
until Resend is configured, and a fail-closed gate nobody can pass is a gate
someone eventually turns off.

**How to use:** `POST /api/account/verify-email` mails a signed link (Resend);
`GET /api/account/verify-email?token=…` records `profiles.email_verified_at` and
redirects to `/settings?email_verified=1|0`. `recover` returns **403
`EMAIL_NOT_VERIFIED`** until that column is set. The token is a stateless
HMAC over `userId:email:expiry` keyed on `NEXTAUTH_SECRET` (the same key the
OAuth state binding uses), valid 24 h. The address is inside the signed payload,
so a token issued for an old address cannot verify a new one, and the confirm
route re-checks it still matches the account. Deliberately not session-gated —
mail is opened on other devices — which is safe precisely because it can only
ever mark the one address it was issued for.

**Inbound attribution is down to one signal.** `resolveVehicle` used to fall
back to the `+subaddress` read as a user's email local part, and then to the
`From` header. Nothing in the handler verifies DKIM or SPF, so both were free
text: one email addressed `…+alice@` filed an attacker's document against
Alice's car and ran OCR on it under her account. Both are deleted, along with
the `listUsers({perPage: 1000})` helpers that scanned every user on each inbound
mail. What remains is the vehicle UUID in the subaddress — a capability, not an
identity. Unmatched mail lands in the fallback pool as `needs_review` with no
OCR. (The address is still derived from the primary key and therefore not
rotatable — **F3**, an open owner decision.)

**Key files:** `src/lib/email-verification.ts`,
`src/app/api/account/verify-email/route.ts`, `src/app/api/documents/recover/route.ts`,
`src/app/api/documents/inbound-email/route.ts`, migration `046`.
Pinned by `src/lib/__tests__/email-verification.test.ts`.

### Two features that had never worked once

**The vault calendar export.** `GET /api/vehicles/[id]/vault/calendar` selected
`name` and `plate_number` from `vehicles`. Neither column has ever existed —
it is `display_name`, and the plate lives on `vehicle_doc_meta` — so PostgREST
answered with an error and no rows, and the route returned **404
unconditionally** for its whole life. Fixed, and with it two iCalendar defects
that would have surfaced the moment it did work: `DTEND` for an all-day event is
*exclusive* (RFC 5545 §3.6.1), so start and end on the same date is a
zero-length event that Google and Apple each render differently; and
`toIcalDate` is now sliced to ten characters, because `valid_until` is
AI-extracted and a full timestamp turned into `20270430T00:00:00Z` — colons are
iCalendar's separator, so one such value corrupts the file for the importer.

**No vehicle document could ever reach `done`.** `averageConfidence` averages
every numeric confidence, and the parser padded the three fields a car document
has no equivalent for — kWh, billing period, session timestamp — with hardcoded
zeros. A flawless extraction therefore scored `(1+0+1+0+0+1)/6 = 0.5` against a
0.7 threshold and was filed `needs_review`. Those fields are now absent rather
than zero, and `averageConfidence` skips what was never reported. The two bugs
compounded: the calendar reads only documents that are `done`, so even a working
query would have exported an empty file. Pinned by
`src/lib/costs/__tests__/confidence.test.ts`, which keeps the old padded shape
as a case so it cannot come back quietly.

### Free-tier limits are enforced again

`canUploadDocument` and `canUploadVaultDocument` were `return { allowed: true }`
behind a `TODO(live): re-enable before launch`, so free-tier OCR was unmetered
and the Anthropic bill had no ceiling. Restored at 5 energy documents and 10
vehicle documents per month, counted separately because the two are used at
completely different rates. Pending and unclassified uploads count — they cost
the same OCR call, and excluding them is an unlimited quota for anyone who
uploads faster than the classifier runs. `CAR_DOC_TYPES` moved to
`src/lib/documents/car-doc-types.ts`: it decided three different things from
three hand-written copies, and the one in `subscription.ts` had gone stale at
six entries against the others' nineteen — restoring the limits against it would
have billed thirteen vehicle-document types to the energy quota.

## 24. Security hardening

- **Auth on every route** + Supabase UUID-scoped queries (`.eq("user_id", …)`); write routes resolve `ensureSupabaseUserId`.
- **Webhook secrets** via `x-webhook-secret` header only (inbound-email, internal warm/ingest-stats); fail closed (503) when unconfigured.
- **CSP:** `src/proxy.ts` (Next.js 16 Proxy convention) emits a per-request nonce CSP — `script-src 'self' 'nonce-…' 'strict-dynamic'`, `style-src 'self' 'unsafe-inline'` (framer-motion), `connect-src 'self' {SUPABASE_URL}`, `frame-ancestors 'none'`, `object-src 'none'`, etc. The nonce is published on the `x-nonce` request header and threaded `src/app/layout.tsx` → `Providers` → `ThemeProvider`; any component injecting an inline script must receive it or `strict-dynamic` blocks it.
- **`x-pathname` request header:** also set in `src/proxy.ts`, because server components cannot read the current path. The `(dashboard)` layout uses it to build `?callbackUrl=` when bouncing an anonymous visitor to `/login`.
- **IDOR fix:** `GET /api/documents` filters by `user_id` in addition to vehicle ownership.
- **Rate limits** on Tesla vehicle route (60/window) and all `chargers` query routes.
- **Charger tables** are shared reference data — the documented exception to the per-user RLS rule.

> Known follow-up: `state`, `charging-history`, `weather`, `battery-health`, `commands`, `trip-plan` filter on `session.user.id` directly. Not broken in practice — the JWT callback bakes the Supabase UUID at sign-in; extending `ensureSupabaseUserId` to the 30 s-polled `state` route would add an admin round-trip on the hottest endpoint.

---

## 25. Testing

- **Unit:** charger pipeline (`src/lib/chargers/__tests__/`: normalize, ingest, dedup, confidence, query), charge curve, mock engine, trip share/snapshot/precondition helpers. Run: `npx vitest run` (226 tests).
- **E2E (Playwright):** `playwright.config.ts` + `e2e/` (smoke, auth, garage, costs, trip, authed-flow). CI `e2e-smoke` runs `smoke.spec.ts` (no credentials); authenticated specs gated on `E2E_TEST_EMAIL`/`E2E_TEST_PASSWORD`. Run: `npm run test:e2e` (`npx playwright install --with-deps chromium` once).
- **Two projects:** `chromium` (Desktop Chrome) and `mobile` (Pixel 7). The mobile project is scoped to `public-pages.spec.ts` — only the a11y/layout specs need a narrow viewport.
- **Offline-capable specs** (no credentials, no network): `public-pages`, `auth`, `i18n`, `trip-planner`. 101 assertions covering console errors, hydration mismatches, accessible names, nested interactives, WCAG 2.5.8 tap targets, all five locales, and planner auth gating.
- **Helpers:** `e2e/helpers/a11y.ts` (`visibleControls`, `targetSizeViolations`, `unnamedControls`, `nestedInteractives`), `e2e/helpers/diagnostics.ts` (`collectDiagnostics`, `gotoSettled`), `e2e/helpers/auth.ts`.
- **`test.fail()` convention:** open UI bugs get a spec marked `test.fail()`, so the suite stays green while the bug is open and turns red the moment it is fixed — that is the signal to drop the marker and keep the spec as a regression test. Currently open: the 44×44 AAA touch-target gap (`mobile tap targets`); the 24×24 AA floor is enforced for real.
- **Sandbox escape hatch:** `PLAYWRIGHT_CHROMIUM_PATH` overrides the browser binary when the image ships a Chromium that does not match the managed download; `PLAYWRIGHT_BASE_URL` skips the managed `webServer`. Note `reuseExistingServer` is on outside CI — a server left running against a stale `.next` will produce phantom missing-chunk failures.

---

## 25b. Browser GPS — the probe, and the answer

**What the probe is:** `/debug` → Unelte → "GPS din browser" measures whether the
browser the app is running in can locate the car itself, and how fast. Secure
context, whether `navigator.geolocation` exists, the Permissions state, time to
first fix and its accuracy, then a 20s watch reporting the median gap between
fixes and the distance moved.

**Why it existed:** it decided an architecture. Position from the Fleet API is
capped — reportedly a few hundred `vehicle_data` reads per vehicle per day — and
cannot carry navigation at any polling rate. Position from the browser costs
nothing and is capped by nothing. The public evidence on Tesla's browser was a
decade of contradictory forum threads, none dated close enough to trust.

**The answer, measured on the car:**

| | |
| --- | --- |
| Browser | Chromium 148 |
| Secure context | yes (HTTPS) |
| `navigator.geolocation` | present, permission **granted** |
| First fix | immediate |
| Accuracy | **±1–2 m** — the car's GPS, not a network-derived guess |
| Rate | **206–214 fixes in 20 s ≈ one every 0.1 s** |
| Moved during test | 191–247 m, so it tracked real motion |

Ten hertz at GPS accuracy, for free. This removes Fleet Telemetry, the mTLS
certificate and the always-on host from any future navigation work: the position
comes from the browser and never touches Tesla's API, so none of it is charged
against the vehicle's daily read budget.

**Key files:** `src/components/debug/geolocation-probe.tsx`, mounted as a Panel
in `src/app/(dashboard)/debug/debug-client.tsx`. Hardcoded Romanian like the
rest of `/debug` — a single-operator tool, not a product surface.

## 25c. Live position (`useHere`)

**What:** `src/hooks/useHere.ts`. Returns the device's position and a locate
state (`asking` / `ok` / `refused` / `unsupported`). `live: true` follows the
device as it moves; the default takes one fix and stops.

**How to use it:** `const { here, state } = useHere({ live: true })`. `/v2/chargers`
uses the live form, because it is opened in a moving car and a fix taken when
the screen opened is wrong by the length of a slip road.

**The rate is throttled on purpose.** Ten fixes a second is ten React renders a
second, and a map redrawn at 10 Hz on a phone is heat for no legibility —
nothing on screen moves meaningfully in 100 ms. `worthCommitting()` is the whole
policy and is exported so it can be tested: a fix is taken when it has moved 8 m
or when 1.5 s have passed, whichever comes first. A car at 100 km/h crosses 8 m
in under a third of a second, so motion stays smooth; a parked car crosses
neither threshold and settles to one commit every 1.5 s. Pinned by
`src/hooks/__tests__/use-here.test.ts`.

**Why not the car's own position:** the Fleet API answer is slower, capped, and
wakes a sleeping car. It stays the fallback for when location is refused, which
is the one case where it is the best available centre and needs no permission.

**Dependencies:** none. Browser APIs only.

## 25d. Send to car — and the preconditioning that never was

**What:** `vehiclesApi.shareNavigation()` sends a destination, and any planned
stops, to the car's own navigation via `navigation_gps_request`. That is all it
sends.

**What it used to also send, and why that was wrong.** For third-party fast
chargers it fired `precondition_max` alongside the destination, on the belief
that this warmed the battery for charging. It does not.
`set_preconditioning_max` toggles **Max Defrost**, a cabin command. The proof
came from the car: tapping "send to car" at 27°C set the destination *and*
started `DEFROSTING HI MAX`, heating the cabin and draining the battery unasked.

**There is no Fleet API command that preconditions the battery**, and this is
now settled from three directions rather than assumed:

1. The car itself. Tapping "send to car" started `DEFROSTING HI MAX`.
2. The docs: `set_preconditioning_max` toggles Max Defrost, a climate command.
3. Tesla's own repo. [teslamotors/vehicle-command#115](https://github.com/teslamotors/vehicle-command/issues/115)
   is an **open** feature request asking for `set_battery_preconditioning`,
   motivated in as many words by wanting to precondition "without navigating to
   a Supercharger". A command being requested is a command that does not exist.

**What does trigger it**, per Tesla's own Service Mode screen: *"Precondition
the high-voltage battery from the mobile app or via trip planner."* The trigger
is **the navigation itself**, not a separate command — and Tesla's trip planner
routes via Superchargers, so a third-party charger sent as a plain GPS
destination does not announce itself as a charging stop and will not warm the
battery.

Which means the old code was firing a harmful extra command to achieve
something that either happens by itself or cannot be asked for at all. Sending
the destination — which is all we now do — is the whole of the correct
behaviour. Every string
describing the old behaviour ("Precondiționarea bateriei a pornit", "va
precondiționa bateria", "am activat noi preîncălzirea") was describing Max
Defrost, and each has been corrected or deleted in all five locales.

The stop badge still marks a charger Tesla will **not** auto-precondition for —
that information is true and useful. It now reads "no automatic preheating"
rather than implying we supply it.

**One deliberate max-defrost path survives**: a button on the trip map, pressed
by a person, labelled as what it does. A driver heading for a cold charger may
genuinely want it. It is never a side effect.

**Worth revisiting:** Fleet API has `add_precondition_schedule`, and Tesla
says the newer schedule commands should be preferred over `set_scheduled_charging`
and `set_scheduled_departure` on firmware 2024.26+. That is departure-time
preconditioning rather than the on-demand kind, so it does not close the gap
above — but our two schedule commands are the older pair, and moving them is a
real improvement waiting to be made.

**Key files:** `src/lib/api/vehicles.ts`,
`src/components/charging-map/ChargerDetailSheet.tsx`,
`src/app/(dashboard)/map/map-client.tsx`. Pinned by
`src/lib/api/__tests__/share-navigation.test.ts`, which checks the call sites
rather than a return value — the defect was an extra command fired from three
places, which is a property of the callers.

## 25g. Nothing reaches the car without a reason and a budget

**What:** `src/lib/tesla/budget.ts`. Every call into Tesla declares **why** it is
happening — `user-action`, `screen`, `scheduled`, `wake` — and that reason is a
required, undefaulted parameter of `fetchVehicleData`.

**Why it had to move to the boundary.** The policy that keeps a car asleep lived
entirely in the client hooks: `pollInterval()`, `poll: false`, the sleep switch.
That is a policy with no enforcement, and two paths walked straight past it —
every screen of the /v2 redesign shipped polling a parked car because nobody
passed the third argument, and **`/api/trip-plan` reads the car server-side on
every plan**, which no client hook can see and which the trip screen re-runs as
a destination is dragged. A required parameter is the only version of this
policy the compiler can enforce.

**Three rules:**

1. **A reading is shared for 30 seconds.** Ten re-plans, three screens and two
   tabs inside the window are one call to the car. This removes a whole class of
   accidental traffic without any caller having to be careful. Only
   `user-action` skips it — a refresh button that returns a 29-second-old number
   is a refresh button reported as broken.
2. **200 reads per vehicle per day.** Tesla's own figure is reported as a few
   hundred; ours sits under it with margin so our ceiling fires first and
   legibly, instead of Tesla's firing and every screen breaking at once with no
   explanation. Counted before the request, so a burst cannot slip through.
   `user-action` and `wake` are counted and never refused.
3. **Only a wake may wake.** `allowWake` alone is no longer enough — the reason
   has to agree, so the flag cannot be copied onto a path that is not a wake.

**On vampire drain specifically:** a `vehicle_data` request does **not** wake a
sleeping car; it answers 408. So reads are not what drains a parked battery.
What drains it is keeping an *awake* car awake, and a wake itself, which costs
roughly ten times an idle hour. That is why `wake` is counted separately and
expected to be **zero** on any day nobody pressed the button — the cleanest
single number in the system.

Redis is best-effort throughout: with none, the cache misses and the budget
cannot be counted, so the gate **opens** rather than blocking a real driver over
missing infrastructure.

**Pinned by** `src/lib/tesla/__tests__/budget.test.ts` (the arithmetic and the
asymmetry) and `no-background-wake.test.ts`, which now also checks that every
caller names a reason and that only the wake endpoint claims `"wake"`.

## 25h. Consumption history

**What:** `consumptionByMonth` on `/api/vehicles/[vehicleId]/stats`, charted on
`/insights` under the mileage chart: kWh per month, with that month's own
kWh/100 km, and the window's overall figure in the header.

Distance was already aggregated per month and energy was not, although every
trip row carries `energy_used_kwh` — so the app knew how far the car had gone
and never said what that took.

**The ratio is computed from each month's totals**, not averaged across trips:
averaging ratios weights a two-kilometre errand the same as a four-hundred-
kilometre drive. A month with distance but no energy recorded shows the bar and
says nothing for the ratio rather than printing 0.

## 25f. Nav probe — which way of sending a destination preconditions?

**What:** `/debug` → Unelte → "Preîncălzire: cum trimitem destinația". Sends the
same station three ways, one at a time, and reports what Tesla answered.

**The question.** The car preconditions its battery on the way to a charger only
when it knows the destination *is* a charger. There is no command for it (§25d):
it follows from the navigation. Flux sends `navigation_gps_request` with a bare
`{ lat, lon, order }` — the station's name is read from our database, shown on
screen, and then dropped by `toWaypoint`, which keeps only coordinates. The car
receives two numbers and cannot know what is there.

Sharing the same station from Google Maps **does** precondition. Google Maps
sends a *place*: name and address, which the car resolves against its own POI
database.

**So the hypothesis is that the endpoint is wrong, not the idea** — and the
Android share intent that `share` / `navigation_request` carries is exactly what
Google Maps sends, which is what makes it worth measuring rather than arguing
about.

**The three arms:**

| | Sends | Why |
| --- | --- | --- |
| `navigation_gps_request` | `{ lat, lon, order }` | The control: what the app does today |
| `share` | `share_ext_content_raw` with the address | The Android share intent, i.e. Google Maps' path |
| `navigation_request` | the same body, older endpoint name | timdorr's docs note the endpoint was renamed; Fleet API may accept either |

**Read the car, not the panel.** The panel reports whether Tesla *accepted* the
command; whether the battery starts warming is visible only on the car's climate
screen, a minute or two later. That is the actual finding.

Needs a linked Tesla — the simulator has no navigation, and what a real car's
navigation does with the destination is the entire question.

**Key files:** `src/components/debug/nav-probe.tsx`,
`src/app/api/debug/nav-probe/route.ts` (auth + ownership + rate limit, like any
other vehicle route — a probe is not an excuse to skip them).

**Why a probe and not a change:** the last time someone here acted on a
hypothesis about a Tesla command without measuring it, `set_preconditioning_max`
turned on Max Defrost every time a driver sent a destination.

## 25e. Charge and precondition schedules (2024.26+)

**What:** four commands — `add_charge_schedule`, `remove_charge_schedule`,
`add_precondition_schedule`, `remove_precondition_schedule` — the pair Tesla
says to prefer over `set_scheduled_charging` and `set_scheduled_departure` from
firmware 2024.26. The older two are kept for cars below that.

**The thing worth understanding about them: a schedule is bound to a PLACE.**
Both take `lat`/`lon`, and the schedule fires when the car is parked there. So
"precondition at 08:00" is not a command you send at 07:30 — it is a standing
property of a location, which is why it survives being asleep and why the car
can start warming before you ask.

**Parameters, transcribed rather than inferred.** Every name and its
optionality comes from `pkg/proxy/command.go` in
[teslamotors/vehicle-command](https://github.com/teslamotors/vehicle-command) —
the file that parses and rejects these requests, and therefore the only source
worth copying from:

| | |
| --- | --- |
| `add_charge_schedule` | `lat`, `lon`, `days_of_week`, `start_time` + `start_enabled`, `end_time` + `end_enabled`, `enabled`, `one_time`, optional `id` |
| `add_precondition_schedule` | `lat`, `lon`, `precondition_time`, `days_of_week`, `enabled`, `one_time`, optional `id` |
| `remove_*_schedule` | `id` |

Times are minutes past local midnight. `days_of_week` is a comma-separated list
of day names, or the words `ALL` and `WEEKDAYS`; anything else is rejected by
Tesla's proxy as "unrecognized day name", which would reach a driver as a
generic failure — so the API route validates the string against exactly
Tesla's list before sending. Each end of a charge window has its own enable, so
"charge from 23:00" and "charge until 07:00" are separately expressible. `id` is
omitted when not given, because Tesla then assigns the current unix second, and
sending `id: 0` would be a real id and the wrong one.

**Why the parameters were copied and not reasoned about:** the last command in
this codebase written from a guess about what its name implied was
`set_preconditioning_max`, and it turned on Max Defrost every time a driver sent
a destination to the car (§25d).

**Key files:** `src/lib/brands/tesla/command-map.ts`,
`src/app/api/vehicles/[vehicleId]/commands/route.ts`, `src/lib/mock/engine.ts`.
Wire format pinned by `src/lib/brands/__tests__/schedule-commands.test.ts`.

**Not done yet:** no screen sends these. The UI still sends the older pair,
which takes only a time — the new ones need a location, and the natural source
is the home address in preferences, with a picker for anywhere else. That is
the next step, not an oversight.

## 26. The /v2 redesign — closed, and what came out of it

**`/v2` is deleted.** It ran for weeks beside the shipping app as a staging
area for a redesign, and it was judged the way it was always meant to be
judged: both versions open on the same screen, same data, same minute. On the
car's screen v1 looked and worked better, so v1 is what remains.

That was the plan's own rule, written when the route was created: *every ported
screen either replaces the original or is deleted, because a permanent /v2 is
the worst of the three outcomes.* It closed on that rule rather than against it.

**Nothing of value was lost, because almost none of it lived in `/v2`.** The
route's third stated reason for existing was that it must import the same hooks
and the same API routes — so the work landed in the shared layer throughout:

- **The battery discipline.** `pollInterval()`, the wake endpoint, `?cached=1`,
  the sleep switch, the call log, last-known readings. §25.
- **Every command doing something.** `chargeAmps`, `isChargePortOpen`,
  `isRemoteStartActive`, the scheduled-departure fields, the mock engine
  effects, and `optimisticPatch` covering every command with a state field.
- **The browser GPS finding and `useHere`.** §25b–25c.
- **The map**: the selected station drawn outside the cluster layer, `PanTo`,
  and the road drawn to a selection through `POST /api/route`.
- **52 defects**, each fixed in the real app rather than only in the new one.
  The full list is `docs/REDESIGN-V2.md`, which is kept as the log.

**What was ported forward at the end**, because it existed only in `/v2`:

- **`StatusPanel`** (`src/components/vehicle/StatusPanel.tsx`, on `/commands`).
  Five chips — doors, windows, bonnet, boot, port — with a schematic that
  appears only when it has something to say. It answers *which* door, which
  v1 never showed at all: `doorsOpen` and `windowsOpen` arrive per corner and no
  control can say "the rear left" without becoming four controls nobody wants.
  Windows are deliberately not on the schematic, and an open window must
  therefore not summon it — that was a bug before it was a decision.
- **Stable noun labels with the state beside them.** `AllCommands` said
  `Deschide portul` / `Închide portul` as two separate controls, neither of
  which said which one the port was in. One control now, named `Port de
  încărcare`, with `DESCHIS` / `ÎNCHIS` under it. The name holds still and the
  state word does the moving — with an imperative label, one tap renamed the
  control *and* flipped its appearance, so there was no fixed point to read the
  change against.
- **Honest accessible names** on `CommandPanel`'s circular buttons. They have
  an icon and no visible text, so `aria-label` is the only thing that says what
  they are, and it was an imperative that flipped with the state: a screen
  reader heard the control rename itself on every tap.
- **Live position** on the charging map, replacing a one-shot locate.

**Known, and deliberately not carried over:** `CommandPanel` is still a row of
circular icon-only buttons. The redesign's criticism of that — an icon with no
label asks the driver to guess — still stands, and is now recorded here rather
than fixed, because v1's look is what was chosen and redesigning it was not
what was asked for.


---

## 25i. What the car is, and what that changes

**What:** The trim table in `src/lib/tesla/api.ts` now carries two facts per
badge, not one: the rated range a state-of-health estimate is measured against,
and the **battery chemistry**. Chemistry is the one that changes what a driver
should do, and it changes it in opposite directions:

- **NMC/NCA** — happiest between roughly 50% and 80% day to day; sitting at 100%
  for days is what ages it. Charge full before a long trip, not as a habit.
- **LFP** — wants 100% regularly. That is how the BMS recalibrates its range
  estimate, and the chemistry does not mind the time there.

Advice built on the wrong one is not vague, it is backwards. So
`batteryChemistry(config)` returns `null` for a badge that is not in the table,
and the UI says nothing rather than guessing. Two badges are mapped today:
`model3:p74d` (Performance, NMC) and `model3:74d` (Long Range AWD, NMC).

**Where the badge comes from:** `vehicle_config.trim_badging`, which the car
reports about itself. It was requested in `TESLA_VEHICLE_DATA_ENDPOINTS` all
along and never read, while the variant was being guessed from the VIN — which
cannot carry it. A VIN gives the model line and the body shell; it does not say
which pack is fitted.

**When the badge is unknown:** `/insights` shows the measured range at 100% (a
figure the driver can check against their own dash in one glance) and, instead
of a percentage, the badge itself: *"No state of health for this trim yet — the
car reports model3:xyz."* That turns a silent gap into a report anyone can act
on, which is how the last wrong baseline was caught.

**Tesla's own test is authoritative — where the car has it.** The estimate here
is derived from range; the car has a real one at **Controls → Service → Battery
Health**. But that entry only exists on software **2025.8.3 or newer**, needs AC
charging of at least 5 kW (a Supercharger will not do), and Tesla has moved and
removed it between builds. The first version of this string named the path
flatly and the field-test car did not have it — pointing a driver at a menu that
is not there is the same failure this repo keeps rediscovering, so the condition
is now part of the sentence, together with the check anyone can do instead:
compare the full-range figure with what the car shows at 100%.

**It has to survive the car sleeping.** The badge arrives only with a live
read, and a parked Tesla is asleep most of the day — so on the first cut the
advice appeared for the few minutes the car happened to be awake and vanished
the rest of the time, which reads as a broken feature rather than as a sleeping
car. The badge is a fact about the vehicle, not a reading, so it is written once
to `vehicles.trim_badge` (migration `050`) and `loadLastKnown` answers from it.
Same for the simulator: a field added after a snapshot was written is simply
absent from the stored JSON, so `sanitizeState` backfills it and every mock car
created before the change gets it on the next tick.

**How to use:** UI `/insights` → Battery health (it is a section on that page,
not a new menu entry). No new call to the car — the data was already in every
`vehicle_data` response.

**Key files:** `src/lib/tesla/api.ts` (`TRIM_FACTS`, `trimKey`,
`batteryChemistry`, `chemistryForBadge`, `estimateSoH`), `src/types/vehicle.ts`
(`batteryChemistry`, `trimBadge` on `VehicleState`),
`src/lib/tesla/last-known.ts`, `src/lib/mock/persistence.ts` (`sanitizeState`),
`src/app/api/vehicles/[vehicleId]/state/route.ts`,
`supabase/migrations/050_vehicles_trim_badge.sql`,
`src/app/(dashboard)/insights/insights-client.tsx`,
`src/lib/tesla/__tests__/soh.test.ts`.

**Dependencies:** none. Adding a trim is one line in `TRIM_FACTS`.

### VIN position 5 is the body, not the trim

Same commit, same cause. `vin-decoder.ts` read position 5 through a
`VARIANT_MAP` that called `E` "Standard Range RWD" — so `AddVehicleModal`
introduced a Model 3 Performance to its owner as a Standard Range. Position 5
encodes the **body**: `E` is the four-door sedan, and every Model 3 has one.
It is now `BODY_MAP`, `VinInfo.body`, and the modal shows `Model 3 · Sedan,
4 uși` — true, and about the shell rather than the drivetrain.

Also fixed there: `TESLA_WMI` was `startsWith("5YJ")`, the Fremont code. Cars
built in Berlin (`XP7`), Shanghai (`LRW`) and Austin (`7SA`) were rejected as
not-a-Tesla — which is every European car, including the one this app is being
field-tested in.

---

## 27. Command feedback — the car in the state you just put it in

**What:** A successful command no longer confirms itself with "Comandă trimisă".
Where the artwork depicts the result, the toast becomes a small card showing the
car in the state it just went into, captioned with the thing and its new state —
`Uși · Deblocate`, `Sentry · Pornit`, `Încărcare · Pornită`. It springs in and
clears after 2.2s.

"Command sent" is true of every command and therefore says nothing about the one
that was pressed. A picture answers the question a driver actually has — *did
the thing I meant happen* — in the time this moment gets, which is a glance.

**Two rules keep it honest:**

- **No picture beats a wrong picture.** Only commands whose outcome the art
  genuinely shows are mapped. There is no frame of an open charge port — the
  nearest one has a cable plugged in, which reads as *charging* — so both port
  commands are deliberately unmapped and fall back to the plain toast. Same for
  honk and every numeric setter.
- **The caption is a noun and its state, never an imperative.** By the time the
  card is on screen the door is already unlocked; a label that still commands is
  a label that lies about when it is read. This is the same rule the toggles
  follow (§26). Momentary actions with no resulting state — flash, remote start
  — carry the action name alone. No new strings: the captions reuse the toggle
  labels already in all five locales.

**Where the art came from:** an illustration sheet supplied by the owner, sliced
into nine 186×143 WebP frames, 40 KB for the set. The sheet's own state grid was
not usable as a state *display* — the frames are visibly different cars, the
labels are baked into the pixels in English, and states must compose (charging
*and* boot open *and* sentry), which a flat image cannot do. As a one-at-a-time
confirmation, shown for two seconds and never side by side, none of that
matters, which is why this is the use it got.

**The caption was over the picture first, and was unreadable.** The cars are
white on a pale ground, so white-on-scrim had almost no contrast exactly where
the words landed, and a scrim dark enough to fix it covered the sill and wheels
— the parts carrying the state. Moving the caption onto the card's own surface
fixed it. Invisible in the source; obvious the moment it was rendered.

**How to use:** press any mapped command anywhere (`/commands`, the dashboard
panel, the charging card). Nothing to configure.

**Key files:** `src/lib/vehicle/command-art.ts` (the map),
`src/components/vehicle/CommandFlash.tsx`, `src/hooks/useVehicleCommand.tsx`
(renamed from `.ts` — it renders JSX now), `public/car-states/*.webp`,
`src/lib/vehicle/__tests__/command-art.test.ts` (which checks every mapped name
resolves to a file that exists, since a typo would fail silently as a broken
image inside a toast that is gone in two seconds).

**Dependencies:** sonner (`toast.custom`), framer-motion. `MotionConfig
reducedMotion="user"` in the providers already downgrades the spring to a fade
for anyone who asked for less motion.

---

## 28. Activity for a real car — derived from what it was seen doing

**What:** `trips` and `charging_sessions` were written by the simulator and by
nothing else. For a linked Tesla that made the activity feed, the savings and
CO₂ tiles, the monthly consumption chart and the planner's personal-efficiency
figure **permanently empty** — and none of them said why, which is how "7 days
and 30 days show the same thing" gets reported. Both windows were empty.

They are now reconstructed from `vehicle_snapshots`, which already carried
odometer, battery level, charging flag and position with a timestamp.

**What survives sparse readings, and what does not.** A snapshot is written at
most every five minutes while a screen is open, and once a day from the cron —
reading more often costs quota and, on a sleeping car, battery. So:

| | |
| --- | --- |
| **Distance** | Exact. An odometer difference is right however far apart the readings are. |
| **Energy** | Close. Battery-level difference × pack capacity; the percentage is an integer, so a short hop is coarse. |
| **Trip count** | A **lower bound**. Three errands between two readings arrive as one. Nothing can recover the three. |
| **Average speed** | Left **null** when any gap in the run exceeds 30 min. Dividing a day's driving by a day's elapsed time gives a number that looks like a speed and is not one. |

Totals are therefore trustworthy and counts are not, which is the right way
round — savings, CO₂ and consumption are all sums. `/insights` states this under
the activity tiles for a live car rather than leaving the numbers to be quietly
disbelieved.

**Other rules the derivation follows:** an odometer difference under 300 m is
rounding, not a journey; a pair of readings more than a day apart produces no
trip at all rather than a twenty-hour one; a trip the car charged during reports
no energy, because the level difference then says the opposite of what was used;
a single reading with the charging flag set is not a session, having neither
duration nor energy.

**Idempotent by construction.** Rows are marked `source = 'derived'` and upserted
on `(vehicle_id, started_at)` against a partial unique index. Re-running is the
normal case — a trip still in progress last pass has more snapshots now and must
grow, not appear twice. Simulated and seeded rows have a null source, sit outside
the index, and cannot be touched by this. The pass recomputes a trailing 30 days
each run rather than tracking a watermark: a watermark has to be right forever, a
window only has to be re-run.

**Two bugs this depended on, fixed in the same change:**
- **The daily cron threw away the reading it took.** It fetched a state to
  evaluate alerts and never stored it, so `vehicle_snapshots` only gained rows
  when someone had a screen open — and the job `OPERATIONS.md` describes as
  existing "to keep history continuous" did not keep any.
- **It returned early when notifications were off**, so with the feature flag
  down the whole job did nothing at all. Only the alerting half is gated now.

**How to use:** nothing to switch on. Apply migration `052` from `/debug`, then
the 06:00 cron fills history forward. `/insights` shows it.

**Key files:** `src/lib/vehicle/derive-activity.ts` (pure, all the judgement
calls, 14 tests), `src/lib/vehicle/persist-activity.ts`,
`src/app/api/cron/poll-vehicles/route.ts`, `src/lib/tesla/last-known.ts`,
`supabase/migrations/052_derived_activity.sql`.

**Dependencies:** none new. Pack capacity comes from `getModelSpec`.

### Also: `spatial_ref_sys` and the Supabase linter

Migration `051` closes `rls_disabled_in_public` on `public.spatial_ref_sys` —
PostGIS's table of coordinate reference systems, which lands in `public` because
that is where the extension was installed. Nothing in it is ours or secret, but a
`public` table with RLS off is readable by `anon` through PostgREST, and "it is
only reference data" is the reasoning that leaves the next one exposed too.

It is not a one-liner: the table is owned by the extension, so
`ENABLE ROW LEVEL SECURITY` needs ownership we may not have, and a migration that
died there would block every migration after it. So the ALTER is attempted inside
a `DO` block that catches `insufficient_privilege`, and the grants to `anon` and
`authenticated` are revoked either way — which removes the same exposure from the
other end. Every PostGIS query in the app runs through the service-role client,
which bypasses RLS and keeps its grants.

---

## 29. Pausing the car — how the integration switches off without lying

**What:** The Tesla integration can be switched off entirely, so it issues no
requests and incurs no charges, while the code stays in the repo to be brought
back later. The switch is the existing `LIVE_INTEGRATIONS` env var: unset it (or
drop `tesla` from it) and OAuth, the daily cron, the trip-plan read, the state
screen, commands, wake and the nav probe all stop.

**Why it needed code and not just a config change.** Every route that talks to a
car is shaped `if (isLiveEnabled(brand) && data_source === "live") { …reach the
car… }` and then **falls through to the simulator**. That is safe while the flag
is up and dangerous the moment it comes down, because a real Tesla then lands on
the mock path:

- `/api/vehicles/[id]/state` reached `createInitialSnapshot` and **invented a
  vehicle** — a fabricated battery level shown to the owner of a real car;
- `/api/vehicles/[id]/commands` would have applied the command to that invented
  snapshot and answered "locked" while nothing left the building.

Neither throws, logs, or looks wrong in review. So `isLiveVehicleDormant()` names
the state and both routes check it **before** the live branch: state answers from
`vehicle_snapshots` (or 503 `LIVE_PAUSED` when there is nothing stored), commands
refuse with `LIVE_PAUSED`. A simulator now only ever answers for a vehicle that
was created as one.

**The ungated paths — three, not one.** `/api/debug/nav-probe` checked
`data_source` and not the flag. Then the live diagnostics turned up two more:
`/api/internal/debug/tesla-fleet-status` and `/api/internal/debug/tesla-partner`
call Tesla and checked nothing at all. Being admin-only made them feel exempt,
but the admin is the person whose car is linked and `fleet_status` is billed like
any other request. All three check `isLiveEnabled` now.

**And the list is derived, not written.** The first sweep test listed routes by
hand, from a grep for four function names — which is exactly why it missed those
two, and exactly how `LAUNCH-CHECKLIST.md` came to describe a repo that no longer
existed. The test now walks the route tree, finds every `route.ts` importing from
`@/lib/tesla/`, and requires the flag, with a small allowlist naming *why* each
exempt route reaches no network. A new Tesla-touching route is caught the day it
is added.

**What the driver sees.** A linked car returns its last stored reading with
`linkPaused: true`, and the dashboard's "last seen" chip becomes **"Legătură
oprită"**. Under the old label a paused link reads as a car that is merely
asleep — plausible, and not what happened.

**How to verify it is really off:** `teslaCalls` in `/debug` shows zero reads,
zero commands and zero wakes across a full day. That is the check that cannot be
fooled by an unexercised code path.

**Key files:** `src/lib/live-integrations.ts` (`isLiveEnabled`,
`isLiveVehicleDormant`), `src/app/api/vehicles/[vehicleId]/{state,commands}/route.ts`,
`src/app/api/debug/nav-probe/route.ts`,
`src/app/(dashboard)/dashboard/dashboard-client.tsx`, `src/types/vehicle.ts`
(`linkPaused`), `src/lib/__tests__/dormant-live-vehicle.test.ts` — which pins both
the guard order and the list of every route that must consult the flag, because
"no costs" is a claim about all of them at once.

**Dependencies:** none. Bringing the car back is setting `LIVE_INTEGRATIONS=tesla`.


---

## 30. Menus and `/debug`, brought back in line with the product

**Menus.** Three sections, grouped by what someone is doing rather than by which
subsystem owns the screen:

| Section | Items |
| --- | --- |
| Mașina | Garaj, Mașina, Analize |
| Bani | Costuri, **Documente**, Energie |
| Hartă | Hartă |

Two changes, both with a reason:

- **Documents moved out of "the car" and next to Costs.** A document *is* a cost
  here — the OCR pipeline exists to turn bills into the monthly figure — and
  splitting them made the paid product read as two unrelated features.
- **`/charging-map` is gone from the menu and is now a redirect** to
  `/map?mode=explore`, which uses the same `StationMap`, the same detail sheets
  and the same `GET /api/chargers`. Keeping both was the trap `/trip` already
  documents: two planners produced three bugs in a row from features landing on
  one screen only. Redirecting rather than deleting keeps old links working.

The mobile tab bar is Mașina · Hartă · Mai multe, and every link in all three nav
files is checked against the pages that actually exist (§29 note below).

**`/debug`.** It described a product that no longer exists. Now:

- **The goal line** was "real customers driving with Flux, with their Tesla
  connected". It is now about paying customers who know their car's costs from
  their own paperwork — which is what the spec says we are selling.
- **"Pasul următor" reads off the roadmap** instead of carrying its own Tesla
  branch, so the headline sentence cannot drift from the list rendered directly
  beneath it.
- **The log groups were silently swallowing errors.** Entries were split into
  tesla / sources / other, and the Tesla panel was deleted without the group —
  so every `vehicles/*` line, which the simulator still writes, was filtered
  into a bucket nothing rendered while still counting toward the total. Two
  groups now: charger connectors, and everything else.
- Gone with the integration: the **🚗 Mașina** section, the sleep-and-traffic
  panel, the Tesla start checklist, the call counters, the partner-key table,
  fleet status, the keypair generator and the `car` report.

**Key files:** `src/components/layout/{Sidebar,SlideUpMenu,BottomNav}.tsx`,
`src/app/(dashboard)/charging-map/page.tsx`, `src/lib/roadmap.ts`,
`src/app/(dashboard)/debug/debug-client.tsx`,
`src/components/layout/__tests__/nav-targets-exist.test.ts`.

**Dependencies:** none.


---

## 31. A vehicle is a record, not a connection

**The gap this closes.** `POST /api/vehicles` creates simulators only — its own
comment says so, because a real car used to arrive through the Tesla OAuth flow.
With that flow deleted there was **no way to add your own car at all**, while the
paid product is entirely about attaching paperwork to one. The single remaining
real car was an orphan of a flow that no longer exists, and the dashboard showed
it as a blank page wearing a green **Live** badge.

**`data_source: 'live'` is now `'real'`** (migration `053`). "Live" described a
connection; what the row means is *your car* as opposed to the simulator. Keeping
the old name is how an empty screen ends up labelled Live — the badge read
`!isSimulated`, so the car we never read was the one called live.

**The dashboard is two screens, because it is two things:**

| | |
| --- | --- |
| **Your car** | Odometer with its reading date, this month's cost, and the next document to expire. |
| **Demo** | The battery hero, charging card and stat chips — unchanged. It is the showcase. |

The deadline is why the screen exists: nobody opens an app to look at a number,
they open it not to be fined. It gets its own row rather than a third tile, and
turns amber under a fortnight. `GET /api/vehicles/[id]/record` answers all three
in one request; each is **null rather than zero** when nothing has been uploaded,
because "0 lei this month" is the more confident of the two wrong answers.

**`odometer_readings`** (migration `053`) — `vehicle_id`, `km`, `recorded_at`,
`source` (`manual` | `document` | `photo`), `confidence`. A separate table rather
than a column on `vehicles`, because a reading is an observation with a time and
a source, not a property of the car; and rather than `vehicle_snapshots`, because
mixing hand-typed numbers into a telemetry table with no marker is the ambiguity
that produced C1–C5. RLS checks ownership through `vehicles`.

**Gone with the change:** the `LiveBadge`'s second mode (replaced by `DemoBadge`,
which has only the state that can be true), `isDataFresh` on the record path — a
record has no freshness — the `live_label` and `chip_link_paused` strings in all
five locales, and `VehicleState.linkPaused`.

**The write side, added after the read side shipped without it.** `POST
/api/vehicles` now takes a `kind` that **defaults to `real`** — a simulator is
the thing you ask for explicitly, not the thing you get by accident — and an
optional opening `odometerKm`, because the moment someone is filling in a form
about their car is the moment they can see its dashboard. A real car seeds no
simulator snapshot: doing so is how a fabricated battery level ends up presented
as somebody's own reading.

`POST /api/vehicles/[id]/odometer` records later readings, and
`VehicleRecordCard` has the field on it rather than behind anything. The photo of
the car's screen and the reading lifted off an ITP certificate arrive through the
OCR pipeline into the same table, but neither is always to hand, so typing it is
the path that always works.

**Three of the four sources are now live.** Typed by hand (the card, and the
opening reading on the add-vehicle form), and **lifted off a document by the OCR
pipeline**: ITP/TÜV/MOT reports, service and tyre invoices, damage estimates —
and a photo of the instrument cluster or centre screen, which is the clearest
case of all and the one that needed the most care, because it is not a document.
Pass 1 classifies it `unknown` so the richer car prompt runs; the car prompt
returns `other` for it, so the reading is recorded **before** the car-document
fork rather than inside it, and the photo is marked `done` once its only content
has been read — asking someone to review it would be asking them to review a
completed task.

The prompt converts miles (`× 1.609344`; a UK MOT read as kilometres understates
mileage by 38% and inflates every cost/km figure by the same amount), takes the
**higher** of intake and handover when a service invoice prints both, is given
the list of look-alike numbers to ignore (invoice totals, VIN digits, cmc, kW,
policy numbers), and is told plainly that **a guessed mileage is worse than
none**. The schema drops anything outside 1–999,999 and sends an unparseable
value to `null` rather than failing the document: the reason someone uploads an
ITP certificate is the expiry date, and a bad mileage must not cost them that.
Nothing in the odometer path can fail a document — a refusal is logged.

A mileage confidence is carried **only when a mileage was read**. An RCA policy
has none, and a 0 would be averaged in and drag a flawless extraction under the
0.7 threshold — the same way three padded zeroes once made it impossible for any
car document to reach `done`.

**The two guards are the whole point of that route.** Cost per kilometre is a
difference between two readings, so one bad reading poisons every figure after
it — and the dangerous error is not a crash, it is a plausible number: **79,449
typed as 794,490 looks entirely reasonable** and an average will quietly absorb
it. An odometer only ever increases, and it increases at a rate a car can
achieve, so a reading below the previous one and a jump implying more than
1,000 km a day are both refused with `422` and their own error codes — the card
then says which happened, because a driver can fix a typo they are told about and
can only retry one they are not. The gap is measured in days rather than assumed.

Both guards now live in **`src/lib/vehicle/record-odometer.ts`**, the one place a
reading gets written, because OCR became a second writer and two similar-looking
guard blocks that must never diverge is exactly the thing to have one of — the
machine reads far more numbers than a person types. The route keeps only the
translation to HTTP; `guards.test.ts` shrank to that, and the arithmetic is now
unit-tested against real values instead of asserted as source text.

**That change immediately found a defect.** The ceiling was pro-rated inside a
day, so 900 km recorded sixteen hours after the last reading was refused — and
900 km in sixteen hours is Bucharest to Vienna, not a typo. The constant means
"nobody drives further than this in a day", not "nobody sustains this rate", so
the gap is floored at one full day. Eleven assertions on the arithmetic, seven on
the HTTP mapping, fifteen on the extraction.

**And the form now asks.** `AddVehicleModal` opens with the question that
changes the rest of it — *my car* or *simulator* — starting on **my car**, and
posts the `kind` it was told. Your own car gets a mileage field; a simulator gets
the scenario grid. Neither gets the other: a real car has no scenario to
simulate, and sending one anyway is precisely how this form came to create
simulators while the route had already defaulted to `real`. A mileage that is not
a number is refused rather than dropped, because dropping it silently leaves the
driver believing the reading was saved.

Nothing type-checks across that boundary — JSON on one side, a zod schema on the
other, and `kind` optional — so `add-vehicle-contract.test.ts` reads both files
and pins the agreement in eight assertions. The bug was a field one side forgot;
a shape check across both is what catches it.

**How to use it:** the *Add vehicle* button in the top bar or on `/garage`.

### The month-end reminder, and the honest gap

**The reminder.** `/api/cron/poll-vehicles` asks for this month's mileage once
near the end of each month. It rides on the daily job rather than getting a cron
of its own — that job already walks every active vehicle and already has the
user's preferences and locale to hand.

The window opens **three days out**, not on the last day, so a missed cron run
does not cost the whole month; a month-keyed row in `vehicle_alert_state` (the
same table as the weather alerts) is what stops it firing on the second and third
day. It is written **after** the send, so a failure retries tomorrow. Real cars
only: a simulator's odometer is invented, and asking its owner to check it is
asking them to confirm a number the app made up. A reading already given this
month silences it — asking for something already supplied is the fastest way to
have a reminder switched off.

The date logic is a pure function (`src/lib/vehicle/odometer-reminder.ts`)
because a judgement about dates written inline is one nobody checks at the end of
February. Twelve assertions cover 28-, 29-, 30- and 31-day months. **Running them
under `TZ=Pacific/Kiritimati` found a defect:** `new Date(y, m + 1, 0)` builds
midnight in the *server's* zone and `.getUTCDate()` then reads the previous day's
number off it at any positive offset, so the month came out a day short and the
window opened early — and it passed every test that ran in UTC.

**The honest gap.** Cost per kilometre needs a cost and a distance, and it is the
figure the pricing page promises. When it cannot be computed, `/api/costs`
returns `kmSource` (`"odometer"` / `"trips"` / `null`) and `odometerReadings`, and
the screen says **which half is missing** in a row with space for a sentence,
linking to the card where a reading goes. A chip can only fit a dash, and a dash
is a dead end nobody can tell from a broken screen.

**It never estimates.** An assumed 15,000 km a year would fill this page with
numbers indistinguishable from measurements, and cost per kilometre is the one
figure here where being believed and being unverifiable is the worst combination
available.

**Key files:** `src/lib/vehicle/odometer-reminder.ts`,
`src/lib/vehicle/__tests__/odometer-reminder.test.ts`,
`src/app/api/cron/poll-vehicles/route.ts`,
`src/app/api/cron/__tests__/odometer-reminder-wiring.test.ts`,
`src/app/api/costs/route.ts`, `src/app/(dashboard)/costs/costs-client.tsx`.

**Dependencies:** the existing notification fan-out (push / email / WhatsApp) and
`CRON_SECRET`; gated by the same `isNotificationsEnabled()` flag as every other
send.

**Key files:** `supabase/migrations/053_vehicle_is_a_record.sql`,
`src/lib/vehicle/record-odometer.ts`,
`src/lib/vehicle/__tests__/record-odometer.test.ts`,
`src/app/api/vehicles/route.ts`,
`src/app/api/vehicles/[vehicleId]/odometer/route.ts`,
`src/app/api/vehicles/[vehicleId]/record/route.ts`,
`src/lib/ai/prompts/car-document-extraction.ts`, `src/lib/ai/document-parser.ts`,
`src/lib/ai/__tests__/odometer-extraction.test.ts`, `src/lib/costs/processor.ts`,
`src/components/onboarding/AddVehicleModal.tsx`,
`src/components/onboarding/__tests__/add-vehicle-contract.test.ts`,
`src/components/vehicle/VehicleRecordCard.tsx`,
`src/app/(dashboard)/dashboard/dashboard-client.tsx`, `src/types/vehicle.ts`.
