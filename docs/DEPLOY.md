# Deploying to 10.0.10.106 (port 8022)

The platform runs on your server and **is never exposed to the internet**. eBay talks only to a
small Cloudflare Worker (the "relay") on a free `workers.dev` address:

```
                      internet                         │                 your LAN
                                                       │
  eBay ──(deletion notices)──▶ Cloudflare Worker       │
                               ebay-relay.<you>.workers.dev
                               • answers eBay's checks │
                               • stores notices (KV) ◀─┼── server pulls hourly (outbound HTTPS)
                                                       │
  eBay sign-in ──(browser redirect)──▶ Worker ─────────┼──▶ browser ──▶ http://10.0.10.106:8022
                                                       │
```

| Piece                       | Purpose                                                                   | Reachable from                          |
| --------------------------- | ------------------------------------------------------------------------- | --------------------------------------- |
| `postgres` container        | PostgreSQL 16; data in the `ebay-platform_pgdata` volume                  | Internal only                           |
| `migrate` container         | Applies database migrations, then exits                                   | n/a                                     |
| `web` container             | Dashboard, Connect eBay                                                   | **LAN only**: `http://10.0.10.106:8022` |
| `worker` container          | Nightly Salsify/eBay sync and reconciliation; hourly deletion-notice pull | n/a                                     |
| Relay Worker (`apps/relay`) | eBay's HTTPS endpoints: account deletion and sign-in redirect             | Internet (`*.workers.dev`)              |

Things to know:

- **Your eBay client secret never leaves the server.** The Worker holds only:
  - the deletion **verification token**, which it needs to answer eBay's endpoint checks
  - a **pull token**, which the server uses to collect notices
- **The server checks eBay's signature** on every notice before it deletes anything. Forged notices
  are logged and discarded.
- **Connect eBay only works from a browser on your LAN.** After you sign in, the Worker sends your
  browser on to `10.0.10.106:8022`.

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
GitHub. At runtime it only makes **outbound** HTTPS calls, to:

- `api.ebay.com`, `auth.ebay.com` and `apiz.ebay.com`
- `app.salsify.com`
- your `*.workers.dev` relay

No inbound ports need to be opened.

## 2. Get the code

The app lives alongside your other apps in `/home/jsadmin/jsproducts`. Run every step as
`jsadmin`. The repository is private, so use a GitHub deploy key or a personal access token (PAT)
with read access to it.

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

Generate the four secrets directly into `deploy/.env`. **Do this before the first `up`**: Postgres
won't start without a password, and Compose stops with an error if it's missing.

```bash
sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(openssl rand -hex 24)|" deploy/.env
```

```bash
sed -i "s|^TOKEN_ENCRYPTION_KEY=.*|TOKEN_ENCRYPTION_KEY=$(openssl rand -base64 32)|" deploy/.env
```

```bash
sed -i "s|^EBAY_DELETION_VERIFICATION_TOKEN=.*|EBAY_DELETION_VERIFICATION_TOKEN=$(openssl rand -hex 32)|" deploy/.env
```

```bash
sed -i "s|^EBAY_RELAY_TOKEN=.*|EBAY_RELAY_TOKEN=$(openssl rand -hex 32)|" deploy/.env
```

> **Already have a `deploy/.env` from an earlier version of this guide?** It's missing the relay
> lines. Add them, then run the last command above:
>
> ```bash
> printf '\nEBAY_RELAY_URL=\nEBAY_RELAY_TOKEN=\n' >> deploy/.env
> ```
>
> Also make sure `APP_BASE_URL=http://10.0.10.106:8022`:
>
> ```bash
> sed -i "s|^APP_BASE_URL=.*|APP_BASE_URL=http://10.0.10.106:8022|" deploy/.env
> ```

Then edit `deploy/.env` (`nano deploy/.env`) and set:

| Variable                                                 | Value                                    |
| -------------------------------------------------------- | ---------------------------------------- |
| `APP_BASE_URL`                                           | `http://10.0.10.106:8022` (the default)  |
| `EBAY_CLIENT_ID` / `EBAY_CLIENT_SECRET` / `EBAY_RU_NAME` | Filled in during §6; leave blank for now |
| `EBAY_RELAY_URL`                                         | Filled in during §5                      |
| `SALSIFY_ORG_ID` / `SALSIFY_API_TOKEN`                   | From Salsify (see `docs/SETUP.md` §2)    |

**Back up `TOKEN_ENCRYPTION_KEY` and `POSTGRES_PASSWORD`** in your password manager.
If you lose the key, stored eBay tokens can't be read and you'll have to reconnect eBay, and **no
database backup can be restored** (backups are encrypted with it).
If you lose the password, you lose access to the database volume.

## 4. Build and start the platform

```bash
cd /home/jsadmin/jsproducts/ebay-platform && ./deploy/deploy.sh
```

The script checks the server, builds, starts the platform and waits until it is healthy (see
[The deploy script](#the-deploy-script)). On a first install it also creates `deploy/.env`
and generates the secrets from §3 that are still empty, so you can run it before §3 and fill
in the rest afterwards. Without the script, the same is:

```bash
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
```

```bash
docker compose -f deploy/docker-compose.yml --env-file deploy/.env ps -a
```

You should see:

- `migrate`: Exited (0)
- `postgres`: healthy
- `web`: healthy (it shows "starting" for the first 30 seconds or so)
- `worker`: running

```bash
curl -s http://10.0.10.106:8022/api/health
```

The health check should return `{"ok":true}`. The platform is at `http://10.0.10.106:8022`.

### 4a. Create the first Admin (one time)

Sign-in is by email and password, one account per person. Create the first Admin from the server;
it prints a one-time link (valid 7 days) where you choose your password:

```bash
docker compose -f deploy/docker-compose.yml --env-file deploy/.env exec worker node_modules/.bin/tsx src/users.ts create-admin --email you@yourcompany.com --name "Your Name"
```

Open the link, choose a password (at least 12 characters), and you're in. Invite everyone else from
**Admin → Users** (see [Users, roles and sign-in](#users-roles-and-sign-in)).

> **Upgrading from the version with the browser password pop-up (HTTP Basic)?** `ADMIN_USER` and
> `ADMIN_PASSWORD` are no longer used; delete them from `deploy/.env`. After `emp up -d --build`, run
> the command above once.

## 5. Deploy the relay Worker

This needs a free Cloudflare account; no domain is required. `./deploy/relay.sh` runs Cloudflare's
`wrangler` tool inside a throwaway Docker container, so you don't need Node on the server.

1. **Cloudflare dashboard:**
   - Open **Workers & Pages**. If this is your first Worker, it asks you to choose a
     `workers.dev` subdomain, e.g. `jsproducts`, which gives `*.jsproducts.workers.dev`.
   - Copy the **Account ID** from the right-hand sidebar.
   - Go to **My Profile → API Tokens → Create Token**, choose the **"Edit Cloudflare Workers"**
     template, select your account, and create the token.

2. Save the Cloudflare credentials in their own file. It is git-ignored and never passed to the
   app containers:

```bash
cp deploy/.env.cloudflare.example deploy/.env.cloudflare && chmod 600 deploy/.env.cloudflare && nano deploy/.env.cloudflare
```

3. Deploy. The first run installs wrangler (about 30 seconds) and creates the Worker's KV storage.

```bash
./deploy/relay.sh deploy
```

It prints the Worker URL, e.g. `https://ebay-relay.jsproducts.workers.dev`. Save it in
`deploy/.env`, using your own URL:

```bash
sed -i "s|^EBAY_RELAY_URL=.*|EBAY_RELAY_URL=https://ebay-relay.jsproducts.workers.dev|" deploy/.env
```

4. Upload the Worker's two secrets from `deploy/.env`:

```bash
./deploy/relay.sh secrets
```

5. Restart the app so the worker starts pulling notices from the relay:

```bash
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d
```

6. Check the relay from any machine, using your own URL:

```bash
curl -s "https://ebay-relay.jsproducts.workers.dev/ebay/account-deletion?challenge_code=test"
```

This should return `{"challengeResponse":"…"}`. If it says the token is missing, re-run
`./deploy/relay.sh secrets`.

> Running the dashboard somewhere other than `10.0.10.106:8022`? Change `APP_URL` in
> `apps/relay/wrangler.jsonc` and run `./deploy/relay.sh deploy` again.

## 6. Configure eBay (developer.ebay.com, production keyset)

In the steps below, `RELAY` stands for your relay URL, e.g. `https://ebay-relay.jsproducts.workers.dev`.

1. **Application Keys:** create a Production keyset. Put the App ID in `EBAY_CLIENT_ID` and the
   Cert ID in `EBAY_CLIENT_SECRET` (both in `deploy/.env`).
2. **Alerts & Notifications → Marketplace Account Deletion:**
   - Email: your address
   - Endpoint: `RELAY/ebay/account-deletion`
   - Verification token: the value of `EBAY_DELETION_VERIFICATION_TOKEN`:
     `grep ^EBAY_DELETION_VERIFICATION_TOKEN= deploy/.env`
   - Save, then click **Send Test Notification**. The portal should show success.
3. **User Tokens → "Get a Token from eBay via Your Application" → Add eBay Redirect URL:**
   - Display title: anything, e.g. "JS Products eBay Platform"
   - Privacy policy URL: required by the form; any page you control
   - **Auth accepted URL:** `RELAY/ebay/callback`
   - **Auth declined URL:** `RELAY/ebay/callback`
   - Save, then copy the generated **RuName** (looks like `Name-Name-App-PRD-xxxx`) into
     `EBAY_RU_NAME`.
4. Apply the settings:

```bash
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d
```

5. **From a computer on your LAN**, open `http://10.0.10.106:8022` and click **Connect eBay**,
   then sign in as the seller account. eBay sends you to the relay, which sends you back to the
   dashboard. The card should show **Connected as &lt;your eBay username&gt;**.

Within the hour, the test notification from step 2 shows up in the worker log as
`deletion notices pulled`.

## 7. Firewall (recommended)

Nothing on the server needs to accept internet traffic. Limit port 8022 to your LAN; adjust the
subnet to your network:

```bash
sudo ufw allow from 10.0.0.0/16 to any port 8022 proto tcp
```

```bash
sudo ufw deny 8022/tcp
```

## 8. Run the Phase 0 discovery report

Once eBay and Salsify are configured:

```bash
docker compose -f deploy/docker-compose.yml --env-file deploy/.env exec worker node_modules/.bin/tsx src/discovery.ts
```

```bash
docker compose -f deploy/docker-compose.yml --env-file deploy/.env cp worker:/app/apps/worker/out ./out
```

The report lands in `/home/jsadmin/jsproducts/ebay-platform/out/discovery-YYYY-MM-DD/`, which
contains `summary.md` and the CSVs. Add `--skip-ebay` after `discovery.ts` to run only the Salsify
part. The worker also syncs and reconciles every night, and the dashboard shows the latest results.

## 9. Weekly payout report (Microsoft Graph email)

Every **Tuesday at 9:00 AM Eastern** the worker emails each completed eBay payout that hasn't
been sent yet. Each payout is attached as `Payout_<payoutId>_<yyyymmdd>.csv`, in the same layout as
the payout report you download from Seller Hub. Recipients are set on the **Settings** page.
Payouts still in progress are picked up the following week. The first run only looks back 8 days,
so it doesn't resend old payouts.

**Payout log.** Separately, every morning the worker saves each completed payout's CSV to the
**Payouts** page, where anyone with the Viewer role or above can download it. It keeps 12 weeks by
default (change it on **Settings**), whether or not email is set up. The same email also invites
users and sends password resets, so set it up even if nobody needs the weekly report.

### 9a. Register an app in Microsoft Entra ID (one time, as a Microsoft 365 admin)

1. Go to **entra.microsoft.com → Identity → Applications → App registrations → New registration**.
   Name it `eBay Management Platform`, choose **Single tenant**, and leave Redirect URI empty.
2. On the app's **Overview** page, copy the **Directory (tenant) ID** and the
   **Application (client) ID**.
3. **Certificates & secrets → Client secrets → New client secret** (24 months). Copy the
   **Value** column, not the Secret ID. It is shown only once.
4. **API permissions → Add a permission → Microsoft Graph → Application permissions → Mail.Send**.
   Then click **Grant admin consent for <your organization>**.
5. Choose the mailbox the reports come from, e.g. `reports@yourdomain.com`. A shared mailbox
   works and needs no license.
6. Recommended: by default, Mail.Send lets the app send as **any** mailbox in your organization.
   Limit it to the report mailbox. In Exchange Online PowerShell
   (`Connect-ExchangeOnline`), with a mail-enabled security group that contains only that mailbox:

   ```powershell
   New-ApplicationAccessPolicy -AppId <Application (client) ID> -PolicyScopeGroupId <group email> -AccessRight RestrictAccess -Description "eBay platform: report mailbox only"
   ```

   Microsoft also offers "RBAC for Applications" (`New-ManagementRoleAssignment` with the
   `Application Mail.Send` role and a management scope), which does the same thing.

### 9b. Configure the platform

Add to `deploy/.env`:

```bash
MS_GRAPH_TENANT_ID=<Directory (tenant) ID>
MS_GRAPH_CLIENT_ID=<Application (client) ID>
MS_GRAPH_CLIENT_SECRET=<client secret Value>
MAIL_FROM=reports@yourdomain.com
```

```bash
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d
```

Open **http://10.0.10.106:8022/settings**, add the recipients, **Save**, and click
**Send a test email**.

### 9c. Check the report against eBay's own export (once)

Download any payout report from Seller Hub (Payments → Payouts → the payout → Download report) to
the server. Then copy it into the worker and compare. The comparison output never prints buyer
names or addresses.

```bash
docker compose -f deploy/docker-compose.yml --env-file deploy/.env cp ~/Payout_7911541132_20261215.csv worker:/tmp/ebay.csv
```

```bash
docker compose -f deploy/docker-compose.yml --env-file deploy/.env exec worker node_modules/.bin/tsx src/payoutReport.ts --payout 7911541132 --compare /tmp/ebay.csv
```

Other commands (run with the same `exec worker node_modules/.bin/tsx src/payoutReport.ts` prefix):

| Arguments                           | What it does                                         |
| ----------------------------------- | ---------------------------------------------------- |
| `--list`                            | Payouts from the last 60 days with status and amount |
| `--payout <id> --out /tmp/r`        | Write that payout's CSV inside the container         |
| `--payout <id> --send`              | Email that payout to the saved recipients now        |
| `--payout <id> --send --to a@x.com` | Email it to someone else (one-off)                   |
| `--send-unsent`                     | Do exactly what the Tuesday job does, now            |

---

## Day-to-day operations

To keep the commands short, set this alias in your shell profile:

```bash
alias emp='docker compose -f /home/jsadmin/jsproducts/ebay-platform/deploy/docker-compose.yml --env-file /home/jsadmin/jsproducts/ebay-platform/deploy/.env'
```

| Task                         | Command                                                                     |
| ---------------------------- | --------------------------------------------------------------------------- |
| Status                       | `emp ps -a`                                                                 |
| Logs (follow)                | `emp logs -f web worker`                                                    |
| Restart                      | `emp restart web worker`                                                    |
| Stop / start                 | `emp down` / `emp up -d` (`down` keeps the database volume; never add `-v`) |
| Update to the latest version | `/home/jsadmin/jsproducts/ebay-platform/deploy/deploy.sh` (see below)       |
| Relay live logs              | `./deploy/relay.sh tail`                                                    |

### The deploy script

`deploy/deploy.sh` installs and updates the platform. Run it as `jsadmin`. It never prints
secrets, and it keeps a log of each run in `deploy/logs/` (the newest 30).

```bash
cd /home/jsadmin/jsproducts/ebay-platform && ./deploy/deploy.sh
```

A deploy runs these steps and stops at the first problem:

1. **Checks:** Docker and Compose, free disk space, port 8022, and that the checkout has no hand
   edits.
2. **Settings:** checks `deploy/.env`. On a first install it generates the missing secrets.
   Settings added to `deploy/.env.example` since are appended empty. It lists the features
   that aren't set up yet, and checks the inventory tunnel.
3. **Backup:** takes a database backup before changing anything. If the backup fails, nothing
   is changed.
4. **Code:** gets the branch from GitHub, by fast-forward only.
5. **Build:** builds the new image while the old version keeps running. The old image is kept
   as `ebay-platform:previous`.
6. **Start:** starts the new version. Database migrations run first.
7. **Verify:** waits up to 4 minutes for the health check, and checks the worker and Postgres.
8. **Relay:** redeploys the Cloudflare relay Worker if `apps/relay` changed.
9. **Summary:** lists what changed, and on a first install the command that creates the first
   Admin.

If the new version doesn't come up healthy, the script shows the containers and their last log
lines, and says how to roll back.

| Command                                 | What it does                                                    |
| --------------------------------------- | --------------------------------------------------------------- |
| `./deploy/deploy.sh`                    | Install or update the branch checked out now                    |
| `./deploy/deploy.sh --branch main`      | Switch to and deploy another branch (e.g. once PR #1 is merged) |
| `./deploy/deploy.sh check`              | Run the checks only; changes nothing                            |
| `./deploy/deploy.sh status`             | Containers, health, deployed version, newest backups, disk      |
| `./deploy/deploy.sh backup`             | Take a database backup now                                      |
| `./deploy/deploy.sh logs [web\|worker]` | Follow the logs                                                 |
| `./deploy/deploy.sh rollback`           | Go back to the last version that came up healthy                |

Deploy options:

- `--no-backup`: skip the backup taken before the update.
- `--no-pull`: deploy the code on disk as it is.
- `--relay` / `--no-relay`: always or never redeploy the relay Worker.
- `--no-prune`: don't run `docker image prune -f` before building. By default each deploy removes
  the untagged images earlier builds left behind; tagged ones, the rollback image included, stay.
- `--prune`: also prune after a good deploy.
- `--yes`: don't ask before a rollback.

**Rollback** restarts the previous image and leaves the database as it is. New tables from the
newer version stay in place, and the older version ignores them. If the newer version also
changed data you need back, the script prints the command that restores the backup taken before
it. That restore replaces **all** data. Once a fixed version is on GitHub, run
`./deploy/deploy.sh` to go forward again.

### Users, roles and sign-in

- **Invite** people from **Admin → Users**: email, name and role. They get an email with a one-time
  link (valid 7 days) to choose their password. If email isn't set up (§9), the page shows the link
  for you to send them yourself.
- **Roles** (**Admin → Roles**): every page and action checks a permission on the server.

  | Role    | Can                                                                                                       |
  | ------- | --------------------------------------------------------------------------------------------------------- |
  | Admin   | Everything, including users, roles, backups and restores. Always has every permission, including new ones |
  | Manager | Day-to-day work: dashboard, payouts, connect eBay, onboarding (publish and settings), audit log           |
  | Viewer  | Dashboard, the payout log (view and download CSVs) and the onboarding board (read-only)                   |

  When an update adds a permission, the built-in Manager and Viewer roles get it once if their
  defaults include it. If you removed it afterwards, it stays removed.

  You can add your own roles. Nobody can grant a permission they don't have, and the last active
  Admin can't be demoted or disabled.

- **Forgot password:** the sign-in page emails a reset link (valid 1 hour). An Admin can also send a
  24-hour reset link from **Users** (the key icon).
- **Leaving staff:** disable the account in **Users**. They're signed out everywhere immediately.
- **Security:** sessions end after 12 hours idle or 7 days; 5 wrong passwords lock the account for
  15 minutes. Everything is recorded in **Admin → Audit log**.
- **Locked out with no email?** From the server:

  ```bash
  emp exec worker node_modules/.bin/tsx src/users.ts reset-link --email you@yourcompany.com
  ```

  `users.ts unlock --email …` clears a lock, and `users.ts list` lists accounts.

### Onboarding (Salsify → eBay)

Products on the Salsify onboarding smart list (`SALSIFY_ONBOARDING_LIST_ID`) appear on the
**Onboarding** page. The worker re-reads the list every 15 minutes; **Check list now** does it at once.

1. **Settings first** (Onboarding → Settings, `onboarding.settings` permission): the item location
   ZIP code, return and payment policies, a shipping policy per Salsify ship method (or a
   default), and an eBay category for each JSP Category that products need. Only about 3% of list
   products have an `eBay Category Number` in Salsify, so the JSP Category map does most of the
   work. Business policies are read from eBay. If that fails, reconnect eBay.

   **Choosing eBay categories.** The platform keeps a copy of eBay's US category list. The worker
   loads it the first time it starts and refreshes it every Sunday, and **Refresh eBay categories**
   on the settings page does it at once. Each JSP Category has a search box: type words such as
   `tire repair` or a category number. Only leaf categories, those with no subcategories, can be
   chosen, because eBay lists items only in a leaf. Blue suggestions are the categories that your
   live listings in that JSP Category already use. **eBay suggestions** asks eBay for categories
   that match a product name. The same picker is on each listing page for a one-off override.

2. **Each product gets its own listing by default.** To sell several products as one listing with
   variations, use **Group into one listing** for a Salsify family, or tick listings and use
   **Group ticked listings**. Ticked products can come from different Salsify parents. Variation
   axes are detected from Color, Glove Size, Apparel Size and Size. Missing values can be filled in
   on the listing page. **Split into separate listings** undoes it.
3. A listing is **Ready** when it passes every check:
   - **Price:** `eBay Price` with `eBay: Price Ready` = Yes.
   - **Stock:** free stock above 0 in the inventory database (or `Available Inventory` in
     Salsify when no inventory database is set up).
   - **Basics:** pictures, category, policies.
   - **Item specifics:** all that eBay requires for the category.
   - **Not already live:** the SKU is not on eBay yet.

   Otherwise it **Needs attention**, and each problem names the field to fix. Fix it in Salsify (picked up on the next check), in settings, or on the listing page. Discontinued and Customer Restricted products, and products that already have an eBay ID, are listed under **Skipped**.

   **Item specifics.** Each listing page lists eBay's item specifics for the listing's category:
   required ones first, then recommended, then the rest under **More item specifics**. Each one
   shows the value it has now (from Salsify or a category default) and offers eBay's values to
   pick from. Type a value and click **Save and check**. Tick **Also use the values entered above
   for every listing in category …** (`onboarding.settings` permission) to save them as defaults
   for that eBay category. Every listing in it then gets those values when Salsify has none, from
   its next check. A value from Salsify always wins over a category default, and a value typed on a
   listing page wins over both.

4. **Dry run with eBay** asks eBay to check the listing without creating it. **Publish to eBay**
   creates it (`listings.publish` and `salsify.writeback` permissions). It then writes back to
   Salsify and reads each value back to confirm it saved:
   - `eBay ID`
   - `eBay Item Title`
   - `eBay Status` = Active
   - `eBay URL`
   - `eBay Launch Date`

   A failed write-back is retried every 15 minutes.

5. **Quantity** is the product's free stock in the inventory database: `quantity_on_hand` minus
   `allocated_quantity` in `current_inventory`. Without `MANGO_DB_HOST` it is Salsify's
   `Available Inventory`. A product missing from `current_inventory`, or a database that can't be
   read, keeps the listing in Needs attention until the next check. The quantity is sent only when
   the listing is created; the platform never changes it afterwards, as the inventory feed owns it.
6. **Auto-publish** (Onboarding → Settings) publishes Ready listings without a click, up to the set
   number per run. Listings put **On hold** are never auto-published.

Suggested rollout: dry-run about 20 listings, publish 5 by hand and check them on eBay, then 50,
then turn on auto-publish. Every check, edit, publish and write-back is in the audit log.

**Description.** The listing description comes from the template in Onboarding → Settings. It
is the store's own eBay layout, converted from the two Salsify formula blocks, and fills in the
same things:

- **Header:** the brand logo, from **Brand logos** in Settings (pre-filled from `LOGOS.xlsx`).
- **Main section:** the title, the price, the first three Feature Bullets and the
  Marketplace Image URLs.
- **Description tab:** the Product Description, up to nine bullets, the Sizing Chart (or the
  third image), the Prop 65 warning image, up to three Videos and up to 30 Related Items.
- **Delivery & Returns, Warranty and About RAK tabs:** fixed text, as before.

Related products link only to Related Items that are live on eBay, taken from the nightly
listing sync. The Salsify formula used `lookup_database.xlsx` for this. A listing's page shows a
preview of its description. **Reset to the store template** in Settings restores the template if
an edit goes wrong.

**Ship-from warehouse.** Listings ship from the warehouse with the most available stock: each
site's quantity minus its allocated quantity in `current_inventory` (`MANGO_DB_*` in `.env`,
`docs/SETUP.md` §2). Sites with the same ZIP code count as one warehouse, and for a variation
listing the stock of its products is added up. The sites are in Onboarding → Settings, one per
line as `site number = ZIP, City, ST`, and start as `0` and `1` = 89113 Las Vegas, NV and `3` =
43125 Groveport, OH. The listing's eBay item location (ZIP code and city) is set to that
warehouse. The fallback ZIP in Settings is optional: it is used only when no listed site has
stock (the listing then shows a warning), and without it the first site is used. Each listing
page shows where it ships from.

**Filtering and bulk editing.** The board lists listings by SKU, in ascending order. Above the
table you can filter by **eBay category** and by **JSP Category**. A JSP Category also matches
everything under it, so `Safety` includes `Safety › Gloves`. The tab counts follow the filters.

To edit many listings at once:

1. Tick listings, or use the box in the header to tick every listing shown.
2. Choose **Bulk edit ticked**.

The bulk editor is a grid with one row per listing. It has columns for the title, the eBay
category and each item specific of the listings' categories:

- **Columns shown:** required and recommended item specifics come first. **Show all item
  specifics** adds the rest.
- **Greyed values:** a greyed value is what the listing has now. Typing in a cell overrides it, and
  clearing the cell goes back to it.
- **Unavailable cells:** a cell is grey and locked where the item specific isn't in that listing's
  category, or where it is set per variation.
- **Excel-style editing:**
  - Arrow keys and Enter move between cells.
  - Esc undoes a cell.
  - Ctrl+D copies the cell above.
  - The arrow in a column header copies the column's first value into the empty cells below it.
  - A block copied from Excel pastes across the cells.
- **Titles:** the Listing column shows each listing's title and stays in place when you scroll
  sideways.
- **Salsify properties:** the database icon in an item-specific header sets the Salsify property
  ID that holds that item specific, for example `Finish Color` for Color. This needs
  `onboarding.settings`. The choice is kept in Onboarding settings and applies to every listing
  in every category, now and on future checks and publishes. It comes before the built-in sources
  and before a Salsify property of the same name. A value typed in a cell still wins for that one
  listing. A blue icon means a property is set; **Remove** in the dialog clears it.
- **Sync from Salsify:** fetches the page's products and their parents from Salsify again, then
  checks the listings, so new Salsify values show in the grid. Save or discard your changes
  first.
- **Saving:** **Save changes** saves only the changed cells, checks each changed listing again,
  and records each one in the audit log. Bulk editing needs the `listings.publish` permission.
  Listings already sent to eBay are left out. **Group ticked listings** uses the same ticks, and
  works only for listings without variations.

**Shipping policy per listing.** A listing's eBay shipping policy normally comes from its ship
method, through the mapping in Settings. To use another policy for one listing, choose it under
**eBay shipping policy** on the listing page. In the bulk editor, use the **Shipping policy**
column. Both list the policies on your eBay account, and **Automatic** goes back to the
ship-method mapping. A pasted policy name or ID is accepted. If eBay can't be reached, the field
takes a policy ID instead.

**When eBay rejects a listing.** The listing goes to **Needs attention** as "eBay rejected",
with eBay's message. It stays there until something changes:

- **Fixed on the platform or in Salsify:** if you fix it on the listing page, in the bulk editor,
  or in Salsify (picked up on the next check), it is checked again automatically. It then moves
  to Ready, or shows the problems left to fix, and the old eBay message is cleared.
- **Nothing on the listing changed:** for example, the fix was a business policy on eBay. On the
  listing page, **Resubmit to eBay** checks the listing and publishes it in one step, and
  **Check again** only checks it. On the Needs attention tab, tick listings and choose **Check
  ticked again**: the fixed ones move to Ready, where they can be published together.

**Publishing several listings.** On the **Ready** tab, tick listings (or tick all with the header
box) and choose **Publish ticked to eBay**, then confirm. This needs both `listings.publish` and
`salsify.writeback`. The listings are published one at a time on the server after the page
answers, because eBay takes a few seconds for each one:

- **Accepted:** each listing moves to **On eBay** and its eBay ID is written back to Salsify.
- **Rejected:** a listing eBay rejects goes to **Needs attention** with eBay's message.
- **Ticked but not Ready:** these are left alone.
- **Following progress:** reload the page.
- **Interrupted:** if the web container restarts partway, the listings not yet sent stay in Ready.

### Alerts and scheduled jobs

**Alerts** (sidebar, with a count of open alerts nobody has acknowledged) collects problems
from every area: jobs that fail, the eBay connection, and the checks added later (seller
standing, listing checks, returns, competitor prices). Each alert closes by itself when the
next check no longer finds the problem:

- **Acknowledge** takes an alert off the sidebar count, but it stays open.
- **Close** is for alerts no check will clear, such as a return that was dealt with. A check
  that still finds the problem keeps it closed (no new email) until the problem clears, unless
  it becomes more serious.

**Alerts → Email settings** chooses who is emailed. Critical alerts (eBay disconnected, a job
failing three times in a row) are sent at once; the rest go in one digest a day (7 AM Eastern by
default), only when something is new. Use **Send a test email** to check delivery. Permissions:
`alerts.view` and `alerts.manage`.

**Admin → Scheduled jobs** lists every job the worker runs, when it last ran, how long it took,
how it went, and when it last succeeded. Click a job for its recent runs. **Run now** starts a job
within about 15 seconds (permission `jobs.run`); the payout report email and the Send Offers
schedule can only run on their schedule. Runs are kept for 90 days, closed alerts for 180.

### Account health and listing checks

**Account health** shows eBay's seller level (current and projected), the seller standards
measures behind it, and the not-as-described and not-received rates compared with similar
sellers, by category. The **Seller standing** job reads them daily at 6:20 AM. Alerts: Below
Standard (critical), a projected drop or a drop from Top Rated (warning), and a High or Very
High not-as-described / not-received rating (warning). Permission `health.view`.

**Listings** lists problems on live listings. eBay retired its Compliance API, so the platform
checks listings itself: the **Listing checks** job (daily, 4:30 AM) reads 500 listings in detail
with GetItem each run, never-read and oldest first, so all ~2,400 are re-read about every five
days. It then checks every listing for:

- **Ended by eBay** (critical, one alert per listing, with eBay's policy reason): listings eBay
  ended for a policy violation in the last 30 days.
- **Missing required item specifics** (warning), against the category's required aspects.
- **No photos** and **No SKU** (warnings).
- **Missing recommended item specifics**, **Fewer than 3 photos** and **No UPC or EAN** (notices:
  shown on the page, no alert).

Each warning raises one alert with the number of listings, and clears when they are fixed.
Permission `listings.view` (Managers and Viewers get it, and `health.view`, automatically).

**Filling in missing item specifics.** From **Missing required / recommended item specifics**,
**Fill in missing item specifics** opens a list of each missing item specific and how many
listings lack it. **Fill in** on one shows every listing missing it with a value box: eBay's
suggested values appear as you type, a pick-list means eBay accepts only those values, and an
item specific that takes several values takes them separated by `;`. Tick listings and **Fill
ticked** to give many the same value. **Fill in for this listing** (on a problem row) shows all of
one listing's missing item specifics instead. **Send filled to eBay** sends only the boxes with a
value: the **Listing updates: send** job reads each listing's current item specifics with GetItem
and adds the new ones (eBay replaces the whole set on a revision), one revision per listing.
Values go to eBay only, not Salsify. Sent values leave the problem list straight away and show in
**Updates → Sent**; a value eBay refuses stays on the listing with eBay's error, to change and
send again, or **Discard**. Permission `listings.update` (Admins and Managers); Viewers see the
lists only.

**Listings → Performance** shows impressions, views, search click-through, sales and conversion
per live listing for the last 30 days, compared with the 30 days before (eBay's traffic report,
read daily at 5:15 AM by the **Listing performance** job, 200 listings per call). Listings are
grouped into what to look at: **Hardly seen** (under 100 impressions), **Seen, rarely clicked**
(500+ search impressions, under half the store's click-through), **Viewed, not bought** (30+
views, no sales), **Views halved**, and **Best sellers** (top 50). Click-through is views from
search ÷ search impressions; conversion is sales ÷ views.

**Listings → Discontinued** is the approval list for ending discontinued listings. The
**Discontinued listings** job (daily, 3:50 AM, after the Salsify ↔ eBay check) finds live listings
whose products have Inventory Status _Discontinued_ in Salsify and reads their free warehouse
stock (the inventory database, `MANGO_DB_*`):

- **Ready to end**: no free stock. Tick listings, tick the confirmation, and **End listings** ends
  them on eBay (reason: no longer available), 10 per call. Each run is in the audit log, and an
  alert stays open while listings are waiting. Permission `listings.end` (Admins and Managers).
- **Selling through**: still in stock; they move to Ready once the stock is gone.
- **Can't end here**: variation listings where only some variations are discontinued (end those
  variations in Seller Hub), products with no part number, or stock that can't be read.
- **Ended**: history: when and by whom.

Nothing is ended automatically.

After the first deploy, start the new jobs (Seller standing, Listing checks, Listing performance,
Discontinued listings, Returns and cases, Competitor prices, Offer results, Listing updates check) from **Scheduled jobs → Run now** rather than waiting a day. The first
Listing checks run reads 500 listings; the rest follow over the next few days.

### Returns and cases

**Returns** (sidebar) shows eBay returns and cases (item not received / not as described) from
the last 120 days, read every 4 hours by the **Returns and cases** job (eBay's Post-Order API; no
buyer names are stored):

- **Needs a response**: returns where eBay is waiting on you, soonest deadline first. Each raises
  an alert: a warning, or critical within 24 hours of the deadline.
- **Cases**: open cases first. Every open case is a critical alert, emailed at once.
- **Reasons by listing**: returns per listing over 90 days, with reasons and "not as described"
  counts, to find listings whose title, photos or specifics need fixing.

Responding still happens in Seller Hub; alerts clear on the next read after you respond.
Permission `returns.view` (Managers and Viewers).

### Competitor prices

**Competitors** (sidebar) shows, for each live listing with a UPC or EAN, the cheapest other
seller on eBay: new, fixed-price US listings found by the product's UPC (Browse API, with the
app's own token), compared by their price + shipping against your item price. The **Competitor
prices** job (nightly, 1:30 AM) checks every listing not checked in the last 7 days, so the first
run covers them all (about 2,000 lookups, 10–15 minutes) and each is re-checked weekly after that.
**Check now** on the page (permission `jobs.run`) runs it straight away. A failed lookup is shown on
its listing and retried on the next run; the run stops early only if eBay's daily search limit
(5,000) is reached, if ten lookups in a row fail, or at 3,000 lookups, and the next run carries on.
Your own listings are left out.

Views: **Undercut** (more than 5% cheaper; one alert while any are), **Within 5%**, **You're
cheapest** and **No other sellers**. A very large gap often means eBay matched a different item
(a part, a lot or a kit), so check the listing before changing a price. UPCs come from the Listing
checks job, so the watch fills in as that job reads listings. Permission `competitors.view`
(Managers and Viewers).

**Export report** downloads the whole module as an Excel workbook: a Summary tab (coverage and
the number in each view, each linking to its tab), then a tab for each view (Undercut, Within 5%,
You’re cheapest, No other sellers, Check failed, All). Each row has both listings linked, the
prices, shipping, the gap and a coloured status; headers are frozen and filterable.

### eBay Motors listings

Listings in eBay Motors categories (Parts & Accessories, Automotive Tools & Supplies) are on
eBay's Motors site, not the US one. Ending works from either, but relisting and listing in those
categories go through eBay Motors (site 100).

- **Onboarding** loads eBay Motors' category tree alongside the US one (paths start with
  "eBay Motors >"). A product in a Motors category is checked (dry run) and listed through eBay
  Motors. Load them once with **Onboarding → Settings → Refresh eBay categories** after deploying.
- **Listing Refresh** checks each listing's site before ending it. Motors listings are skipped
  (Skipped shows why) until **Include eBay Motors listings** is on in Settings; tick one under
  Skipped and **Refresh selected now** to try it first. Relisting tries the listing's own site,
  then the other. A listing that still won't relist can be marked under **Problems**: **Relisted
  it myself** (with the new item ID; the next run writes it to Salsify) or **Leave ended**.

### Listings report

**Export report** (top right of every Listings tab, permission `listings.view`) downloads the whole
Listings section as an Excel workbook: a Summary tab (rows in each tab with links, problems by
check, store traffic, and the counts by status), then Problems, Performance, Discontinued, Updates
(to review, sending, refused, skipped, with the eBay and Salsify values), Updates sent, Refresh due
(due, picked and skipped with why) and Refresh history. Headers are frozen and filterable, eBay
item IDs are links, statuses are coloured, and dates are Eastern time. Each download is audited.

### Listing Refresh

**Listings → Refresh** ends and relists listings that have been live for a set number of days
(default 60) with no sale in that time, so they come back as new listings, and writes the new
eBay ID (and eBay URL) to Salsify. The **Listing Refresh** job runs nightly at 4:00 AM, after the
eBay listings read and the Discontinued check:

1. It retries anything that went wrong before: a listing eBay ended but wouldn't relist (eBay
   allows a relist for 90 days; a critical alert stays open until it works), and new eBay IDs
   that couldn't be saved in Salsify (a warning).
2. It scans: the live listings started at least that many days ago with no order for them in
   that time (eBay's orders, which go back 90 days, so 90 is the most). **Due** lists them, oldest
   first. **Skipped** lists the ones left alone and why: refreshed within the window, Discontinued
   in Salsify, no quantity (eBay can't relist those), missing required item specifics or photos
   (eBay would refuse the relist), or updates waiting to be sent.
3. When switched on, it ends the due listings (EndItems, 10 a call) and relists each one at once
   (RelistFixedPriceItem), up to the daily limit (default 100 in 24 hours, or no limit). The new
   eBay ID goes to the Salsify products that had the old one, or whose part number is the
   listing's SKU, and is read back to check it saved.

It starts **off**: the nightly run only scans, so the Due list shows what would be refreshed.
Turn it on, and set the days and the daily limit, in **Refresh → Settings** (permission
`listings.refresh`: Admins and Managers). **Run now** runs it straight away. A relisted listing
starts over on eBay: its watchers, sold count and search history don't carry over. **Refreshed**
is the history (old and new eBay IDs, Salsify result); **Problems** shows what's still being
retried. **How the last scan went** shows where listings drop out (no start date yet, started
within the window, sold within it, skipped) and the last run's result or error; to try it out,
leave it off, set a short window such as 3 days and **Run now**. To try the end-and-relist on a few listings, search
**Due** by SKU, tick up to 25 and **Refresh selected now**: the worker refreshes just those straight
away, even while Listing Refresh is off (**Cancel** takes picks back before the run gets to them). The listing start dates come from the nightly eBay listings read, so the first scan finds
listings only after that job has run once with this version.

### Listing updates

**Listings → Updates** keeps live listings in step with Salsify. Every night at 4:10 AM (after the
Salsify sync), the **Listing updates check** reads every active listing from eBay and compares it
with its Salsify product (matched by Part Number = SKU, else by eBay ID). The default mapping:

| Field             | From Salsify                                                               | Compared with eBay                                                                                                                                                                  |
| ----------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Title             | eBay Item Title (empty: Brand + Item Name + Part Number, as in Onboarding) | exact text                                                                                                                                                                          |
| Description       | the Onboarding description template                                        | its words (markup ignored)                                                                                                                                                          |
| Price             | eBay Price, only when eBay: Price Ready is Yes                             | to the cent; variations per SKU                                                                                                                                                     |
| Package           | Shipping Weight (Pounds) / Length / Width / Height (Inches)                | weight rounded up to the ounce, sides to whole inches, in any order (eBay may reorder them)                                                                                         |
| Country of origin | Country of Origin                                                          | the Country/Region of Manufacture (or Country of Origin) item specific, as last read with GetItem; a difference is confirmed with GetItem (up to 1,500 a night) before it is listed |
| Photos            | Marketplace Image URLs                                                     | eBay re-hosts photos, so the first check compares the count, then whether Salsify's set changed                                                                                     |

**Updates → Settings** shows and changes this mapping: the Salsify property for each field (with
suggestions from Salsify's property names), the weight and size units, the price-ready property
(or none), and the country item specific. Beside each property is how many listed products have a
value, so a wrong property stands out, and a misspelt one is refused when saving. **Preview** takes
a Part Number or eBay item ID and shows the Salsify values read and exactly what would be sent. The
description isn't mapped here: it is the Onboarding description template (Onboarding → Settings).

Nothing changes on eBay until someone with `listings.update` (Managers) ticks the changes and
clicks **Send to eBay**; the worker sends them within a minute, one revision per listing. eBay's
refusals show under **Refused** with eBay's reason (and a warning alert); **Skip** leaves a change
as it is until Salsify changes again. **Sent** is the history, with who sent what.
**Check now** runs the comparison without waiting for the night. Variation listings get price
updates only; their other content is shared by the family. Viewers can see the lists but not send.

The first check will find a lot of description differences on listings made before the platform's
template: review a few before sending them in bulk.

### Weekly report email

Every Monday at 7 AM Eastern the platform emails a summary of the previous Monday to Sunday: sales
(orders, units, revenue) and store traffic (impressions, views) against the week before, best
sellers, account standing, returns and cases opened, Send Offers results, listing problems and
open alerts, with links back to the pages. Change the day, time and recipients, or turn it off, in
**Alerts → Email settings → Weekly report**; with no recipients of its own it goes to the alert
recipients. **Send last week's report to me now** shows what it looks like. It needs the same
Microsoft Graph mail settings as the alert emails, and each week is sent once even if the worker
restarts.

### Send Offers

**Send Offers** lists the listings where eBay says buyers are interested (watching or with the
item in their cart) and a seller offer can be sent. It uses eBay's Negotiation API through the
existing eBay connection; no new setup is needed.

**Who can do what.** The permissions are `offers.view` to see the page, `offers.send` to check
eBay and send, and `offers.settings` to change the preset and the schedule. Managers get all
three; Viewers can only look.

**Sending by hand:**

1. Choose **Check eBay now** to get eBay's current list.
2. Adjust the discount and message if needed. They start from the preset in Settings.
3. Tick listings and choose **Send offers for ticked**, then confirm.

eBay sends the offer to every interested buyer of each listing. Buyers can accept it but not
counter it, and eBay sets how long it lasts. Up to 15 listings are sent while the page waits;
more are sent after it answers, so reload the History tab to follow them.

**Settings (Send Offers → Settings):**

- **Preset offer:** the discount, at least 5% (eBay's minimum), and a plain-text message of up
  to 2,000 characters.
- **Schedule:** off by default. When it's on, the worker checks every hour. At the set hour
  (US Eastern), once a day, it asks eBay for eligible listings and sends the preset offer to up
  to the set number of them.
- **Days between offers:** a listing that received an offer is held back for this long.
  Offers eBay refused don't count.
- **Minimum price:** listings priced below it are held back.
- **Excluded item numbers:** these listings never get offers.

Held-back listings stay on the page, greyed out, with the reason.

**History** shows every offer that was sent or not sent, with eBay's reason, and who sent it: a
person or the schedule.

**When sending stops.** eBay refusing one listing doesn't stop the others; the usual reasons are
an offer already active or no buyers left. A problem that would fail them all (eBay
disconnected, sign-in expired, eBay down, throttled) stops the run after the first listing. The
schedule then tries again the next day. If eBay is unreachable when the schedule starts, it tries
again the next hour.

**Send Offers → Results** shows what the offers sold. eBay doesn't report whether a buyer took an
offer, so the **Offer results** job (daily, 6:40 AM) reads the last two weeks of orders and
counts a sale as an offer sale when the listing sold within 72 hours after the offer at or below
the offer price; sales in that window at a higher price are shown apart. The table compares
discounts: offers sent, buyers reached, offer sales, sales per buyer, units and revenue.

### Backups and restore

The platform backs itself up: every night at 1:30 AM ET the worker writes an encrypted `pg_dump`
(AES-256-GCM, keyed from `TOKEN_ENCRYPTION_KEY`) to the `backups` Docker volume. It keeps 14 daily,
8 weekly and 12 monthly backups (manual ones 90 days), and on the 1st of each month it test-restores
the newest into a scratch database to prove it works.

**Admin → Backups** lists them, with **Back up now**, **Download**, **Test restore**, **Restore**
and **Delete**. A restore first takes a "pre-restore" backup of the current data, so it can be
undone by restoring that one.

The same from the server (useful if the web app won't start):

| Task                 | Command                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------- |
| List                 | `emp exec worker node_modules/.bin/tsx src/backup.ts list`                                  |
| Back up now          | `emp exec worker node_modules/.bin/tsx src/backup.ts create`                                |
| Test restore         | `emp exec worker node_modules/.bin/tsx src/backup.ts verify --id 12`                        |
| Restore              | `emp exec worker node_modules/.bin/tsx src/backup.ts restore --id 12 --yes`                 |
| Plain `pg_dump` file | `emp exec worker node_modules/.bin/tsx src/backup.ts decrypt --id 12 --out /backups/x.dump` |

**Off-server copies.** The backups live on this server, so a lost disk loses them too. Every so
often, download one (Admin → Backups → Download) or copy the volume's files somewhere else:

```bash
docker run --rm -v ebay-platform_backups:/backups -v "$PWD":/out alpine cp -r /backups /out/backups-copy
```

To restore on a new server: deploy as usual with the **same `deploy/.env`** (the backups can only be
opened with its `TOKEN_ENCRYPTION_KEY`), copy the file into the volume, then
`emp exec worker node_modules/.bin/tsx src/backup.ts import --file /backups/<file>` and restore the
id it prints.

Keep a copy of `deploy/.env` and `deploy/.env.cloudflare` in your password manager.

> If you set up the older nightly `pg_dump` cron job from a previous version of this guide, you can
> remove it (`crontab -e`) and delete `/var/backups/ebay-platform`.

### Troubleshooting

| Symptom                                                       | Check                                                                                                                                                                                                                         |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `postgres` unhealthy on first start                           | `POSTGRES_PASSWORD` was empty. Fill it in (§3), run `emp down -v` (**only** before any real data exists), then `emp up -d`.                                                                                                   |
| `migrate` exited non-zero                                     | `emp logs migrate`. Usually `POSTGRES_PASSWORD` changed after the volume was created.                                                                                                                                         |
| Sign-in page says "No users yet"                              | Create the first Admin (§4a).                                                                                                                                                                                                 |
| Invitation or reset link "invalid, already used, or expired"  | Links work once. Invitations last 7 days, resets 1 hour (24 hours when an Admin sends one). Send a new one from Admin → Users.                                                                                                |
| Backups page: "pg_dump is not installed"                      | The image is out of date: `emp up -d --build`.                                                                                                                                                                                |
| Backup restore: "made with a different TOKEN_ENCRYPTION_KEY"  | `deploy/.env` has a different key from the server that made the backup. Put the original key back.                                                                                                                            |
| `relay.sh`: "Missing deploy/.env.cloudflare" or an auth error | Check the Account ID and that the API token uses the "Edit Cloudflare Workers" template.                                                                                                                                      |
| eBay "Send Test Notification" fails                           | Run the `curl` from §5 step 6. The endpoint in eBay must be exactly `RELAY/ebay/account-deletion`, and the token must match `EBAY_DELETION_VERIFICATION_TOKEN`. After changing the token, re-run `./deploy/relay.sh secrets`. |
| Worker log: "relay not configured"                            | `EBAY_RELAY_URL` / `EBAY_RELAY_TOKEN` are empty in `deploy/.env`; run `emp up -d` after setting them.                                                                                                                         |
| Worker log: "Relay /notices failed: 401"                      | The relay's `RELAY_PULL_TOKEN` doesn't match `EBAY_RELAY_TOKEN`. Re-run `./deploy/relay.sh secrets`.                                                                                                                          |
| Connect eBay → browser can't reach `10.0.10.106`              | You're not on the LAN, or `APP_URL` in `apps/relay/wrangler.jsonc` is wrong.                                                                                                                                                  |
| Connect eBay → "Invalid or expired state"                     | Start from `http://10.0.10.106:8022` and finish within 10 minutes.                                                                                                                                                            |
| Connect eBay → eBay error page                                | `EBAY_RU_NAME` must be the RuName, not a URL. Its accepted URL must be `RELAY/ebay/callback`.                                                                                                                                 |
| Worker log: "eBay account not connected"                      | Expected until you click **Connect eBay**.                                                                                                                                                                                    |
| Settings: "Email is not configured"                           | Set the four `MS_GRAPH_*` / `MAIL_FROM` variables (§9b), then `emp up -d`.                                                                                                                                                    |
| Test email: "AADSTS7000215: Invalid client secret"            | `MS_GRAPH_CLIENT_SECRET` must be the secret's **Value**, not its Secret ID, and must not be expired.                                                                                                                          |
| Test email: "ErrorAccessDenied" / HTTP 403                    | Admin consent for Mail.Send is missing (§9a step 4), or an application access policy doesn't include `MAIL_FROM`.                                                                                                             |
| Test email: "ErrorInvalidUser" / HTTP 404                     | `MAIL_FROM` isn't a mailbox in your Microsoft 365 organization.                                                                                                                                                               |
| Onboarding: "eBay rejected this listing"                      | The eBay message names the problem, usually a required item specific or a category that isn't a leaf. Fix it, then **Check again**. The retry cannot create a duplicate listing.                                              |
| Onboarding: "Salsify update pending"                          | The eBay listing exists but the Salsify write-back failed (shown on the listing). It retries every 15 minutes; check that the Salsify API user can edit the eBay properties (`docs/SETUP.md` §2).                             |
| `deploy.sh`: "changed by hand"                                | Someone edited files in the checkout. `git status` shows them; `git checkout -- <file>` undoes an edit. Settings belong in `deploy/.env`, which isn't part of the checkout.                                                   |
| `deploy.sh`: "can't be updated by fast-forward"               | The server's branch has its own commits. Compare with `git log origin/<branch>..<branch>`; if they aren't needed, `git reset --hard origin/<branch>`.                                                                         |
| `deploy.sh`: "Another deploy is running"                      | Wait for it to finish. If none is running, the lock is left over from a crash: run the deploy again (the lock is released when its process ends).                                                                             |
| Port 8022 already in use                                      | `sudo ss -ltnp 'sport = :8022'`                                                                                                                                                                                               |

---

## Alternative: expose the app directly (domain on Cloudflare or a reverse proxy)

If you later put the dashboard on a public HTTPS hostname (Cloudflare Tunnel with your own domain,
or a reverse proxy), you can skip the relay:

1. Set `APP_BASE_URL` to that hostname.
2. Use `APP_BASE_URL/api/ebay/account-deletion` as the eBay endpoint and
   `APP_BASE_URL/api/ebay/callback` as the RuName's accepted URL.
3. Leave `EBAY_RELAY_URL` empty.

The app's built-in `/api/ebay/account-deletion` route verifies and processes notices directly.
