# AGENTS.md

Canonical instructions for AI coding agents working on RescueAI. Read this first on every task.

> **Project state (2026-10-27): login and the first request slice work; every other screen is sample data.** `web/` and `api/` build, lint, type-check and test. `docker compose up` serves the SPA and the API from one origin; it deploys to Render (free) with Neon PostgreSQL (D-044). GitHub Actions runs the checks on every pull request. **Built:** phone + password login with server sessions (`users` and `sessions` tables, `/api/auth/*`, role guard; D-052), and every MVP screen for all five roles. **Live (2026-10-27):** the citizen request form (F1: GPS or a map pin, Hindi strings for the new messages unreviewed) posts to `POST /api/requests`, and the on-site commander's queue (F6, partial) reads `GET /api/queue`, scored by `api/src/scoring/request.ts` (F5 automatic severity, P(r)). **Since 2026-11-14 the Admin's Commanders page is live too** (`/api/admin/commanders`: list, create with a one-time temporary password, deactivate and reactivate). **Since 2026-12-07 the on-site queue's request detail shows live recommendations** (F7 + F8: `GET /api/requests/:ref/recommendations`, top 10 volunteers and teams with score breakdowns and reasons, editable required skills, records `first_recommended_at`); selecting responders (F9) is not connected. **Since 2026-12-07 F9 is live too:** the on-site commander ticks responders and sends them for approval or rejects the recommendation; the office commander sees the same queue with an "Awaiting approval" filter and approves all of it or sends it back with a reason (`POST /api/requests/:ref/selections|rejections`, `POST /api/selections/:id/approve|send-back`; D-058). Approval creates offers and deployments. **Since 2026-12-07 F10 is live too:** the volunteer home shows the live offer and accepts or declines it, sees the site on a map once accepted and marks it completed; in the queue's request detail a commander sees every responder's status, withdraws an unanswered offer, marks a team's deployment done and resolves or cancels the request (`GET /api/me/assignment`, `POST /api/assignments/:id/accept|decline|complete|withdraw`, `POST /api/requests/:ref/close`; D-059). The volunteer home's location banner and availability switch are still sample (F2). **Since 2026-12-09 the Admin's Weights page is live too** (`GET`/`PUT /api/admin/weights`: w1-w4, α, β, γ and the Freshness window; each group must sum to 1 and w1 + w2 > 0; AC10). **Since 2026-12-10 the audit log view is live too** (F13: `GET /api/audit`, newest 200 entries, read by both commanders and the Admin; no route writes, edits or deletes an entry). **Since 2026-12-10 the Admin's Users page is live too** (AC25 password reset: `GET /api/admin/users` without phones, `POST /api/admin/users/:id/reset-password` returns a one-time temporary password, ends the user's sessions and writes a `password_reset` audit entry; the Admin cannot reset themselves). **Every other screen shows sample data from `web/src/sample/` and calls no API** (including the office commander's queue) - don't describe them as working features. No other PRD feature (F2-F4, F11-F14) is implemented on the server; F5 has no override. **Since 2026-11-14 every MVP table exists** (volunteer profiles and skills, teams, selections, assignments, the settings row, the append-only audit log; D-056), but only the recommendation, decision and assignment routes use the volunteer, team, selection, assignment and audit tables. Any section below that says **Not established** must be filled in, in the same change that establishes it.

## Project Overview

RescueAI is a web-based decision support system for the response phase of a disaster. Citizens submit rescue requests. The system ranks the requests and recommends verified volunteers and SDRF/NDRF rescue teams, with an explanation for each recommendation. Before anything is dispatched, an on-site commander selects the responders and an office commander approves the selection. It is a B.Tech final-year project (team CSE27-364, GEHU).

- The requirements, MVP scope, user flows and acceptance criteria are in **`docs/PRD.md`**. That file is the source of truth for *what* to build.
- Deadlines (department timeline, see `docs/PLAN.md`): Phase-I Examination Oct 26 – Nov 3, 2026; deployed prototype plus evaluation results by January 2027; Final Report April 2027; Phase-II Examination May 2027.
- `docs/PRD.md` is still a **draft with open assumptions** (see its last section). Do not treat an item marked `[Assumption]` as confirmed. Items marked `[Provisional]` are decided for now but must be reconsidered against scenario data; don't present them as final.

## Architecture Overview

The architecture is **partly built**: the three deployable pieces run and are live, but no feature behind them exists. Full details, diagrams and decision status are in **`docs/ARCHITECTURE.md`**. Read it before any structural change.

In short:
- A React SPA (Vite, Tailwind, shadcn/ui, TanStack Query, Leaflet), installable as a PWA.
- A Node.js + Express API in strict TypeScript, with zod validation and Drizzle ORM on PostgreSQL (no PostGIS).
- Server-side session cookies for login.
- Live updates by polling every ~5 s.
- Deployed as one Docker image (API serving the built SPA from the same origin) on Render, with Neon PostgreSQL (D-044). Docker Compose is the local stack.
- MVP ranking uses the PRD formulas with straight-line distance and no ML.

Anything still marked **Proposed** in `docs/ARCHITECTURE.md` (currently only AD11, the future Python ML service) needs the user's confirmation before you rely on it.

## Repository Structure

Existing:
```
README.md        Public overview: what it is, how to run it, where the docs are
LICENSE          MIT
AGENTS.md        This file
CLAUDE.md        Points to this file
docs/
  PRD.md           Product requirements (source of truth for scope and acceptance criteria)
  DESIGN.md        Design system (read before any UI work)
  ARCHITECTURE.md  Architecture, stack, boundaries and decisions
  RULES.md         Coding rules (read before writing code)
  MEMORY.md        Current project state and session handoff (read at session start)
  DECISIONS.md     Decision log (append-only; supersede, never rewrite)
  TESTING.md       Testing strategy, required tests, Definition of Done
  PLAN.md          Seven-phase delivery plan: dates, scope and exit criteria per phase (Proposed)
  phase1-report/   Major Project Phase-I report (Word + PDF, December 2026). Roll numbers and designation are placeholders.
data/
  disasterIND.csv  EM-DAT India disaster records (783 rows), reference data for scenarios
  uttarakhand/      Uttarakhand reference data. Reference only, never loaded.
    flood_landslide_events.csv
                   22 Uttarakhand flood/landslide events (1998-2026) with place, coordinates,
                   casualties, rescue scale and responders, collected from Wikipedia and news
                   (2026-10-02, 9 added 2026-10-08). Links to EM-DAT by emdat_disno.
                   coord_source says how good the point is: approx_town_centroid,
                   approx_between_places and approx_on_route are estimates; osm_place_node is
                   the named village's OSM point, not the exact site. Reference only.
    rescue_timelines.csv
                   When 13 of those events happened, when the first responders arrived, how long
                   the operation ran and how many were rescued (event_id joins the events file).
                   Free text from news reports. Reference only.
    responder_bases.csv
                   15 SDRF/NDRF bases and posts (plus ITBP/Army units that responded first, which
                   are not PRD team types), with coordinates and a status column. Only the SDRF HQ
                   and NDRF 15th Bn are confirmed; the rest are reported or planned. Reference only.
    settlements_osm.csv
                   13,975 named towns, villages and hamlets in Uttarakhand with district and
                   lat/lon, from OpenStreetMap (2026-10-08). Population is filled for only 61.
                   (c) OpenStreetMap contributors, ODbL: credit OSM wherever it is used.
    landslides_nasa_glc.csv
                   189 Uttarakhand rainfall-triggered landslides (2007-2016) with lat/lon,
                   extracted from the NASA Global Landslide Catalog export (data.nasa.gov).
                   location_accuracy is the error radius (1km-50km). Cite Kirschbaum et al.
                   2010 and 2015 when used. Reference only.
```

Also existing (created 2026-09-18; login and screens added 2026-10-26):
```
web/                   React SPA (Vite, Tailwind v4, shadcn/ui, TanStack Query)
  src/index.css        Design tokens from docs/DESIGN.md. Change a token here, never per component.
  src/App.tsx          path -> page table. src/routes.ts decides which role may open a path.
  src/router.ts        tiny History-API router (usePath, navigate); <Link> is components/Link.tsx
  src/auth/            useSession / useLogin / useLogout and the <RequireRole> guard
  src/shells/          CitizenShell, VolunteerShell, CommanderShell (also used by the Admin)
  src/pages/           one component per screen (login, citizen, volunteer, commander, admin). citizen/RequestPage, volunteer/HomePage (the offer and assignment; F10), commander/LiveQueue (both commanders; with commander/Recommendations for F7-F9 and the F10 Responders section) admin/CommandersPage and admin/WeightsPage are live; the rest are sample
  src/i18n/            en/hi dictionaries (identical keys, tested) and useLang
  src/components/      domain composites (domain.tsx), LangSwitch, Link; ui/ is shadcn CLI output
  src/sample/data.ts   synthetic data behind every screen that isn't connected yet
  src/lib/             api.ts (apiFetch, ApiError), phone.ts, utils.ts (cn, clock for IST times)
  components.json      shadcn CLI config (slate base, CSS variables, @/* alias)
api/                   Express API (strict TypeScript)
  src/app.ts           Express app: /api/health, loadSession, /api/auth, /api/requests, /api/queue, /api/admin/commanders, /api/admin/weights, /api/audit, the F9 decision routes, 404 and error handler (D-035)
  src/auth/            phone rule, session service (bcrypt, SHA-256 token hashes), requireRole
  src/routes/          HTTP handlers: auth.ts (login, logout, me), requests.ts (public POST /api/requests, commander GET /api/requests/:ref/recommendations and GET /api/queue), decisions.ts (F9: on-site select/reject, office approve/send back), assignments.ts (F10: the volunteer's own assignment and accept/decline/complete, commander withdraw/complete/close), admin.ts (Admin-only /api/admin/commanders, /api/admin/weights and /api/admin/users), audit.ts (F13: read-only `GET /api/audit` for commanders and the Admin), http.ts (validation, service-error and 404 helpers)
  src/services/        business rules; requests.ts (create a request, build the queue), recommendations.ts (F7 shortlists for one request), decisions.ts (F9, the only code path that creates offers or deployments), assignments.ts (F10 status changes, reliability counters, closing a request), settings.ts (the settings row: weights, Freshness window), admin.ts (commander accounts, temporary passwords)
  src/scoring/         pure ranking functions; request.ts (F5 severity, F6 P(r), band, sort), responder.ts (F7 volunteer and team shortlists, F8 contributions and reason)
  src/rate-limit.ts    in-memory fixed-window limiter (per IP, or per a chosen key): the public request route (D-036, D-055) and login, per phone and per IP (D-057). truncateAll() resets its counts in tests
  src/db/              Drizzle client, schema (every MVP table; D-056), migrate.ts, seed.ts
  src/test/            integration-test global setup (migrate) and truncateAll()
  drizzle/             generated migrations, applied at API start-up (D-053)
  drizzle.config.ts    drizzle-kit config
Dockerfile             Builds web/ and api/ into one image. This is the deployed unit.
docker-compose.yml     db + app, building that same Dockerfile. Local stack.
render.yaml            Render service definition. DATABASE_URL is set in the dashboard.
neon.ts                Neon branch policy, applied with `neon deploy` (D-045)
package.json           Root manifest for the Neon CLI only - NOT a workspace. Put
                       application dependencies in web/ or api/ (D-043, D-045).
.claude/skills/        Neon agent skills, installed by `neon skills`
.env.example           Copy to .env for docker compose. POSTGRES_PASSWORD is required;
                       SEED_PASSWORD is for `npm run db:seed`.
.claude/launch.json    Preview-pane dev servers: `web` (Vite) and `api`, which reads the
                       git-ignored api/.env.development (one line: DATABASE_URL=... to a local DB)
.env.local             Written by `neon link`. Holds the real DATABASE_URL.
                       Git-ignored - it is a secret, never commit it.
.github/workflows/ci.yml  Lint, type-check and tests for both packages on every PR
```

Everything in `data/` is reference material only. Scenario data loaded through the app must be synthetic (`docs/RULES.md` -> Database Rules).

## Development Commands

npm only. `web/` and `api/` are separate packages with their own `package-lock.json`; there is no workspace root. Run `npm install` in each once.

| Where | Command | What it does |
|---|---|---|
| `api/` | `npm run dev` | API with reload on `http://localhost:3000` |
| `web/` | `npm run dev` | SPA on `http://localhost:5173`, proxying `/api` to port 3000 |
| `web/` | `npm run format` / `npm run format:check` | Prettier |
| `api/` | `npm run format` / `npm run format:check` | Prettier |
| repo root | `cp .env.example .env` then `docker compose up --build` | Whole stack on `http://localhost:3000` - the same image Render deploys |
| repo root | `docker compose down` | Stop it. Add `-v` to also drop the database volume. |
| `api/` | `node --env-file=../.env.local --import tsx src/index.ts` | Run the API against the **real Neon** `production` branch instead of the local container |
| repo root | `neon config plan` | Preview what `neon deploy` would change on the linked branch |
| `api/` | `SEED_PASSWORD=... npm run db:seed` | Create or reset the synthetic demo data: accounts on phones 9000000001-4 (volunteer, on-site, office, admin) and 9000000005-9 (more volunteers), every volunteer's profile and skills, and three teams around Dehradun. Re-running resets them, passwords included. Runs migrations first. |

Deployed at <https://rescueai-70mu.onrender.com>, auto-deploying from `main`. The Neon project is `super-hill-50061651`, branch `production`, linked on 2026-09-18 (D-045). Never print or paste a connection string into a file, a log or a commit; pass `.env.local` with `--env-file` instead.

`api/npm run db:generate` creates a migration from `src/db/schema.ts`; commit the generated `api/drizzle/` files. `api/npm run db:migrate` applies them with drizzle-kit, though the API also applies them itself on start-up (D-053). Seeding Neon is a manual owner step: `node --env-file=../.env.local --import tsx src/db/seed.ts` with `SEED_PASSWORD` set in the shell.

## Build Commands

| Where | Command | Output |
|---|---|---|
| `api/` | `npm run build` | Compiled JS in `api/dist/`; `npm start` runs it |
| `web/` | `npm run build` | Static SPA in `web/dist/`; the image copies it to `./public`, which Express serves |
| repo root | `docker compose build` | The deployed image: SPA + API in one |

## Testing Commands

| Where | Command | What it runs |
|---|---|---|
| `api/` | `npm test` | Vitest, `api/src/**/*.test.ts`, including integration tests. Needs `DATABASE_URL` pointing at a **throwaway** PostgreSQL - the tests empty it (see `docs/TESTING.md`). |
| `web/` | `npm test` | Vitest, `web/src/**/*.test.ts` |
| `api/` | `npm run lint` / `npm run typecheck` | ESLint / `tsc --noEmit` |
| `web/` | `npm run lint` / `npm run typecheck` | ESLint / `tsc -b --noEmit` |

Integration tests run against real PostgreSQL (the CI service container, or a local Docker container - commands in `docs/TESTING.md`). See `docs/TESTING.md` for the strategy and the Definition of Done.

## Code Conventions

All coding rules are in **`docs/RULES.md`**: naming, strict TypeScript, layering, error handling, state management, git and the list of forbidden practices. Read it before writing code.

## Architecture Conventions

- **Build only MVP features F1–F14 from `docs/PRD.md`.** Anything under PRD "Future Features" or "Non-Goals" is out of scope unless the PRD is updated first.
- **Scoring weights must be configurable.** w1–w4, α, β and γ are changed by the Admin without a code change or redeploy (PRD F7, AC10).
- **Explanations must add up.** Each recommendation's per-feature contributions must sum to its displayed score (PRD F8, AC9).

## Database Conventions

The database is PostgreSQL, accessed through Drizzle ORM with drizzle-kit migrations. The entities and data-model rules are in `docs/ARCHITECTURE.md` → Database Architecture. The migration and audit rules are in `docs/RULES.md` → Database Rules.

## API Conventions

See `docs/ARCHITECTURE.md` → API Architecture and `docs/RULES.md` → API Rules.

## Security Requirements

These rules are decided in `docs/PRD.md`:
- **Role-based access control** per PRD AC18. Citizens can reach only the request form. Volunteers cannot see the queue, unassigned requests or other volunteers' locations. Only the Admin creates commander accounts or changes weights.
- **Passwords are stored hashed.**
- **Personal data is restricted to commanders.** Citizen phone numbers and volunteer locations are visible only on the commander (SDRF/NDRF) dashboards. Volunteers (including the assigned volunteer) and the Admin never receive them, and audit snapshots and CSV exports leave them out (AC14, AC18, AC20).
- **Human in the loop, at two levels.** No code path may create an offer or deploy a team unless an on-site commander's logged selection has been approved by an office commander, and that approval is also logged (AC11, AC22).

How these are implemented: `docs/ARCHITECTURE.md` → Security Architecture and `docs/RULES.md` → Security Rules.

## Dependency Guidelines

- Use npm only.
- Use the adopted tool for each job (see `docs/RULES.md` → Dependency Rules).
- Get the user's approval before adding a new framework, database or external service.

## Testing Requirements

- Each MVP feature is done only when the acceptance criteria it covers in `docs/PRD.md` (AC1–AC25) are verified.
- The required tests, the checks to run, and the Definition of Done are in **`docs/TESTING.md`**. Follow it before reporting any task complete.

## Verification Checklist

Before reporting a task complete:
1. The change is within MVP scope (PRD F1–F14) and satisfies the relevant acceptance criteria.
2. Every commander approval rule, audit-log rule and access rule in "Security Requirements" still holds.
3. Lint, type-check and tests pass once they exist. Every command or test you claim to have run was actually run, and you report its real output.
4. The change follows `docs/RULES.md`, and follows `docs/DESIGN.md` if it touches UI.
5. If you added or changed a command, dependency, directory or convention, you updated this file (or `docs/RULES.md`) in the same change.
6. If you made a major architectural change (a new service, datastore, boundary, or change of stack), you updated `docs/ARCHITECTURE.md` in the same change. If you made or changed a significant decision, you added a `docs/DECISIONS.md` entry, superseding the old entry rather than rewriting it.
7. After a meaningful session, update `docs/MEMORY.md` (status, open problems, next steps) and remove anything in it that is out of date.

## Forbidden Changes

- Do not add autonomous dispatch, or any bypass of either approval level (on-site selection or office approval).
- Do not make audit-log entries editable or deletable, through any UI, API or migration.
- Do not implement PRD Future Features or Non-Goals (for example routing, ML models, RAG, chatbot, hospitals and shelters, push notifications, native app, offline mode) without a PRD update.
- Do not treat `[Assumption]` items in `docs/PRD.md`, or Proposed items in `docs/ARCHITECTURE.md`, as settled. Do not silently change them.
- Do not document commands, tools or conventions in this file that do not actually exist in the repo.
- Coding-level prohibitions are listed in `docs/RULES.md` → Forbidden Practices.

## Additional Documentation

- `docs/PRD.md` covers product scope, roles, features F1–F14, user flows, constraints, success metrics and acceptance criteria.
- `docs/DESIGN.md` covers colors, typography, layout, component patterns, states and accessibility (WCAG 2.2 AA). **Read it before creating or modifying any UI.**
- `docs/ARCHITECTURE.md` covers the stack, layers, data model, API areas, data flow, system boundaries, security implementation, deployment, and decision status (Decided or Proposed).
- `docs/RULES.md` covers the coding rules: organization, naming, types, errors, API, database, security, dependencies, state, testing, git, performance, and forbidden practices.
- `docs/MEMORY.md` covers the current state, known problems, next steps and session handoff. **Read it at the start of every session.**
- `docs/DECISIONS.md` is the decision log (D-001 onward): context, options, reasoning and trade-offs for each product and technical decision.
- `docs/TESTING.md` is the testing strategy: the stack, which layer needs which kind of test, mocking and test-data rules, required checks, and the Definition of Done.
- The project synopsis (`Synopsis_CSE27-364.pdf`) is the background research and full long-term vision. It is **not in this repository**. `docs/PRD.md` overrides it on scope.
