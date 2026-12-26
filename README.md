# RunOdoo — Self-Hosted PaaS Control Panel for Odoo

![Odoo 17-20](https://img.shields.io/badge/Odoo-17%20|%2018%20|%2019%20|%2020-714B67?style=flat-square)
![Backend Go](https://img.shields.io/badge/Backend-Go-00ADD8?style=flat-square&logo=go&logoColor=white)
![Frontend React](https://img.shields.io/badge/Frontend-React%20%2B%20Vite-61DAFB?style=flat-square&logo=react&logoColor=black)
![Nginx 1.30](https://img.shields.io/badge/Nginx-1.30%20Stable-009639?style=flat-square&logo=nginx&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Ready-2496ED?style=flat-square&logo=docker&logoColor=white)

> **Deploy and manage Odoo 17–20 on any VPS in minutes — without wrestling with Docker Compose, Nginx configs, or fragile backups.**

**RunOdoo Community** is a lightweight, self-hosted PaaS control panel built for developers, homelabbers, and Odoo implementors. Powered by a single **Go** static binary (tiny RAM footprint — runs comfortably even on `e2-micro` VPS instances and **Google Cloud Container-Optimized OS**) and a modern **React + Tailwind CSS** dashboard.

---

## Why RunOdoo?

| Task | Manual Docker Compose | RunOdoo |
| :--- | :--- | :--- |
| Multi-version Odoo (17–20) | Hand-edit YAML, ports, and `odoo.conf` | One-click deploy with auto resource tuning |
| Domains, WebSockets & SSL | Manual Nginx + Certbot renewals | Built-in **Nginx 1.30** proxy & 1-click Let's Encrypt |
| Custom Addons & Modules | SSH, `git pull`, restart, manual `-u` | Git/ZIP manager, Python libs & live streaming `odoo -u` |
| Backups & Restore | `pg_dump` + `tar` scripts + manual restore | **Full Backup** (DB + Filestore + Addons incl. `.git`) & **Analyze-before-Restore** |
| Observability | Wire Prometheus/Loki/Grafana yourself | 1-click per-instance monitoring stack & live Web Terminal |

---

## Quick Start

### 1. One-Line Automated Install (Recommended)

Automatically detects your OS (Ubuntu, Debian, RHEL/Rocky/Alma/Fedora, Alpine, Arch, openSUSE, or Google COS), installs `git` (or falls back to tarball on Google COS), clones into `$HOME/runodoo`, installs Docker if missing, builds the image, and starts RunOdoo on port `3000`:

```bash
curl -fsSL https://raw.githubusercontent.com/Kyrozyn/runodoo/main/quick-install.sh | bash
```

*(Direct script link: [`quick-install.sh`](https://raw.githubusercontent.com/Kyrozyn/runodoo/main/quick-install.sh))*

### 2. Manual Clone & Install

```bash
git clone https://github.com/Kyrozyn/runodoo.git
cd runodoo
chmod +x install-runodoo.sh
./install-runodoo.sh
```

The script automatically detects **Google COS** or **standard Linux**, installs Docker if missing (non-COS), configures Docker DNS, prepares `/var/runodoo`, builds the `runodoo:latest` Docker image, and starts the container on port `3000`.

### Alternative: Docker Compose

```bash
docker compose up -d --build
```

---

## Screenshots

### Dashboard
![RunOdoo Dashboard](images/ss1.png)

### Odoo Instance Deployment & Overview
![RunOdoo Instance Deployment & Overview](images/ss2.png)

---

## Key Features

- **State Recovery & Scan/Import**: panel state is written with `fsync` and a `state.json.bak` backup. If the state is missing or corrupt, instances, shared PostgreSQL, addon repos and domains are rebuilt automatically from the existing Docker containers. A manual *Settings → Recovery → Scan & Import* button is also available (already-registered instances are never modified).
- **Multi-Version Odoo Community (17, 18, 19, 20)**
  - Deploy multiple isolated Odoo instances side-by-side (`odoo:17.0`, `odoo:18.0`, `odoo:19.0`, `odoo:20.0`, or any custom Docker image).
  - Automatic resource tuning (`workers`, `limit_memory_soft`, `limit_memory_hard`, `limit_time_cpu/real`) based on host CPU & RAM.
  - Real-time deployment progress tracking with live container & image pull logs, plus 1-click **Redeploy** if a deployment fails.
  - Interactive `odoo.conf` editor supporting both key-value rows and Bulk Edit mode with live configuration preview.
  - Mobile-responsive sidebar drawer and dashboard displaying Docker host OS & system metrics.

- **Interactive Container Terminal, Live Logs & Auto-Refresh Metrics**
  - Built-in **Web Terminal** (`xterm.js` over WebSocket PTY) inside each Odoo instance's detail view — interact directly with `bash`/`sh`, `odoo shell`, `python3`, `top`, `nano`/`vi`, and `Tab` autocomplete.
  - Live container log viewer (`Logs` tab) and 5-second visibility-aware auto-refreshing CPU/RAM container stats.
  - Confirmation warning modals before stopping or restarting containers on the **Containers** page.

- **Per-Instance Resource Limits & Host Disk Benchmark (`Resource Limits` tab)**
  - Limit **CPU cores**, **RAM (MB)**, and **Disk Read/Write IOPS & MB/s** independently for each Odoo container and Dedicated PostgreSQL container.
  - Built-in **Host Disk Benchmark** (Sequential Read/Write MB/s & Random 4K Read/Write IOPS) with per-metric percentage presets (`Unlimited`, `10%`, `25%`, `50%`, `75%`, `100%`) so you can mix limits per resource type.
  - Live CPU/RAM updates via Docker API, host cgroup (`cpu`, `memory`, `io`/`blkio`) & block-device auto-detection, and automatic rollback if a limit cannot be applied.

- **Per-Instance Advanced Monitoring (Prometheus, Loki & Grafana)**
  - 1-click per-instance monitoring stack (`runodoo-prom-<name>`, `runodoo-loki-<name>`, `runodoo-grafana-<name>`, `runodoo-pgexp-<name>`) with live streaming installation logs and full uninstall (`Remove Stack`).
  - Auto-provisioned **Odoo Apps Monitoring**, **PostgreSQL Database Monitoring**, and **Odoo & PostgreSQL Logs (Loki)** Grafana dashboards (`<instance>-RunOdoo`): CPU, RAM, Disk Read/Write MB/s & IOPS (`pg_stat_io` & cgroup `io.stat`), buffer hit vs. disk read, dead tuples / vacuum indicators, locks, temp disk spill, HTTP latency, active users, cron jobs, mail queue, and searchable log retention (15 days) automatically shipped from Odoo & PostgreSQL containers.
  - Per-instance Grafana subdomain (`grafana.<instance>.<rootDomain>`), custom domains, Let's Encrypt SSL, port exposure, and Grafana admin account management.

- **Domain Routing, Nginx Reverse Proxy & HTTPS Hardening**
  - Ready immediately on `http://<SERVER-IP>:3000` without requiring a domain upfront.
  - **Root Domain** wildcard routing (`*.yourdomain.com` → control panel at `panel.yourdomain.com`, Odoo apps at `<app>.yourdomain.com`) plus **Custom Domains** per instance.
  - Automated **Nginx** reverse proxy pre-configured for Odoo (`/websocket`, `/longpolling`, `client_max_body_size 512m`) and panel WebSocket terminal connections, with **1-click Let's Encrypt SSL (Certbot)**.
  - **Force HTTPS Redirect** on the panel domain and per-app domains.
  - **Domain-Only Access Hardening**:
    - Option to **disable direct port 3000 access** so the RunOdoo control panel is reachable only through the configured Panel Domain.
    - Per-instance option to **disable Direct HTTP Port** (`0.0.0.0:<port> -> 8069`) so each Odoo app is accessible only through its domain via Nginx.

- **Flexible PostgreSQL Management, pgAdmin 4, Metrics & Tuning**
  - Choose between **Shared PostgreSQL** (RAM-efficient, isolated roles per instance), a **Dedicated PostgreSQL Container** (full container isolation), or **None** (deploy Odoo first and configure Shared/Dedicated PostgreSQL later from the **Databases** tab).
  - Card-grid **Databases** page with 2 tabs (**All Databases** and **By Instance**), plus a per-instance PostgreSQL detail view with 5s auto-refreshing metrics (CPU/RAM, active/idle connections, cache hit ratio, storage), **PostgreSQL Configuration Tuning** (`ALTER SYSTEM SET` + Reload/Restart), and maintenance (**VACUUM ANALYZE**, **Terminate Idle Connections**).
  - Asynchronous background jobs for creating & initializing databases (admin user, language, country, demo data), duplicating (DB + filestore), restoring, and **Neutralize Database** (disables scheduled cron actions, mail servers, and payment providers for dev/staging).
  - Built-in **pgAdmin 4** deployment (`Database Manager` tab) with auto-login (`servers.json` + `pgpass`), shared-DB support, domain/SSL routing, and 1-click resync.

- **Addons, Python Libs & Live CLI Module Upgrade**
  - Clone & pull **Git repositories** (including private repositories with personal access tokens) or upload `.zip` archives.
  - Recursive `__manifest__.py` scanning and automatic `addons_path` generation per instance.
  - **Update Apps List**, **Clean Missing Apps** (checks `addons_path` vs. `ir.module.module` per database and removes stale uninstalled records with a detailed breakdown), **Python Libs** manager (`pip` inside `/var/lib/odoo/.local`), and **CLI Module Upgrade (`odoo -u`)** with **real-time streaming CLI output**.

- **Full Backup, Selective Restore & Cross-Instance Restore (`.zip`)**
  - Choose **Standard Backup** (`dump.sql` + `filestore/` + `manifest.json`, 100% Odoo-compatible) or **Full Backup** (also bundles attached custom addons **including `.git/`**).
  - **Analyze-before-Restore** for both saved archives and uploaded files: inspect archive contents (DB, Filestore, Addon repos, `.git` presence, conflicts) and choose to restore **all 3 components or any subset** — including addons conflict handling (**Overwrite**, **Skip**, or **Copy**) with automatic instance attach.
  - **Scheduled Cron Backups** (15m, 30m, hourly, daily, weekly, monthly, yearly, or custom cron) with retention policies and Standard/Full mode toggle.
  - **Safe Instance Deletion**: separate confirmation checkboxes to delete persistent disk data/filestore and PostgreSQL databases (drops DBs & role on Shared PG, or keeps/removes the Dedicated PG container & `pgdata`).

- **Control Panel Security & 2FA (`Settings → Security & 2FA`)**
  - Mandatory default password change on first login (minimum 10 characters) and JWT session revocation (`TokenVersion` + **Revoke Other Sessions**).
  - Optional **Two-Factor Authentication (2FA / TOTP)** with offline-generated QR code and Base32 setup key.
  - Optional **Login Rate Limiter & IP Lockout** (disabled by default; configurable max attempts & lockout duration).
  - Host CLI admin password reset utility (`./reset-password-runodoo.sh`) in case you are locked out of the control panel.

---

## Supported Platforms (Google COS & Linux)

RunOdoo is tested and ready for both **Google Cloud Container-Optimized OS (COS)** and standard Linux distributions (**Ubuntu, Debian, RHEL**).

### Google Cloud Container-Optimized OS (COS) Notes
Google COS uses a read-only root filesystem and comes with Docker pre-installed (without `apt`, `yum`, or `ufw`). RunOdoo is specifically designed to work cleanly on COS:
- **Zero host package dependencies**: RunOdoo runs as a container talking to `/var/run/docker.sock` and stores all persistent data under `/var/runodoo` (writable on COS).
- **Automatic OS detection**: `install-runodoo.sh` detects `ID=cos` in `/etc/os-release`, skips host Docker installation, configures Docker DNS (`1.1.1.1`, `8.8.8.8`) if needed, prepares `/var/runodoo`, and builds/starts the `runodoo` container.
- **GCP Firewall Rules**: Because COS has no host `ufw`, make sure your **Google Cloud VPC Firewall** allows incoming TCP traffic on:
  - `3000` — Initial RunOdoo Control Panel access *(can be closed once Panel Domain + HTTPS hardening is enabled)*
  - `80` and `443` — HTTP/HTTPS traffic for Nginx reverse proxy & Let's Encrypt Certbot challenges
  - Any direct Odoo HTTP ports (e.g. `8069+`) only if you choose not to route exclusively via Nginx domains.

---

## Initial Setup Checklist (What to Do First)

After the container is running, follow these steps in order:

1. **Open the Control Panel**
   - Visit `http://<SERVER-IP>:3000` in your browser.
   - Sign in using the initial admin password (`runodoo123` by default, or the value you set in `RUNODOO_DEFAULT_PASSWORD`).
2. **Change the Admin Password Immediately**
   - On first login, you will be prompted to replace the default password with a strong password (minimum 10 characters).
   - Optionally enable **2FA (Authenticator App)** and **Login Rate Limiter** under **Settings → Security & 2FA**.
3. **Configure DNS & Enable HTTPS (Recommended)**
   - In your DNS provider, create a wildcard `A` record (`*.yourdomain.com`) and/or `A` record (`panel.yourdomain.com`) pointing to your server's public IP.
   - In **Dashboard** or **Settings**, enter your **Root Domain** (e.g., `yourdomain.com`) and **Let's Encrypt Email**, then click **Enable HTTPS (Certbot)**.
   - Verify you can reach the panel at `https://panel.yourdomain.com`.
4. **Enable Domain-Only Security Hardening (Optional)**
   - In **Settings**, enable **Force HTTPS redirect on Panel Domain** and **Disable direct port 3000 access (Panel Domain only)**.
   - For each Odoo instance (**HTTP & Domains** tab), attach its domain and disable **Direct HTTP Port** so it is only accessible through Nginx over HTTPS.
5. **Deploy Your First Odoo App**
   - Go to **Odoo Apps → Create Instance**, pick your Odoo version (`17`–`20`), PostgreSQL mode (**Shared** or **Dedicated**), and optionally attach any Git/ZIP addons you've added under **Addons**.
   - Once running, open **Databases → Create Database** to initialize your first Odoo database, or use the **Terminal** tab for direct container access.

---

## Updating RunOdoo

To pull the latest changes and rebuild the control panel without losing any data in `/var/runodoo`:

```bash
git pull
./install-runodoo.sh
```

If you changed Nginx configuration templates in an update, open **Settings** in the UI and click **Sync Nginx** so active vhost configs are regenerated and reloaded.

---

## Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `RUNODOO_PORT` | `3000` | Port the control panel listens on |
| `RUNODOO_DATA_DIR` | `/var/runodoo` | Data directory inside the RunOdoo container |
| `RUNODOO_HOST_DATA_DIR` | `/var/runodoo` | Host path mapped to `RUNODOO_DATA_DIR` (used for sibling container bind mounts) |
| `RUNODOO_DEFAULT_PASSWORD` | `runodoo123` | Initial admin password on first boot |
| `RUNODOO_NETWORK` | `runodoo-net` | Docker bridge network shared by RunOdoo, Nginx, Odoo, and PostgreSQL |
| `RUNODOO_NGINX_CONTAINER` | `runodoo-nginx` | Managed Nginx reverse proxy container name |
| `RUNODOO_SHARED_PG_CONTAINER` | `runodoo-postgres-shared` | Shared PostgreSQL container name |
| `DOCKER_SOCKET` | `/var/run/docker.sock` | Path to the Docker Engine Unix socket |

---

## Host Data Directory Layout

RunOdoo stores all persistent state, instance data, and proxy/SSL configs under `RUNODOO_HOST_DATA_DIR` (default `/var/runodoo`):

```text
/var/runodoo/
├── config/state.json       # Control panel settings, instances, addons, and backup metadata
├── instances/<name>/       # Per-instance odoo.conf, filestore data, extra-addons, pgdata, and monitoring/
├── addons/                 # Cloned Git repositories and uploaded addon ZIPs
├── backups/                # Saved .zip backup archives
├── nginx/conf.d/           # Auto-generated Nginx virtual host configs
├── certbot/                # Let's Encrypt webroot challenges and SSL certificates
└── postgres-shared/        # Persistent data directory for the shared PostgreSQL container
```

---

## Project Structure

```text
├── backend/                # Go 1.25 API server + pure-Go Docker Engine Unix-socket client + WebSocket PTY
│   ├── cmd/runodoo/        # Application entrypoint (:3000)
│   └── internal/           # api, auth, addons, backup, config, database, docker, models, monitoring, odoo, pgadmin, proxy, store, system
├── frontend/               # React 19 + TypeScript + Vite + Tailwind CSS v4 + xterm.js
├── Dockerfile              # Multi-stage build (Node -> Go -> Alpine runtime)
├── docker-compose.yml      # Docker Compose stack for RunOdoo
├── install-runodoo.sh      # Automated installer for Google COS & standard Linux
└── reset-password-runodoo.sh # Admin password reset CLI utility
```

---

## RunOdoo Editions

Looking for remote databases or multi-node orchestration? RunOdoo comes in three editions built on the same lightweight core:

| Edition | Architecture | Key Additions |
| :--- | :--- | :--- |
| **Community** *(this repo)* | Single server (local Odoo + local PostgreSQL) | Multi-version Odoo (17–20), Nginx 1.30 + SSL, Addons, Full Backup & Analyze-before-Restore, Monitoring, 2FA |
| **Pro** | Local Odoo + **Remote PostgreSQL via SSH** | Direct TLS & Encrypted SSH Tunnel, Deploy Without DB & Live Switch/Migrate DB, Grafana Disk Delta, Monitoring Config Editor (`grafana.db`), White-Label Branding |
| **SaaS** | **Remote Odoo App Nodes + Remote PostgreSQL** | Multi-node server roles (`App`, `DB`, `App + DB`), hardware specs probing, centralized Nginx proxy & tunnel ports, remote addons sync, remote Web Terminal & filestore streaming |

> Interested in **RunOdoo Pro** or **RunOdoo SaaS**? Reach out via GitHub (`@Kyrozyn`).
