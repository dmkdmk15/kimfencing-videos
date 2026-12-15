# Kim Fencing Video Analyzer

Mobile-first, "set-and-forget" full-stack web application for youth Women's Foil bout video analysis, recurring habit tracking, and living opponent scouting dossiers for **Rylie Kim** and **Natalie Kim**.

## Architecture

- **Backend (`backend/`)**: Python 3.12 + FastAPI + SQLite (WAL mode) cleanly abstracted behind `FencingRepositoryProtocol` (`backend/db/repository.py`) for straightforward migration to PostgreSQL or Firestore.
- **Frontend (`frontend/`)**: React + TypeScript + Tailwind CSS mobile-first UI (with zero-CDN offline static fallback in `backend/static/` when `frontend/dist` is absent).
- **AI Engine (`backend/services/gemini_service.py`)**: Official `google-genai` Python SDK (`>= 3.8.0`) using the Interactions API (`gemini-4-hydrogen`), Gemini Files API, and Structured Outputs (`response_format` JSON Schema).
- **Two-Stage Ingestion (`backend/services/pipeline.py`)**:
  - **Stage 1 (Immediate Download)**: Server-to-server concurrent downloads (`baseUrl=dv` with OAuth Bearer token, max 3 concurrent) immediately followed by `DELETE /v1/sessions/{sessionId}`.
  - **Stage 2 (Sequential Processing)**: Processes 1 bout at a time (`ffmpeg` 720p/24fps H.264/AAC compression -> Gemini video analysis -> SQLite persistence & remote file cleanup -> Living Opponent Dossier update -> temp directory cleanup).

## 1. Google Cloud & OAuth Setup

1. In Google Cloud Console, enable:
   - **Google Photos Picker API** (`photospicker.googleapis.com`)
   - **Generative Language API** (or create a Gemini API key in Google AI Studio)
2. Configure OAuth consent screen and create an **OAuth 2.0 Client ID (Web application)**:
   - Authorized scopes: `openid`, `email`, `profile`, `https://www.googleapis.com/auth/photospicker.mediaitems.readonly`
   - Authorized redirect URIs:
     - Local: `http://localhost:8080/api/auth/callback`
     - Cloud Run: `https://<your-service-url>/api/auth/callback`

## 2. Local Testing with Docker Compose

```bash
cp .env.example .env
# Fill in GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, ALLOWED_EMAILS, and GEMINI_API_KEY
docker compose up --build
```

Open `http://localhost:8080`.

## 3. Single-Command Deployment to Google Cloud Run

```bash
gcloud run deploy kimfencing-videos \
  --source . \
  --region us-central1 \
  --allow-unauthenticated \
  --memory 2Gi \
  --cpu 2 \
  --timeout 3600 \
  --min-instances 0 \
  --max-instances 1 \
  --set-env-vars "ALLOWED_EMAILS=parent1@example.com,parent2@example.com,GEMINI_MODEL=gemini-4-hydrogen" \
  --set-secrets "GOOGLE_CLIENT_ID=GOOGLE_CLIENT_ID:latest,GOOGLE_CLIENT_SECRET=GOOGLE_CLIENT_SECRET:latest,GEMINI_API_KEY=GEMINI_API_KEY:latest"
```

> **Note:** Setting `--max-instances 1` (or backing the repository with Cloud SQL / Firestore + GCS for multi-instance deployments) keeps the SQLite WAL database and sequential Stage 2 processing queue single-writer safe. After the first deploy, add `https://<cloud-run-url>/api/auth/callback` to your OAuth Client's authorized redirect URIs.
