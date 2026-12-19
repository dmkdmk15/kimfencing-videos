# AGENTS.md — Fencing Video Analyzer

## 1. Project Overview
A mobile-first, "set-and-forget" full-stack web app for analyzing youth Women's Foil fencing bouts via the Google Photos Picker API and Gemini API. The system serves two core goals:
1. **Habit & Trend Tracking:** Quantify recurring technical/tactical errors and strip-zone performance over time.
2. **Living Opponent Dossiers:** Automatically synthesize and update concise, phone-readable 1-page scouting cards as new bouts against the same opponent are logged.

## 2. Domain & Fencer Context
- **Weapon:** Women's Foil (USA Fencing right-of-way rules).
- **Primary Fencers:**
  - **Rylie Kim** (Right-handed; Y12 / Y14 Women's Foil, Maximum Fencing Club)
    - *Current Focus Areas:* Maintaining compact chest-height parry-ripostes on defense (avoiding high panic parries), disrupting withdrawn-arm marches in the middle third (false counterattacks / Attack-in-Preparation), breaking predictable single-tempo off-the-line rushes, and accelerating finishes from full lunge distance rather than collapsing into infighting at the opponent's back line.
  - **Natalie Kim** (Right-handed; Y14 / Cadet / Junior / Div I-A Women's Foil, Maximum Fencing Club)
    - *Current Focus Areas:* Tactical adaptability across age categories, strip-zone efficiency, and opponent-specific DE preparation.
- **Tactical Analytical Standard:** Always separate **tactical mistakes** (wrong game plan, strip zone, or tempo) from **execution errors** (correct tactical read, missed finish/distance/parry). Flag obscured scoring lights or ultra-fast blade actions with `needs_verification: true` rather than guessing.

## 3. Architecture & Tech Stack
- **Workflow:** Developed in Antigravity Web App, persisted in GitHub, deployed to **Google Cloud Run** via continuous deployment from the repo's `Dockerfile`.
- **Backend:** Python (FastAPI) + SQLite for V1 (keep database access cleanly abstracted so it can migrate to PostgreSQL or Firestore later).
- **Frontend:** React + Tailwind CSS, mobile-first layout optimized for quick viewing on phones at tournaments.
- **AI Engine:** Official `google-genai` Python SDK using Structured Outputs (`response_schema`).
- **Media Processing:** `ffmpeg` installed in the container.

## 4. Non-Negotiable Pipeline & Reliability Rules
1. **Decoupled Two-Stage Ingestion (CRITICAL):**
   - **Stage 1 (Immediate Download):** Google Photos Picker `baseUrl` links expire after ~60 minutes and require the user's OAuth token. Always download selected videos server-to-server (`baseUrl + "=dv"`) *immediately* upon submission (up to 3 concurrent downloads) to temporary storage, then immediately call `DELETE /v1/sessions/{sessionId}`.
   - **Stage 2 (Sequential Processing):** Run `ffmpeg` compression and Gemini analysis **one bout at a time** in a background queue to avoid CPU/RAM spikes on Cloud Run.
2. **Standard Compression Profile:**
   ```bash
   ffmpeg -i input.mp4 -vf "scale=-2:720" -r 24 -c:v libx264 -preset veryfast -crf 26 -c:a aac -b:a 64k -movflags +faststart output.mp4
