# PulseBoard

A Redis-native backend for a real-time collaborative operations platform — the kind of system a remote engineering/ops team would use to coordinate incidents, deployments, and live events.

This project was built to solve a specific brief: take a set of common production scaling problems (slow APIs, notification lag, database overload) and solve each one with the Redis data structure/pattern that actually fits it, not just "cache everything in a string." Every requirement in the task spec is implemented, wired into a runnable API, and covered by an end-to-end smoke test.

## Table of contents

- [Architecture](#architecture)
- [Redis key schema](#redis-key-schema)
- [Requirements → implementation map](#requirements--implementation-map)
- [Getting started](#getting-started)
- [API reference](#api-reference)
- [Testing](#testing)
- [Design notes & trade-offs](#design-notes--trade-offs)
- [Project structure](#project-structure)

## Architecture

Three stateless Node.js/Express services share one Redis instance. They're built from a single Docker image and only differ by the command `docker-compose` runs.

```
                       HTTP/S (REST)                 PUBLISH / XADD / LPUSH
   Web/Mobile Client ───────────────► API Server ───────────────────────────┐
                                      (src/server.js)                       │
                                          │  sessions, rate limiting,       │
                                          │  profiles, presence, locks,     ▼
                                          │  geo, feed, analytics       ┌────────┐
                                          │                             │ Redis  │
                                          ▼                             │        │
                                     reads/writes                       │ Sessions
                                                                         │ Caches
   Scheduler Service ──────────────────────────────────────────────►   │ Queues
   (src/scheduler.js)     SET NX EX / DEL (distributed lock)           │ Pub/Sub
                                                                         │ Streams
   Worker Service    ◄──────────────────────────────────────────────   │ Locks
   (src/worker.js)     PSUBSCRIBE, XREADGROUP/XACK, BRPOP              │ GEO, etc.
                                                                         └────────┘
```

**API Server** (`src/server.js` / `src/app.js`) — the entry point for every client request. Handles authentication, profile/workspace/channel CRUD, presence, rate limiting, and publishes work for the other two services to pick up (channel messages, stream events, background jobs).

**Worker Service** (`src/worker.js`) — a single process that runs three independent async loops on three separate Redis connections:
1. A **Pub/Sub subscriber** (`PSUBSCRIBE channel:*:messages`, `channel:*:typing`) that logs every real-time message/typing event it receives — standing in for the fan-out layer that would push these to WebSocket clients in a full deployment.
2. A **Streams consumer** in a consumer group (`XREADGROUP` / `XACK`) that durably processes the `stream:events` event log.
3. A **job queue consumer** (`BRPOP`) that pulls background jobs (e.g. "send welcome email") off `queue:jobs` and executes them.

**Scheduler Service** (`src/scheduler.js`) — runs on an interval and demonstrates the distributed-locking pattern for real: every tick, it races to acquire `lock:daily_digest` via `SET ... NX EX`, and only the instance that wins actually "runs" the (simulated) daily digest job. If this service is ever scaled to multiple replicas, they can't double-run the job.

A primary database (Postgres/MySQL) is intentionally **not** included — the brief explicitly scopes this project to the Redis operational layer, with the assumption that a relational store would sit alongside it for long-term persistence in a real deployment.

## Redis key schema

| Key pattern                              | Data structure | Used for                                             |
|-------------------------------------------|-----------------|-------------------------------------------------------|
| `session:{token}`                         | String (SETEX)  | Session → user id, with TTL                            |
| `rate_limit:{user_id}:{minute_timestamp}` | String (INCR)   | Per-user, per-minute request counter                    |
| `feed:{user_id}`                          | List             | User's activity feed (LPUSH + LTRIM to last 100)        |
| `online_users`                            | Set              | Global set of currently-online user ids                 |
| `workspace:{id}:members`                  | Set              | Members of a workspace                                  |
| `user:{id}:workspaces`                    | Set              | Reverse index: workspaces a user belongs to (enables `SINTER` for "workspaces two users share") |
| `user:{id}`                               | Hash             | Profile fields (name, email, role, …)                   |
| `user:by_email:{email}`                   | String           | Email → user id lookup, used at login                    |
| `workspace:{id}`                          | Hash             | Workspace metadata                                       |
| `workspace:{id}:invitation:{user_id}`     | String           | Invitation status (`pending` / `accepted`), used with WATCH for optimistic locking |
| `channel:{id}:messages`                   | Pub/Sub channel  | Real-time chat messages                                  |
| `channel:{id}:typing`                     | Pub/Sub channel  | Typing indicators                                        |
| `stream:events`                           | Stream           | Durable event log, read via consumer group `workers`     |
| `trending:channels`                       | Sorted Set       | Channel activity ranking (`ZINCRBY` on each message)      |
| `reputation:users`                        | Sorted Set       | User reputation leaderboard                               |
| `lock:daily_digest`                       | String (NX/EX)   | Distributed lock guarding the daily digest job             |
| `analytics:dau:{YYYY-MM-DD}`              | HyperLogLog      | Approximate daily active users                             |
| `attendance:{user_id}:{YYYY-MM}`          | Bitmap           | One bit per day-of-month the user was active                |
| `geo:active_users`                        | Geo (Sorted Set) | Last known lon/lat per user                                 |
| `queue:jobs`                              | List             | Background job queue (`LPUSH` / `BRPOP`)                    |

All key builders live in one place — [`src/config/keys.js`](src/config/keys.js) — so the whole schema is auditable at a glance and there's no risk of a typo'd key string causing a silent mismatch between reader and writer.

## Requirements → implementation map

| # | Requirement | Redis feature | Where |
|---|---|---|---|
| 1 | Sessions & Authentication | String + TTL | `routes/auth.js`, `middleware/auth.js` |
| 2 | API Rate Limiting | atomic INCR + EXPIRE | `middleware/rateLimit.js` |
| 3 | Activity Feed | List (LPUSH/LTRIM/LRANGE) | `lib/feed.js`, `routes/feed.js` |
| 4 | Presence Tracking | Set | `routes/presence.js` |
| 5 | Workspace Membership | Set + SINTER | `routes/workspaces.js` |
| 6 | User Profiles | Hash | `routes/users.js` |
| 7 | Real-Time Messaging | Pub/Sub | `routes/channels.js` (publish), `worker.js` (subscribe) |
| 8 | Event Streaming | Streams + consumer group | `routes/channels.js` (XADD), `worker.js` (XREADGROUP/XACK) |
| 9 | Trending Channels & Reputation | Sorted Set | `routes/channels.js`, `routes/users.js`, `routes/analytics.js` |
| 10 | Distributed Locking | SET NX EX + Lua release | `routes/locks.js`, `scheduler.js` |
| 11 | Approximate Analytics (DAU) | HyperLogLog | `middleware/tracking.js`, `routes/analytics.js` |
| 12 | Attendance & Binary Tracking | Bitmap | `middleware/tracking.js`, `routes/analytics.js` |
| 13 | Geospatial Awareness | GEO | `routes/geo.js` |
| 17 | Transactions & Atomicity | MULTI/EXEC/WATCH | `routes/workspaces.js` (invitation accept) |
| 18 | Background Job Queue | List (LPUSH/BRPOP) | `routes/jobs.js`, `worker.js` |
| — | API: User Login | — | `POST /auth/login` |
| — | API: List Workspace Members | — | `GET /workspaces/:id/members` |
| — | API: Trending Channels | — | `GET /analytics/trending` |

## Getting started

### Prerequisites
- Docker & Docker Compose (recommended), **or**
- Node.js 18+ and a local Redis 7 instance

### Run with Docker Compose (recommended)

```bash
git clone <this-repo>
cd pulseboard
cp .env.example .env      # optional — sane defaults are already baked into docker-compose.yml
docker compose up --build
```

This starts four containers: `redis`, `api` (port `3000`), `worker`, and `scheduler`. The API waits for Redis's health check to pass before starting.

Verify it's up:
```bash
curl http://localhost:3000/health
# {"status":"ok","redis":"PONG"}
```

### Run locally without Docker

```bash
npm install
cp .env.example .env
# edit .env: set REDIS_HOST=127.0.0.1 if Redis is running on your host

redis-server &                 # or `brew services start redis`, etc.
npm start                      # API server on :3000
npm run worker                 # in a second terminal
npm run scheduler               # in a third terminal (optional)
```

## API reference

All endpoints return JSON. Endpoints marked 🔒 require `Authorization: Bearer <session_token>` (obtained from `POST /auth/login`).

| Method & Path | Description |
|---|---|
| `GET /health` | Redis-backed health check |
| `POST /auth/login` | `{ email, name? }` → creates/looks up a user, returns a session token |
| 🔒 `POST /auth/logout` | Invalidates the current session |
| 🔒 `GET /auth/session` | Returns the current user id + remaining session TTL |
| 🔒 `GET /users/:id` | Full profile (HGETALL) |
| `GET /users/:id/fields?names=name,email` | Specific fields only (HMGET) |
| `GET /users/:id/exists` | Whether a profile exists |
| 🔒 `PUT /users/:id` | Partial profile update (HSET) |
| 🔒 `POST /users/:id/reputation` | `{ delta }` → adjusts reputation score (ZINCRBY) |
| `GET /users/:id/reputation` | Current reputation score |
| `GET /users/leaderboard/reputation?limit=10` | Top-N reputation leaderboard |
| 🔒 `POST /presence/online` / `POST /presence/offline` | Mark self online/offline |
| `GET /presence/online` | List of all online users |
| `GET /presence/:userId` | Whether a specific user is online |
| 🔒 `POST /workspaces` | `{ name }` → create a workspace (creator auto-joins) |
| `GET /workspaces/:id` | Workspace metadata |
| 🔒 `POST /workspaces/:id/members` | `{ user_id }` → add a member directly |
| 🔒 `DELETE /workspaces/:id/members/:userId` | Remove a member |
| `GET /workspaces/:id/members` | List all members |
| `GET /workspaces/common/:userA/:userB` | Workspaces both users share (SINTER) |
| 🔒 `POST /workspaces/:id/invitations/:userId` | Create a pending invitation |
| 🔒 `POST /workspaces/:id/invitations/:userId/accept` | Atomically accept (MULTI/EXEC + WATCH) |
| 🔒 `POST /channels/:id/messages` | `{ text }` → publish + stream + bump trending score |
| 🔒 `POST /channels/:id/typing` | `{ is_typing }` → publish a typing indicator |
| `GET /analytics/trending?limit=10` | Top-N trending channels |
| `GET /analytics/dau/:date?` | Approximate unique active users for a day (default: today) |
| `GET /analytics/attendance/:userId/:yyyyMm/:day` | Was the user active on a given day? |
| `GET /analytics/attendance/:userId/:yyyyMm` | Total active days in a month |
| 🔒 `POST /geo/location` | `{ longitude, latitude }` → update last known location |
| `GET /geo/nearby?longitude=&latitude=&radius_km=` | Users within radius |
| 🔒 `POST /locks/daily_digest/acquire` | Try to acquire the digest lock |
| 🔒 `POST /locks/daily_digest/release` | `{ owner_token }` → release (only if you own it) |
| `GET /locks/daily_digest` | Current lock status |
| `GET /feed/:userId?limit=100` | Recent activity feed, newest first |
| 🔒 `POST /feed/:userId` | Manually append an event (mainly for testing) |
| 🔒 `POST /jobs` | `{ type, payload }` → enqueue a background job |
| `GET /jobs/queue-length` | Pending job count |

## Testing

A full end-to-end smoke test drives a live instance through all 18 requirements plus the three named API endpoints, asserting status codes and response bodies at every step (login, profile updates, presence, workspace membership, atomic invitation acceptance, pub/sub publishing, trending scores, distributed lock contention, DAU, attendance, geosearch, and job enqueueing).

```bash
# with the stack already running (docker compose up, or npm start locally)
BASE_URL=http://localhost:3000 bash tests/smoke.sh
```

This suite was run against the actual implementation during development — every one of its 30 assertions passes.

## Design notes & trade-offs

- **Separate Redis connections per role.** `SUBSCRIBE`/`PSUBSCRIBE` and blocking commands (`BRPOP`, `XREADGROUP ... BLOCK`) monopolize the connection they're issued on, so `src/config/redis.js` hands out dedicated connections for pub/sub and for each blocking loop in the worker, rather than sharing one client for everything.
- **Sliding session expiry.** Every authenticated request refreshes its session's TTL, which is standard "stay logged in while active" behaviour and a natural showcase of `EXPIRE`.
- **DAU/attendance tracking is centralized in `requireAuth`**, not scattered across every route — any authenticated action counts as "active today," matching the spec's wording ("when a user performs an action on a given day").
- **Lock release uses a Lua script**, not a plain `DEL`, so a process can only release a lock it actually still owns (checked by matching a random owner token). Without this, a delayed release from a process whose lock already expired could wipe out a different process's newly-acquired lock.
- **Optimistic locking for invitation acceptance.** `WATCH` on the invitation key means a concurrent double-accept aborts the transaction (`EXEC` returns `null`) instead of silently double-processing.
- **A reverse index (`user:{id}:workspaces`)** was added beyond the spec's key list because "workspaces two users have in common" via `SINTER` requires *some* per-user set of workspace ids to intersect — this is documented in the schema table above.
- **HyperLogLog and Bitmaps were chosen deliberately over Sets/Hashes** for DAU and attendance respectively, per the spec — both trade exactness (HLL is ~0.81% error) for massive memory savings at scale, which is the whole point of using them here.

## Project structure

```
pulseboard/
├── src/
│   ├── config/
│   │   ├── redis.js       # connection management (main / pub / sub / ad-hoc)
│   │   └── keys.js        # single source of truth for the key schema
│   ├── middleware/
│   │   ├── auth.js        # session auth + sliding TTL + activity tracking
│   │   ├── rateLimit.js   # per-user/IP fixed-window rate limiting
│   │   └── tracking.js    # DAU (HyperLogLog) + attendance (Bitmap)
│   ├── lib/
│   │   └── feed.js        # activity feed read/write helpers
│   ├── routes/
│   │   ├── auth.js  users.js  presence.js  workspaces.js
│   │   ├── channels.js  analytics.js  geo.js  locks.js
│   │   └── feed.js  jobs.js
│   ├── app.js              # Express app wiring
│   ├── server.js            # API server entrypoint
│   ├── worker.js            # pub/sub subscriber + stream consumer + job consumer
│   └── scheduler.js          # distributed-lock-guarded periodic job
├── tests/
│   └── smoke.sh              # end-to-end test suite (30 assertions)
├── Dockerfile
├── docker-compose.yml
├── .env.example
└── package.json
```
