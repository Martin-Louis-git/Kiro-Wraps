# Bundesliga Wrapped — AWS Hackathon 2026

A personalised "season in review" experience for Bundesliga fans. The app generates a shareable fan identity card for any of the 26,242 users in the dataset, renders an interactive tactical pitch with real player stats, and plays goal clips streamed directly from S3 — all powered by Amazon Bedrock for AI-generated personas and captions.

Built for the **DFL × AWS Hackathon 2026 — Challenge 1: Build Bundesliga Wrapped**.

---

## Architecture

```
S3 Bucket (hackathon-data-639901417421)
  ├── feeds-exports-24-25/          ← DFL XML feeds (clubs, players, matches)
  ├── SeasonStatistic XML           ← per-club season stats
  ├── Goal Clips (MP4)              ← goal highlight videos
  └── bundesliga_wrapped_           ← 26,242 user behaviour records
      challenge_dataset.json

          │
          ▼
  build_season_summary.py           ← parses XML feeds, aggregates stats
          │
          ▼
  <club>_season_summary.json        ← single JSON consumed by app + proxy

          │                                    │
          ▼                                    ▼
  video_proxy.py  ◄──────────────────  Expo React Native App
  (local HTTP server, port 8765)         BundesligaWrapped/
    ├── GET  /users                         ├── FootballPitch.tsx
    ├── GET  /clips                         ├── FanIdentity.tsx
    ├── GET  /play/<file>  (Range)          └── UserPicker.tsx
    ├── POST /caption  ──► Amazon Bedrock (Claude Haiku)
    └── POST /persona  ──► Amazon Bedrock (Claude Haiku)
```

---

## Prerequisites

| Requirement | Version |
|---|---|
| Python | 3.11+ |
| Node.js | 18+ |
| uv (Python package manager) | latest |
| AWS credentials | S3 + Bedrock access, region `eu-central-1` |
| Expo Go | installed on your phone |

Both your laptop and phone must be on the **same WiFi network**.

---

## Setup — Python Backend

```bash
# Install uv if you don't have it
pip install uv

# Install Python dependencies
uv sync

# Configure AWS credentials
cp .env.example .env
# Edit .env and fill in:
#   AWS_ACCESS_KEY_ID=...
#   AWS_SECRET_ACCESS_KEY=...
#   AWS_SESSION_TOKEN=...    (required for temporary credentials)
#   AWS_REGION=eu-central-1
```

---

## Setup — React Native App

```bash
cd BundesligaWrapped
npm install
```

---

## Running the Full Pipeline

### Step 1 — Build the season summary for a club

Run this once per club. It reads DFL XML feeds from S3, aggregates player and team stats, and writes a local `<club>_season_summary.json` file.

```bash
# By club name (auto-detects top club if omitted)
uv run python build_season_summary.py --club "FC Bayern München"
uv run python build_season_summary.py --club "Borussia Dortmund"

# By DFL club ID
uv run python build_season_summary.py --club-id DFL-CLU-000007

# Auto-detect top club from user behaviour data
uv run python build_season_summary.py
```

Or run the full pipeline in one command:

```bash
# Full pipeline: resolve club → build summary → verify assets → AI persona
uv run python main.py --club "FC Bayern München"
uv run python main.py --club "Borussia Dortmund" --timeline mid-season
uv run python main.py --club-id DFL-CLU-000007 --patch-proxy
uv run python main.py --help
```

### Step 2 — Start the video proxy

Keep this running in a terminal while the app is open.

```bash
uv run python video_proxy.py
```

The proxy prints its local IP on startup:

```
Server running on http://0.0.0.0:8765
  Users    : http://192.168.x.x:8765/users?club=FC+Bayern+M%C3%BCnchen&limit=20
  Clips    : http://192.168.x.x:8765/clips
  Caption  : POST http://192.168.x.x:8765/caption
  Persona  : POST http://192.168.x.x:8765/persona
  Video    : http://192.168.x.x:8765/play/2425_MDC_MD19_KaneGoalSMMF_916_ENG_01.mp4
```

### Step 3 — Configure the proxy IP in the app

Update `PROXY_BASE` in both files to match the IP printed above:

```ts
// BundesligaWrapped/FootballPitch.tsx  and  BundesligaWrapped/FanIdentity.tsx
const PROXY_BASE = "http://192.168.x.x:8765";  // ← your laptop's IP
```

Or run `patch_proxy_urls.py` to update `FootballPitch.tsx` automatically:

```bash
uv run python patch_proxy_urls.py
```

### Step 4 — Start the Expo app

```bash
cd BundesligaWrapped
npx expo start
```

Scan the QR code with **Expo Go** on your phone.

---

## Key Files

| File | Purpose |
|---|---|
| `main.py` | Unified pipeline entry point — runs all 5 steps in sequence |
| `build_season_summary.py` | Club-agnostic pipeline — parses DFL XML feeds, writes `<club>_season_summary.json` |
| `video_proxy.py` | Local HTTP server — streams S3 video, serves user data, calls Amazon Bedrock |
| `gen_presigned.py` | Alternative to proxy — generates 12-hour pre-signed S3 URLs, patches `FootballPitch.tsx` |
| `patch_proxy_urls.py` | Rewrites clip URL map in `FootballPitch.tsx` to point at the local proxy |
| `BundesligaWrapped/FootballPitch.tsx` | Interactive tactical pitch — tap zones for stats or goal clip videos |
| `BundesligaWrapped/FanIdentity.tsx` | Shareable fan identity card with AI-generated persona bio |
| `BundesligaWrapped/UserPicker.tsx` | Paginated fan browser — filter by club, search, infinite scroll |

---

## Configuration Reference

### Proxy IP address

`PROXY_BASE` must match your laptop's local IP in two files:

```
BundesligaWrapped/FootballPitch.tsx   →  const PROXY_BASE = "http://<YOUR_IP>:8765"
BundesligaWrapped/FanIdentity.tsx     →  const PROXY_BASE = "http://<YOUR_IP>:8765"
```

### AWS credentials (`.env`)

```
AWS_ACCESS_KEY_ID=...
AWS_SECRET_ACCESS_KEY=...
AWS_SESSION_TOKEN=...        # required for temporary credentials
AWS_REGION=eu-central-1
```

### Season summary JSON

`video_proxy.py` auto-selects the most recently modified `*_season_summary.json` in the project root. To switch clubs, run `build_season_summary.py` for the new club and restart the proxy.

---

## Features

- **Multi-club support** — any Bundesliga club targeted by name or DFL club ID; colour, code, and roster resolved at runtime from DFL feeds
- **AI persona generation** — Amazon Bedrock (Claude Haiku) generates a personalised fan identity title and bio from each user's match-center behaviour; persona tags (Tactical Mastermind, Superfan, Stats Analyst, Formation Fanatic) are baked into the output JSON
- **AI goal captions** — Bedrock generates a punchy one-line caption per player incorporating goals, xG, and xG efficiency
- **Video streaming with Range support** — goal clips streamed from S3 in 512 KB chunks with HTTP 206 partial content, enabling seeking in `expo-av`
- **Dynamic user picker** — browses all 26,242 user records via paginated API with club filter chips and client-side search; falls back to demo users when the proxy is offline
- **Offline fallback mode** — both `UserPicker` and `FanIdentity` degrade gracefully when the proxy is unreachable, using locally computed personas and demo data
- **Interactive tactical pitch** — tapping the Attack zone opens a full-screen video modal; other zones show a stats bottom-sheet with per-line aggregates

---

## Hackathon Notes

- **Level**: 200
- **Challenge**: Challenge 1 — Build Bundesliga Wrapped
- **Data sources**:
  - DFL feeds (Clubs XML, Players XML, SeasonStatistic XML) from `feeds-exports-24-25/`
  - User behaviour dataset: 26,242 records across 39 clubs
  - Goal clip media: MP4 files from `260210 Hackathon 2026 Recherche/Goal Clips/`
- **AWS services**: Amazon S3, Amazon Bedrock (`eu.anthropic.claude-3-haiku-20240307-v1:0`, `eu-central-1`)
