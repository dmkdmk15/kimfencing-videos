# Self-Hosting Setup Guide (Foil Video Analyzer)

This guide walks through deploying your own private instance of the Foil Video Analyzer on **Google Cloud Run** using your own Google Cloud billing account, Google Photos account, and Gemini API key.

Each family runs an isolated copy:
- Your videos, bout reports, and scouting cards stay strictly in your own Google Cloud Storage bucket.
- You pay only for your own usage (typically ~$0.18 per Pool bout and ~$0.35–$0.50 per DE bout on `gemini-4-hydrogen` at `1.5 fps`, plus pennies for Cloud Run since it scales to zero when idle).
- Supports **Women's Foil** and **Men's Foil** (1, 2, or more fencers per family).

---

## 1. Copy the Repository to Your GitHub Account

1. Fork or duplicate this repository into your own GitHub account (a **private** repo is recommended).
2. You will connect this repo to Google Cloud Run in Step 6 so future updates deploy automatically.

---

## 2. Create a Google Cloud Project & Storage Bucket

1. Go to [Google Cloud Console](https://console.cloud.google.com/) and create a new project (e.g., `smith-fencing-analyzer`).
2. Attach a billing account to the project.
3. Enable these APIs in **APIs & Services → Library**:
   - **Cloud Run Admin API**
   - **Cloud Build API**
   - **Google Photos Picker API** (`photospicker.googleapis.com`)
   - **Gmail API** *(optional — only needed if you want the "Email Report" buttons)*
4. Go to **Cloud Storage → Buckets → Create**:
   - Choose a globally unique name (e.g., `smith-fencing-analyzer-data`).
   - Region: same region you plan to use for Cloud Run (e.g., `us-west1`).
   - Leave access control private (**Enforce public access prevention** checked).

---

## 3. Create a Paid-Tier Gemini API Key

1. Go to [Google AI Studio](https://aistudio.google.com/apikey).
2. Create an API key linked to a **paid** Google Cloud billing project (the free tier does not support the video volume/rate limits needed for bout analysis).
3. Save the key as `GEMINI_API_KEY`.
4. *(Recommended)* Set a monthly budget alert in **Google Cloud Billing → Budgets & alerts** (e.g., \$25/month).

---

## 4. Configure Google OAuth (Sign-In + Google Photos Picker)

1. In Google Cloud Console, go to **APIs & Services → OAuth consent screen**:
   - User Type: **External**.
   - App name: e.g., `Smith Fencing Video Analyzer`.
   - Leave Publishing status in **Testing** mode (no formal Google app verification required).
   - Under **Test users**, add every family member's Gmail address that will sign in (up to 100 test users).
2. Go to **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Application type: **Web application**.
   - Leave **Authorized redirect URIs** blank for now (you will add your Cloud Run URL in Step 6).
   - Copy the **Client ID** (`GOOGLE_CLIENT_ID`) and **Client Secret** (`GOOGLE_CLIENT_SECRET`).

---

## 5. Deploy to Google Cloud Run

1. Go to **Cloud Run → Create Service**.
2. Select **Continuously deploy from a repository (source or function)** and connect your GitHub repo (`main` branch, build type: **Dockerfile**).
3. Configure service settings:
   - **Region:** same region as your GCS bucket (e.g., `us-west1`).
   - **Authentication:** Allow unauthenticated invocations *(the app enforces Google Sign-In + `ALLOWED_EMAILS` internally)*.
   - **Billing:** Instance-based billing.
   - **Scaling:** Min instances = `0`, Max instances = `1` *(important: SQLite + background queue assume a single instance)*.
   - **Container Resources:** `4 vCPU` and `4 GiB` memory *(gives fast `ffmpeg` video compression and still scales to \$0 when idle)*.
   - **Request timeout:** `900` seconds.
4. Under **Variables & Secrets**, add these environment variables:

| Variable | Example Value | Required? | Notes |
| --- | --- | --- | --- |
| `APP_NAME` | `Smith Fencing Video Analyzer` | Optional | Shown on login screen, browser tab, and emailed reports. |
| `DEFAULT_FENCERS` | `Alex Smith` or `Alex Smith,Jordan Smith` | Recommended | Comma-separated initial fencers seeded on first startup. You can also add/edit fencers anytime in **Settings → Fencer Profiles**. |
| `DEFAULT_CLUB` | `Your Fencing Club` | Optional | Default club name for newly seeded/added fencers. |
| `DEFAULT_WEAPON` | `Men's Foil` or `Women's Foil` | Optional | Default Foil discipline for newly seeded fencers (also editable per fencer in **Settings → Fencer Profiles**). |
| `ALLOWED_EMAILS` | `parent@gmail.com,fencer@gmail.com` | **Required** | Comma-separated Gmail addresses allowed to sign in. Must match your OAuth Test Users. |
| `GEMINI_API_KEY` | `AIza...` | **Required** | Paid-tier Gemini API key from AI Studio. |
| `GOOGLE_CLIENT_ID` | `1234...apps.googleusercontent.com` | **Required** | From Step 4. |
| `GOOGLE_CLIENT_SECRET` | `GOCSPX-...` | **Required** | From Step 4. |
| `GCS_BUCKET` | `smith-fencing-analyzer-data` | **Required** | Bucket name from Step 2 (persists SQLite DB across restarts). |
| `GEMINI_MODEL` | `gemini-4-hydrogen` | Optional | Default `gemini-4-hydrogen`. Can be toggled live in **Settings → Analysis Settings**. |
| `GEMINI_VIDEO_MODE` | `static` | Optional | Keep `static` (recommended — `agentic` costs 2–5× more). |
| `GEMINI_VIDEO_FPS` | `1.5` | Optional | Recommended balance of accuracy and cost. Can be toggled live in **Settings → Analysis Settings**. |

5. Ensure the Cloud Run service account has **Storage Object Admin** permission on your `GCS_BUCKET` (in **Cloud Storage → Bucket → Permissions**).
6. Click **Create** and wait ~3–5 minutes for the initial Docker build to deploy.

---

## 6. Finish OAuth Redirect URI

1. Once Cloud Run finishes deploying, copy your service URL (e.g., `https://smith-fencing-analyzer-xxxxx-uw.a.run.app`).
2. Go back to **APIs & Services → Credentials → your OAuth Client ID** and add this **Authorized redirect URI**:
   ```
   https://<your-cloud-run-url>/api/auth/callback
   ```
3. *(Optional)* Add `GOOGLE_REDIRECT_URI=https://<your-cloud-run-url>/api/auth/callback` to your Cloud Run env vars if you use a custom domain.

---

## 7. First Sign-In & Customization

1. Open your Cloud Run URL and sign in with an email listed in `ALLOWED_EMAILS`.
2. Open the **Settings (gear icon)** in the top right:
   - **Fencer Profiles:** Set each fencer's weapon (**Women's Foil** / **Men's Foil**), handedness, age categories, club, and current **Focus Areas** (injected directly into Gemini's bout analysis prompt). You can also click **+ Add Fencer** here anytime.
   - **Analysis Settings:** Live-switch FPS (`1.0` / `1.5` / `2.0`) or AI model without restarting Cloud Run.
   - **Analysis Costs:** Track your real-time Today / This Month / All Time Gemini spend per bout.
