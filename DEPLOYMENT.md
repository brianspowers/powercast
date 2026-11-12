# Powercast Deployment & VPS Guide

This guide walks you through publishing Powercast to GitHub, using **GitHub Container Registry (GHCR)** for free automated Docker image hosting, and running it on your VPS with a dual-subdomain architecture.

---

## Architecture Overview

```
 [ Local Dev Machine ]
         │ (git push origin main)
         ▼
  [ GitHub Repo ] ──► [ GitHub Actions ] ──► [ GitHub Container Registry (GHCR) ]
                                                            │
                                                            │ (docker compose pull)
                                                            ▼
                                                    [ Your VPS ]
                                            ┌─────────────────────────┐
                                            │     docker-compose      │
                                            │  ├─ powercast-api:3000  │
                                            │  └─ powercast-admin:3001│
                                            └─────────────────────────┘
                                                        │
                      ┌─────────────────────────────────┴─────────────────────────────────┐
                      ▼                                                                   ▼
       [ alexa.yourdomain.com ]                                            [ manage.yourdomain.com ]
  Port 443 -> Port 3000 (Caddy/Nginx)                                 Port 3001 (Cloudflare Tunnel)
       Amazon Signature Verified                                           Cloudflare Access Zero Trust
```

---

## Step 1: Push to GitHub

The repository is pre-configured with a `.gitignore` that safely excludes all `.env` files, databases, build files, and node modules.

From your local project folder:

```bash
git add .
git commit -m "Initial Powercast setup"
git branch -M main
git remote add origin https://github.com/<YOUR_GITHUB_USERNAME>/powercast.git
git push -u origin main
```

When you push, the GitHub Actions workflow (`.github/workflows/docker.yml`) will automatically build the Docker image and publish it to:
`ghcr.io/<YOUR_GITHUB_USERNAME>/powercast:latest`

---

## Step 2: Make the GHCR Container Image Public

By default, GitHub may set newly created container packages to private. Making it public allows your VPS to pull images without needing a GitHub Personal Access Token (PAT):

1. Go to your GitHub profile or repository page.
2. Click **Packages** (on the right sidebar or under your profile).
3. Click **powercast**.
4. Go to **Package settings** (bottom of the right sidebar).
5. Scroll down to **Danger Zone** $\rightarrow$ **Change package visibility** $\rightarrow$ Select **Public**.

---

## Step 3: VPS Setup

Because your image is built by GitHub Actions, **you do not need Node.js or build tools on your VPS**. You only need Docker.

### 1. Install Docker & Docker Compose (if not already installed)
```bash
curl -fsSL https://get.docker.com -o get-docker.sh
sudo sh get-docker.sh
sudo usermod -aG docker $USER
```
*(Log out and log back in for group changes to take effect).*

### 2. Create the Project Directory
```bash
mkdir -p ~/powercast && cd ~/powercast
```

### 3. Download `docker-compose.yml`
```bash
curl -O https://raw.githubusercontent.com/<YOUR_GITHUB_USERNAME>/powercast/main/docker-compose.yml
```

### 4. Create Your Production `.env`
Create `.env` in `~/powercast`:

```bash
nano .env
```

Paste and customize the following settings:

```env
# Point to your pre-built image on GitHub Container Registry
IMAGE_NAME=ghcr.io/<YOUR_GITHUB_USERNAME>/powercast

# Ports
PORT=3000
ADMIN_PORT=3001

# Strong random secret for your companion/management API
# Generate via: openssl rand -hex 32
ADMIN_API_KEY=replace-with-a-secure-random-secret

# Alexa Skill Verification (MUST be true in production)
ALEXA_VERIFY_SIGNATURE=true

# Optional: Restrict to your Amazon Skill ID (found in Developer Console)
ALEXA_SKILL_ID=amzn1.ask.skill.xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx

# Comma-separated profile names
PROFILE_NAMES=Nora,Ruby

# Automatic feed sync interval in hours
FEED_SYNC_INTERVAL_HOURS=6
```

Save and exit (`Ctrl + O`, `Enter`, then `Ctrl + X`).

---

## Step 4: Start the Services

From `~/powercast` on your VPS:

```bash
# Pull the pre-built image from GHCR
docker compose pull

# Start both services in detached mode
docker compose up -d
```

Verify that both containers are running and healthy:
```bash
docker compose ps
```

To view live application logs:
```bash
docker compose logs -f
```

---

## Step 5: Subdomain Routing & Reverse Proxy Setup

### Domain 1: Alexa Webhook (`alexa.yourdomain.com`)
This endpoint routes to **Port 3000**. It must be publicly accessible over standard HTTPS (Port 443) with a valid SSL certificate so Amazon Alexa servers can reach it.

#### Option A: Using Caddy (Recommended)
Add this block to your `/etc/caddy/Caddyfile`:

```caddy
alexa.yourdomain.com {
    reverse_proxy localhost:3000
}
```
Reload Caddy:
```bash
sudo systemctl reload caddy
```

#### Option B: Using Nginx
Create `/etc/nginx/sites-available/powercast`:

```nginx
server {
    server_name alexa.yourdomain.com;

    location / {
        proxy_pass http://localhost:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
    }

    listen 443 ssl;
    ssl_certificate /etc/letsencrypt/live/alexa.yourdomain.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/alexa.yourdomain.com/privkey.pem;
}
```
Enable and reload Nginx:
```bash
sudo ln -s /etc/nginx/sites-available/powercast /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```

---

### Domain 2: Management Web App (`manage.yourdomain.com`)
This UI routes to **Port 3001** and is secured behind your **Cloudflare Tunnel** and **Cloudflare Access (Zero Trust)**.

1. **In the Cloudflare Zero Trust Dashboard:**
   * Go to **Networks** $\rightarrow$ **Tunnels** $\rightarrow$ Select your tunnel.
   * Click **Configure** $\rightarrow$ **Public Hostnames** tab.
   * Click **Add a public hostname**:
     * **Subdomain:** `manage`
     * **Domain:** `yourdomain.com`
     * **Service Type:** `HTTP`
     * **URL:** `localhost:3001`
   * Click **Save hostname**.

2. **Add Cloudflare Access Policy:**
   * Go to **Access** $\rightarrow$ **Applications** $\rightarrow$ **Add an application** $\rightarrow$ **Self-hosted**.
   * **Application name:** `Powercast Management`
   * **Application domain:** `manage.yourdomain.com`
   * Under **Policies**, add a rule allowing your email address (via One-Time PIN) or GitHub/Google SSO.
   * Click **Save**.

Now you can visit `https://manage.yourdomain.com` from your phone or laptop. You'll pass Cloudflare's login screen, and immediately have access to Nora & Ruby's podcast controls without exposing any API keys to the browser.

---

## Step 6: Configure Alexa Developer Console

1. Open [developer.amazon.com/alexa/console/ask](https://developer.amazon.com/alexa/console/ask).
2. Select your **Powercast** skill.
3. Click the **Endpoint** tab:
   * Select **HTTPS**.
   * Under **Default Region**, enter:
     ```text
     https://alexa.yourdomain.com/api/alexa
     ```
   * Under **Select SSL certificate type**, choose:
     ```text
     My development endpoint is a sub-domain of a domain that has a wildcard certificate from a certificate authority
     ```
     *(Or select the second option if using a direct Let's Encrypt certificate for that specific domain).*
4. Click **Save Endpoints**.
5. Go to **Interaction Model** $\rightarrow$ click **Build Model**.

You can now walk up to any Echo device in your house and say:
> *"Alexa, open Powercast."*

---

## Updating Powercast in the Future

Whenever you make improvements or push code changes to GitHub:

1. Push to your `main` branch locally:
   ```bash
   git push origin main
   ```
2. GitHub Actions will rebuild and update the container image automatically.
3. SSH into your VPS and pull the updated image:
   ```bash
   cd ~/powercast
   docker compose pull
   docker compose up -d
   ```

Your SQLite database (`~/powercast/data/powercast.db`) is stored in a persistent volume on your host and is never overwritten during container updates.
