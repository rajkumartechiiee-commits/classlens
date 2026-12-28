# ClassLens — Real-Time Lecture Feedback & Doubt Hub

ClassLens solves common problems students face in traditional lecture classrooms: hesitation to ask doubts aloud, one-size-fits-all pacing, passive note-taking, and discovering confusion only during exams.

Students join any session with a 6-character class code (no login required) to send anonymous pace pulses, upvote shared doubts, and answer quick concept-check polls—while faculty watch live updates via **Server-Sent Events (SSE)** and export post-class confusion heatmaps.

## Features

- **4 Core Views**
  1. **Sessions Lobby:** Enter any join code (`DSA101`, `DBMS2`) or browse live and past lectures.
  2. **Student Room:** Anonymous 1-tap pace pulse (`Clear`, `Need Example`, `Too Fast`), anonymous **Doubt Wall** with classmate upvotes, and instant **Concept Check Polls**.
  3. **Confusion Heatmap:** Pure-SVG stacked pace breakdown, overall class pulse donut chart, revision priority table (`Re-explain` / `Review` / `Understood`), and safe CSV export.
  4. **Faculty Console:** Create new sessions with auto-generated join codes, switch active lecture topics live, launch/close concept check polls, and answer top-voted student doubts.
- **Live Sync:** Real-time Server-Sent Events (`/api/sessions/:code/stream`) update connected students and faculty instantly.
- **Built-in Security:**
  - Salted `scrypt` password hashing + expiring bearer tokens in SQLite
  - Strict role-based access control (`student` vs `faculty`)
  - Parameterized SQL queries via Node.js built-in `node:sqlite`
  - Formula-injection-safe CSV exports, CSP headers, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and HTML escaping against XSS

## Tech Stack

- **Backend:** Node.js (`>=22.5`, tested on `v24.16.0`), built-in `node:http`, `node:crypto`, Server-Sent Events
- **Database:** SQLite via Node.js built-in `node:sqlite` (`DatabaseSync`), schema in [`db/schema.sql`](db/schema.sql)
- **Frontend:** Semantic HTML5, responsive CSS3, modular ES JavaScript (`app.js`, `charts.js`) — **zero external npm dependencies and offline-ready**
- **Testing:** Node.js built-in test runner (`node:test`)

## Quick Start

```bash
cd classlens
npm start
```

Open `http://127.0.0.1:3001` in your browser.

### Seeded Demo Sessions & Accounts

- **Live class code:** `DSA101` *(Recursion, Call Stack & Time Complexity)*
- **Past class code:** `DBMS2` *(Database Normalization)*

| Role | Email | Password |
|------|-------|----------|
| **Faculty** | `faculty@classlens.local` | `Teach@123` |
| **Student** | `student@classlens.local` | `Study@123` |

### Commands

```bash
npm test      # Run automated API integration tests + latency check
npm run dev   # Start with auto-reload on file changes
npm run reset-db  # Delete local SQLite database to re-seed fresh
```

## API Overview

| Method | Endpoint | Auth | Purpose |
|--------|----------|------|---------|
| `GET` | `/api/health` | Public | Server health and counts |
| `POST` | `/api/auth/register` | Public | Register a student account |
| `POST` | `/api/auth/login` | Public | Sign in and receive bearer token |
| `POST` | `/api/auth/logout` | Optional | Revoke session token |
| `GET` | `/api/auth/me` | Required | Fetch signed-in user |
| `GET` | `/api/sessions` | Public | List active and ended lecture sessions |
| `POST` | `/api/sessions` | Faculty | Create lecture session and join code |
| `GET` | `/api/sessions/:code` | Public | Full snapshot (topics, heatmap, doubts, polls) |
| `PATCH` | `/api/sessions/:code` | Faculty | Switch active topic or end/reopen session |
| `GET` | `/api/sessions/:code/stream` | Public | Real-time SSE event stream |
| `GET` | `/api/sessions/:code/export` | Public | Download post-class CSV confusion summary |
| `POST` | `/api/sessions/:code/pulses` | Public | Send anonymous pace signal |
| `POST` | `/api/sessions/:code/doubts` | Public | Post anonymous or named student doubt |
| `PATCH` | `/api/sessions/:code/doubts/:id` | Faculty | Answer and mark doubt resolved |
| `POST` | `/api/doubts/:id/upvote` | Public | Toggle classmate upvote on a doubt |
| `POST` | `/api/sessions/:code/polls` | Faculty | Launch live concept check MCQ poll |
| `PATCH` | `/api/sessions/:code/polls/:id` | Faculty | Close an active poll |
| `POST` | `/api/polls/:id/vote` | Public | Vote in an active poll |
