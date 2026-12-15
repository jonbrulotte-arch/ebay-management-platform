# Deploying to 10.0.10.106 (port 8022)

The stack runs with Docker Compose on one server:

| Container  | Purpose                                                               | Exposed                       |
| ---------- | --------------------------------------------------------------------- | ----------------------------- |
| `postgres` | PostgreSQL 16; data in the `ebay-platform_pgdata` volume              | No (internal only)            |
| `migrate`  | Applies database migrations, then exits                               | No                            |
| `web`      | Dashboard, eBay connect/callback, account-deletion endpoint           | **`10.0.10.106:8022`** (HTTP) |
| `worker`   | Nightly Salsify sync, eBay sync and reconciliation (America/New_York) | No                            |

---

## 0. Read first: eBay needs a public HTTPS URL

`10.0.10.106` is a private address, and port 8022 serves plain HTTP. eBay requires two things:

1. **The Marketplace Account Deletion endpoint** (`/api/ebay/account-deletion`) must be reachable
   **from the internet over HTTPS**. eBay calls it directly, and production API keys stay
   disabled until it validates.
2. **The OAuth "auth accepted URL"** (`/api/ebay/callback`) must be **HTTPS**. Your browser follows
   this redirect.

So you need a public HTTPS hostname that forwards to `http://10.0.10.106:8022`. Pick one:

**Option A: Cloudflare Tunnel (recommended if the server has no public ingress).**
You need no firewall changes or open ports, and the TLS certificate is automatic.

1. Add your domain to Cloudflare (free plan is fine). In Zero Trust → Networks → Tunnels, create a
   tunnel and install `cloudflared` on 10.0.10.106 with the command Cloudflare shows.
2. Add a public hostname, e.g. `ebay.yourdomain.com` → service `http://localhost:8022`.
3. Recommended: protect the dashboard with Cloudflare Access (Zero Trust → Access →
   Applications). Create an application for `ebay.yourdomain.com` with an "Allow" policy for
   your email. Then add a second application for path `api/ebay/account-deletion` with a
   **Bypass / Everyone** policy, so eBay can still reach that endpoint.

**Option B: an existing reverse proxy or firewall.**
If your network already publishes services (nginx, Traefik, HAProxy or a firewall NAT with a
certificate), add a site such as `https://ebay.yourdomain.com` that proxies to
`http://10.0.10.106:8022`. Pass the `Host` header through, and allow request bodies of at least 1 MB.

Either way, the result is your **`APP_BASE_URL`**, e.g. `https://ebay.yourdomain.com`.
The app builds both eBay URLs from it, so it must match exactly: scheme, host, no trailing slash.

> Don't expose port 8022 directly to the internet. It is plain HTTP with Basic auth. Restrict it
> to your LAN and the tunnel or proxy (see §6).

---

## 1. Prepare the server (one time)

You need Docker Engine with the Compose plugin, and git. On Ubuntu/Debian:

```bash
curl -fsSL https://get.docker.com | sudo sh
```

```bash
sudo usermod -aG docker $USER && newgrp docker
```

```bash
docker compose version
```

The server needs outbound internet **while building** to reach Docker Hub, the npm registry and
GitHub. At runtime it only needs to reach `api.ebay.com`, `auth.ebay.com`, `apiz.ebay.com` and
`app.salsify.com`.

## 2. Get the code

The app lives alongside your other apps in `/home/jsadmin/jsproducts`. Run these steps as
`jsadmin`. The repository is private, so use a GitHub deploy key or a personal access token
(PAT) with read access to it.

```bash
git clone https://github.com/jonbrulotte-arch/ebay-management-platform.git /home/jsadmin/jsproducts/ebay-platform
```

```bash
cd /home/jsadmin/jsproducts/ebay-platform && git checkout main
```

> Until PR #1 is merged, use `git checkout claude/laughing-ride-vyj7t9`.

## 3. Configure secrets

```bash
cd /home/jsadmin/jsproducts/ebay-platform && cp deploy/.env.example deploy/.env && chmod 600 deploy/.env
```

Generate the three secrets directly into `deploy/.env`. **Do this before the first `up`**:
Postgres won't start without a password, and Compose stops with an error if it's missing.

```bash
sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(openssl rand -hex 24)|" deploy/.env
```

```bash
sed -i "s|^TOKEN_ENCRYPTION_KEY=.*|TOKEN_ENCRYPTION_KEY=$(openssl rand -base64 32)|" deploy/.env
```

```bash
sed -i "s|^EBAY_DELETION_VERIFICATION_TOKEN=.*|EBAY_DELETION_VERIFICATION_TOKEN=$(openssl rand -hex 32)|" deploy/.env
```

Then edit `deploy/.env` and set:

| Variable                                | Value                                                                            |
| --------------------------------------- | -------------------------------------------------------------------------------- |
| `APP_BASE_URL`                          | Your public HTTPS URL from §0, e.g. `https://ebay.yourdomain.com`                |
| `ADMIN_USER` / `ADMIN_PASSWORD`         | Your dashboard login (use a strong password)                                     |
| `EBAY_CLIENT_ID` / `EBAY_CLIENT_SECRET` | Production App ID / Cert ID (§5). You can leave these blank for the first start. |
| `EBAY_RU_NAME`                          | Created in §5                                                                    |
| `SALSIFY_ORG_ID` / `SALSIFY_API_TOKEN`  | From Salsify (see `docs/SETUP.md` §2)                                            |

**Back up `TOKEN_ENCRYPTION_KEY` and `POSTGRES_PASSWORD`** in your password manager.
If you lose the key, stored eBay tokens can't be read and you'll have to reconnect eBay.
If you lose the password, you lose access to the database volume.

## 4. Build and start

```bash
cd /home/jsadmin/jsproducts/ebay-platform && docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
```

The first build takes a few minutes. Check the result:

```bash
docker compose -f deploy/docker-compose.yml --env-file deploy/.env ps -a
```

You should see:

- `migrate`: Exited (0)
- `postgres`: healthy
- `web`: healthy
- `worker`: running

```bash
curl -s http://10.0.10.106:8022/api/health
```

The health check should return `{"ok":true}`. The dashboard is at `http://10.0.10.106:8022` on the LAN, or at your
`APP_BASE_URL`, and it asks for the `ADMIN_USER` / `ADMIN_PASSWORD` login.

Also check that the public URL reaches the app:

```bash
curl -s "https://ebay.yourdomain.com/api/ebay/account-deletion?challenge_code=test"
```

This should return `{"challengeResponse":"…"}`. If it says the verification token is missing, set
`EBAY_DELETION_VERIFICATION_TOKEN` and run the `up -d` command again.

## 5. Configure eBay (developer.ebay.com, production keyset)

1. **Application Keys:** create a Production keyset. Put the App ID in `EBAY_CLIENT_ID` and the
   Cert ID in `EBAY_CLIENT_SECRET`.
2. **Alerts & Notifications → Marketplace Account Deletion:**
   - Email: your address
   - Endpoint: `https://ebay.yourdomain.com/api/ebay/account-deletion`
   - Verification token: the same value as `EBAY_DELETION_VERIFICATION_TOKEN`
   - Save, then click **Send Test Notification**. The portal should show success.
3. **User Tokens → "Get a Token from eBay via Your Application" → Add eBay Redirect URL:**
   - Display title: anything, e.g. "eBay Platform"
   - Privacy policy URL: required by the form; any page you control
   - **Auth accepted URL:** `https://ebay.yourdomain.com/api/ebay/callback`
   - Auth declined URL: `https://ebay.yourdomain.com/`
   - Save, then copy the generated **RuName** (looks like `Name-Name-App-PRD-xxxx`) into
     `EBAY_RU_NAME`.
4. Apply the new settings:

```bash
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d
```

5. Open the dashboard at your `APP_BASE_URL` (not the 10.0.10.106 address: the OAuth redirect
   comes back to `APP_BASE_URL`), click **Connect eBay**, and sign in as the seller account. The card
   should show **Connected as &lt;your eBay username&gt;**.

## 6. Firewall (recommended)

Allow 8022 only from your LAN and the proxy. Cloudflare Tunnel connects from `localhost`, so
that is already covered. Example with ufw; adjust the subnet to your network:

```bash
sudo ufw allow from 10.0.0.0/16 to any port 8022 proto tcp
```

```bash
sudo ufw deny 8022/tcp
```

## 7. Run the Phase 0 discovery report

Once eBay and Salsify are configured:

```bash
docker compose -f deploy/docker-compose.yml --env-file deploy/.env exec worker node_modules/.bin/tsx src/discovery.ts
```

```bash
docker compose -f deploy/docker-compose.yml --env-file deploy/.env cp worker:/app/apps/worker/out ./out
```

The report lands in `/home/jsadmin/jsproducts/ebay-platform/out/discovery-YYYY-MM-DD/`, which contains `summary.md`
and the CSVs. Add `--skip-ebay` after `discovery.ts` to run only the Salsify part. The worker
also runs a sync and reconciliation every night, and the dashboard shows the latest results.

---

## Day-to-day operations

To keep the commands short, set this alias in your shell profile:

```bash
alias emp='docker compose -f /home/jsadmin/jsproducts/ebay-platform/deploy/docker-compose.yml --env-file /home/jsadmin/jsproducts/ebay-platform/deploy/.env'
```

| Task                        | Command                                                                      |
| --------------------------- | ---------------------------------------------------------------------------- |
| Status                      | `emp ps -a`                                                                  |
| Logs (follow)               | `emp logs -f web worker`                                                     |
| Restart                     | `emp restart web worker`                                                     |
| Stop / start                | `emp down` / `emp up -d` (`down` keeps the database volume; never add `-v`)  |
| Update to the latest `main` | `cd /home/jsadmin/jsproducts/ebay-platform && git pull && emp up -d --build` |

### Backups

The database holds eBay tokens, sync history and, later, payouts and orders. Take a nightly dump:

```bash
sudo mkdir -p /var/backups/ebay-platform && sudo chown $USER /var/backups/ebay-platform
```

```bash
(crontab -l 2>/dev/null; echo '0 1 * * * docker compose -f /home/jsadmin/jsproducts/ebay-platform/deploy/docker-compose.yml --env-file /home/jsadmin/jsproducts/ebay-platform/deploy/.env exec -T postgres pg_dump -U emp -Fc emp > /var/backups/ebay-platform/emp-$(date +\%F).dump && find /var/backups/ebay-platform -name "*.dump" -mtime +14 -delete') | crontab -
```

To restore a dump:

```bash
docker compose -f /home/jsadmin/jsproducts/ebay-platform/deploy/docker-compose.yml --env-file /home/jsadmin/jsproducts/ebay-platform/deploy/.env exec -T postgres pg_restore -U emp -d emp --clean --if-exists < /var/backups/ebay-platform/emp-YYYY-MM-DD.dump
```

### Troubleshooting

| Symptom                                           | Check                                                                                                                                                                                 |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `postgres` unhealthy on first start               | `POSTGRES_PASSWORD` was empty. Fill it in (§3), run `emp down -v` (**only** before any real data exists), then `emp up -d`.                                                           |
| `migrate` exited non-zero                         | `emp logs migrate`. Usually `POSTGRES_PASSWORD` changed after the volume was created.                                                                                                 |
| Dashboard returns 503 "ADMIN_PASSWORD is not set" | Set it in `deploy/.env`, then `emp up -d`.                                                                                                                                            |
| eBay "Send Test Notification" fails               | Run the `curl` from §4 against the public URL. Check that `APP_BASE_URL` matches the endpoint entered in eBay character for character, and that Cloudflare Access bypasses that path. |
| Connect eBay → "Invalid or expired state"         | Start from `APP_BASE_URL` (not the IP), and finish within 10 minutes.                                                                                                                 |
| Connect eBay → eBay error page                    | `EBAY_RU_NAME` must be the RuName, not a URL. The RuName's accepted URL must be `APP_BASE_URL/api/ebay/callback`.                                                                     |
| Worker logs "eBay account not connected"          | Expected until you click **Connect eBay**.                                                                                                                                            |
| Port 8022 already in use                          | `sudo ss -ltnp 'sport = :8022'`                                                                                                                                                       |
