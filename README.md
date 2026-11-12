# Powercast

A custom backend for Amazon Alexa podcast streaming with fine-grained episode control, multi-child profiles, and a mobile-friendly web management app.

Built with **Node.js**, **TypeScript**, **SQLite** (`better-sqlite3`), and **Docker Compose**.

---

## Architecture: Dual-Port Security Model

```
                    Internet
                       │
       ┌───────────────┴───────────────┐
       │                               │
       ▼                               ▼
[ alexa.yourdomain.com ]    [ manage.yourdomain.com ]
  (Direct VPS / Nginx/Caddy)  (Cloudflare Tunnel + Zero Trust)
       │                               │
       │ (Port 443 -> 3000)            │ (Tunnel -> Port 3001)
       ▼                               ▼
┌──────────────────────────┐  ┌──────────────────────────┐
│   powercast-api:3000     │  │   powercast-admin:3001   │
│  - /api/alexa            │  │  - Mobile Web Dashboard  │
│    (Amazon Sig Verified) │  │  - BFF Proxy: injects    │
│  - /api/manage/*         │  │    ADMIN_API_KEY into    │
│    (Requires API Key)    │  │    internal backend calls│
└────────────┬─────────────┘  └────────────┬─────────────┘
             │                             │
             │     Internal Docker Bridge  │
             └──────────────┬──────────────┘
                            ▼
              ┌──────────────────────────┐
              │  SQLite (./data/*.db)    │
              │  - Profiles (Nora, Ruby) │
              │  - Podcasts & Episodes   │
              │  - Playback State        │
              └──────────────────────────┘
```

### Why This Design Works Perfectly with Cloudflare

1. **Alexa Skill Backend (`powercast-api` on Port 3000):**
   * Accessible by Amazon Voice Service via your VPS's direct reverse proxy (Nginx or Caddy) with a valid SSL certificate.
   * Amazon webhooks cannot solve interactive Cloudflare Access login screens, so this endpoint uses Amazon's native cryptographic certificate verification.
2. **Companion Web App (`powercast-admin` on Port 3001):**
   * Point your **Cloudflare Tunnel** (`cloudflared`) to `http://localhost:3001`.
   * Lock it down with **Cloudflare Access (Zero Trust)** (e.g. email one-time PIN or SSO).
   * Acts as a Backend-For-Frontend (BFF): the web browser **never** sees or stores your `ADMIN_API_KEY`. The admin server injects the key over the private internal network.

---

## Features

* **Multi-Child Profiles**:
  * Default profiles for **Nora** and **Ruby**.
  * Each child has independent playback offsets, listen history, and queues.
  * Simultaneous playback support (they can listen to different episodes in different rooms at the exact same time).
* **Smart Device Resolution**:
  * Primary device binding: Nora's bedroom Echo automatically defaults to Nora.
  * Shared/roaming devices: Stating *"I am Nora"* locks that shared device to Nora for the session.
* **Random Play Engine (No Repeats)**:
  * Plays random unplayed episodes for that child and podcast.
  * When all episodes have been heard, it automatically resets the cycle.
* **Curated Podcast RSS Ingestion**:
  * Automatic feed parsing with `fast-xml-parser`.
  * Title fuzzy/substring matching for voice commands.
* **Responsive Mobile Dashboard**:
  * Switch between Nora and Ruby tabs.
  * See live playing/paused status and progress bar.
  * One-click "Start Random Play" for any podcast.
  * Reset playback progress to `0:00`.
  * Map primary Echo device IDs.
  * Add podcasts and trigger instant RSS feed syncs.

---

## Spoken Voice Commands

| Action | Example Alexa Voice Command |
| :--- | :--- |
| **Launch Powercast** | *"Alexa, open Powercast"* |
| **Pair Room Echo** | *"Alexa, tell Powercast this echo is for Nora"* |
| **List Shows** | *"Alexa, ask Powercast what podcasts do you have?"* |
| **Select Podcast** | *"Alexa, tell Powercast to switch to Greeking Out"* |
| **Play Random Episode** | *"Alexa, ask Powercast to play a random episode"* |
| **Play Latest Episode** | *"Alexa, ask Powercast to play the latest episode"* |
| **Play Specific Episode** | *"Alexa, ask Powercast to play episode 12"* |
| **Search by Topic** | *"Alexa, ask Powercast to play the episode about Hercules"* |
| **Track & Time Remaining** | *"Alexa, ask Powercast what is playing?"* |
| **Standard Media Controls**| *"Alexa, pause"*, *"Alexa, resume"*, *"Alexa, next"*, *"Alexa, start over"* |

---

## Quick Start (Docker Compose)

### 1. Configure Environment

Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

Set a strong `ADMIN_API_KEY`:

```env
PORT=3000
ADMIN_PORT=3001
ADMIN_API_KEY=your-secure-random-secret
ALEXA_VERIFY_SIGNATURE=true
```

### 2. Launch Services

```bash
docker compose up -d --build
```

This starts:
* `powercast-api` on `http://localhost:3000`
* `powercast-admin` on `http://localhost:3001`

---

## Cloudflare Tunnel Configuration (for Management UI)

In your Cloudflare Zero Trust Dashboard:
1. Create a Tunnel pointing to:
   * **Subdomain:** `manage.yourdomain.com`
   * **Service:** `HTTP` -> `localhost:3001`
2. Add an **Access Application** policy for `manage.yourdomain.com` with your allowed emails or GitHub login.
3. Access `https://manage.yourdomain.com` from your phone or browser to manage Nora & Ruby's listening sessions!

---

## Interaction Model Configuration

The skill's interaction model is pre-configured in [`models/en-US.json`](./models/en-US.json) with dynamic entity support for shows, profiles, and media transport controls.

To load the model into your Alexa skill:
1. In the [Alexa Developer Console](https://developer.amazon.com/alexa/console/ask), select your skill.
2. Under **Interaction Model** in the left sidebar, click **JSON Editor**.
3. Paste the contents of [`models/en-US.json`](./models/en-US.json) into the editor.
4. Click **Save Model**, then **Build Model**.

---

## Local Development (Without Docker)

Run the backend and admin web app concurrently:

```bash
# Terminal 1: Backend API (Port 3000)
npm run dev:api

# Terminal 2: Admin Web App (Port 3001)
npm run dev:admin
```

Open `http://localhost:3001` in your browser.

---

## Testing

For full testing instructions (including using the **Alexa Developer Console Web Simulator** with live browser audio streaming and testing on your **physical Echo devices**), see the **[Testing Guide (TESTING.md)](./TESTING.md)**.

---

## Production Deployment & VPS Setup

For step-by-step instructions on:
* Publishing to GitHub and using **GitHub Container Registry (GHCR)** for free automated Docker image builds
* Running with Docker Compose on your VPS
* Setting up `alexa.yourdomain.com` (reverse proxy) and `manage.yourdomain.com` (Cloudflare Tunnel + Zero Trust)

See the **[VPS Deployment Guide (DEPLOYMENT.md)](./DEPLOYMENT.md)**.
