<p align="center">
  <img src="assets/banner.svg" alt="IntraNet — self-hosted workspace hub" width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/RedStarAqua/intranet?style=flat-square&color=59b79c&labelColor=1f6f5c" alt="License: AGPL-3.0"></a>
  <a href="https://github.com/RedStarAqua/intranet/tags"><img src="https://img.shields.io/github/v/tag/RedStarAqua/intranet?style=flat-square&color=59b79c&labelColor=1f6f5c" alt="Latest tag"></a>
  <img src="https://img.shields.io/badge/self--hosted-internal%20only-59b79c?style=flat-square&labelColor=1f6f5c" alt="self-hosted, internal only">
</p>

A self-hosted workspace hub for a small organisation: one door, a shell bar on every module,
one sign-in.

IntraNet is the glue layer. It does not replace your tools (a workspace app, a time tracker,
a budget app, a chat server); it puts one door in front of them, gives them a shared navigation
bar and a shared session, and stays out of the way.

The examples use `mesh.internal` as the internal domain. Swap in your own.

## Parts

| path | what it is |
|---|---|
| `server.py` | the hub: serves the hub page, the module directory, status probes, the shared-session rail, the today line and the capture inbox |
| `public/` | the hub page (`index.html`, `app.js`, `style.css`) and `shell.js` / `shell.css`, the bar that module pages include |
| `extension/` | a tiny Chromium extension: injects the same bar (and a back button) into third-party apps we do not control, and applies the palette where the app exposes CSS tokens |
| `branding/` | palette tokens, icons, `apply_element.py` (restyles Element Web), `make_assets.py` (renders the icon set and login background) |
| `deploy/` | example systemd unit and Caddyfile |
| `modules.example.json` | the module directory: copy to `modules.json` and edit |

## How it fits together

- **One door.** The hub lists every module with a live status dot. The list comes from
  `modules.json` via `/api/modules`, the same file the shell bar and the status probe read.
- **A shared bar.** `public/shell.js` is one `<script>` include. It draws the bar: back,
  brand (links to the hub), the module links, the signed-in name. `shell.css` carries the look.
- **A shared session.** `POST /api/sso/login` signs in through Huly's accounts RPC, then sets
  an `intranet_sso` cookie on your internal domain. A module's **server** calls
  `GET /api/sso/whoami` (identity) and `GET /api/sso/token` (Huly workspace token handoff)
  with that cookie plus the `X-Intranet-Server-Auth` shared secret; both refuse browsers and
  send no CORS headers. The cookie is HttpOnly, Secure, SameSite=Lax. State-changing POSTs
  are same-origin guarded: the hub's own origin for general endpoints, and the explicit
  `INTRANET_ALLOWED_ORIGINS` list for the cross-module endpoints (`/api/idea`,
  `/api/usage/event`). Cross-origin CORS mirrors the same allowlist.
- **The today line.** `GET /api/today` aggregates overdue/due APs (from the AP Log module)
  and tracked time (from SolidTime) for the signed-in person.
- **Capture inbox.** `POST /api/capture` takes a one-line note under the session; notes can be
  triaged into the AP Log with `POST /api/capture/ap`. The hub page also carries a Phase 0
  offline outbox: captures queue in IndexedDB when the hub is unreachable and flush later with
  an idempotent `op_id`. A service worker caches the hub shell so it can open offline; `/api/*`
  is never cached.

## Configure

Environment variables (all optional except the workspace):

| var | default | meaning |
|---|---|---|
| `INTRANET_HUB_PORT` | `8900` | listen port (plain HTTP, put it behind a reverse proxy) |
| `INTRANET_MODULES` | `./modules.json` | module directory file |
| `INTRANET_SSO_DOMAIN` | `mesh.internal` | cookie domain and CORS suffix |
| `INTRANET_HULY_URL` | `https://platform.mesh.internal` | Huly base URL |
| `INTRANET_HULY_ACCOUNTS` | `<HULY_URL>/_accounts/` | Huly accounts RPC endpoint |
| `INTRANET_HULY_WORKSPACE` | *(required)* | the workspace url from Huly, e.g. `your-workspace` |
| `INTRANET_APLOG` | the `ap` module's href | base URL used to triage captures |
| `INTRANET_TZ` | `Europe/Berlin` | timezone for the today line and daily usage buckets |
| `INTRANET_USAGE_DIR` | `./state/usage` | private usage state, sanitized aggregates and reports (0700) |
| `INTRANET_SSO_STATE` | `./state/sso.json` | session store |
| `INTRANET_CAPTURES` | `./state/captures.json` | capture inbox |
| `INTRANET_MATRIX_URL` | *(empty)* | Matrix homeserver base URL for notifications, e.g. `https://chat.mesh.internal` |
| `INTRANET_MATRIX_ROOM` | *(empty)* | room ID that receives notifications (capture additions) |
| `INTRANET_MATRIX_TOKEN` | *(empty)* | access token for the notification bot account |
| `INTRANET_ALLOWED_ORIGINS` | `https://intranet.<SSO_DOMAIN>` | comma-separated exact origins allowed for cross-module CORS and the `/api/idea` + `/api/usage/event` CSRF guard (e.g. `https://home.mesh.internal,https://platform.mesh.internal,…`) |
| `INTRANET_SERVER_SECRET` | *(required for whoami/token)* | shared secret module servers send as `X-Intranet-Server-Auth`; unset refuses all module-server calls |
| `INTRANET_USAGE_ANALYTICS` | `on` | set to `off` to disable `/api/usage/event` recording |
| `INTRANET_ENV_FILE` | *(empty)* | optional path to the env file; the hub refuses to start if it is group- or world-readable |

Two optional files:

- `caddy-root.crt` next to `server.py`: the internal CA the hub should trust when calling your
  modules over HTTPS (without it, the system trust store is used).
- `state/integrations.json` (chmod 600): `{"solidtime_token": "...", "solidtime_org": "...", "solidtime_member": "..."}`
  for the SolidTime numbers on the today line.

## Run

```sh
cp modules.example.json modules.json     # edit: names, descriptions, hrefs
INTRANET_HULY_WORKSPACE=your-workspace python3 server.py
```

For a permanent install see `deploy/intranet-hub.service.example` and `deploy/Caddyfile.example`.
The Caddyfile serves the hub and module hosts with Caddy's internal CA (`tls internal`); install
the root certificate (`https://<hub>/intranet-root-ca.crt` is how we serve it) on your devices
and the internal names work with no public DNS and no certificate transparency entries.

## modules.json

```json
{
  "gates": [
    {
      "id": "operations",
      "title": "Operations",
      "desc": "Your work: action points, meetings, logs",
      "icon": "/icons/gate-operations.svg",
      "categories": [
        {
          "title": "Daily",
          "items": [
            {"id": "ap", "name": "AP Log", "short": "AP", "desc": "Log and track action points",
             "href": "https://home.mesh.internal/ap/", "icon": "/icons/ap.svg"}
          ]
        }
      ]
    }
  ],
  "center": {"id": "chat", "name": "Chat", "short": "Chat", "desc": "Matrix — Element",
             "href": "https://element.mesh.internal/", "icon": "/icons/chat.svg"}
}
```

The hub is a triangle: three gates (array order is the position on screen: top,
bottom-left, bottom-right) around a centre node (Chat). `/` draws the gates screen;
`/gate/<id>` is one gate's page, its categories as groups of tiles. An item without
`href` (or with `"status": "planned"`) renders as a dashed, non-clickable card. The
shell bar flattens gates → categories into one run of links per gate, then the centre node.

The `id`s `ap` and `time` are special: the today line and capture triage read their `href`s.

## The shell bar on your own modules

```html
<script src="https://intranet.mesh.internal/shell.js" defer></script>
```

`shell.js` fetches `/api/modules` and `/api/sso/me` from the hub (CORS and the cross-module
CSRF guard only allow the exact origins listed in `INTRANET_ALLOWED_ORIGINS`), inserts the
bar and marks the page with `data-ib-host="<host>"` so the CSS can fix layout per app.

### Avatars

The signed-in name in the bar carries an avatar — a coloured initials circle. Module pages
get the same circle from `window.ibAvatar(name[, size])`, which returns an HTML string
(`size`: `'sm'` 14px, `'lg'` 24px; default 18px). The colour is a hash of the first name,
so the same person gets the same colour on every page; initials come from the first and
last word of the name (`"van Vlieland,Amara"` is read as `"Amara van Vlieland"` → `AV`).
The form is a circle: a photo replaces the colour when one arrives.

## The extension

`extension/` is an unpacked Manifest V3 Chromium extension. The checked-in sources carry
`__HUB_HOST__` / `__HUB_DOMAIN__` placeholders; build a concrete copy with your own names and
load it into a dedicated Chromium profile:

```sh
sh extension/build.sh intranet.example.org example.org   # default outdir ~/.local/share/intranet-bar-ext

sh
chromium --app=https://intranet.mesh.internal/ \
  --load-extension="$HOME/.local/share/intranet-bar-ext" \
  --user-data-dir="$HOME/.config/chromium-intranet"
```

What it does on third-party hosts: adds a fixed 34px bar (back button works as a history
step-back, hidden when there is no history), tightens `100vh` layout shells by the bar height,
and repaints a few app tokens (Huly, Headplane/SolidTime, Element) to the IntraNet palette.

## API

| method | path | auth | what |
|---|---|---|---|
| GET | `/api/modules` | none | the module directory as JSON |
| GET | `/api/status` | none | reachability probe per module id (cached 20s) |
| GET | `/api/today` | session | overdue/due APs, tracked time, capture count |
| POST | `/api/sso/login` | none | `{email, password, code?}` → sets the cookie |
| POST | `/api/sso/logout` | session | clears the cookie |
| POST | `/api/red-button` | session (optional) | emergency: one Matrix alert, `Clear-Site-Data` for the hub origin, session ended; page at `/red-button` |
| GET | `/api/sso/me` | session | `{email, name, role}` |
| GET | `/api/sso/whoami` | session + server secret | `{email, account, role, name}`; module servers only (`X-Intranet-Server-Auth`, no CORS, never a token) |
| GET | `/api/sso/token` | session + server secret | `{token}` — the Huly workspace token handoff; module servers only (no CORS) |
| GET | `/api/capture` | session | your captures |
| POST | `/api/idea` | session | file a module-level idea (`{where, what}`) as a Huly Platform Issue |
| POST | `/api/usage/event` | session | record one sanitized usage event (`module`, `action`, `outcome`, `duration_bucket`); no free text |
| GET | `/api/usage/reports` | session | list local daily/weekly usage reports |
| GET | `/api/usage/report?path=daily/YYYY-MM-DD.md` | session | read one sanitized usage report |
| POST | `/api/capture` | session | add one (`text`; optional `op_id` for idempotent outbox retries, `client_at` epoch) |
| POST | `/api/capture/delete` | session | remove one of yours |
| POST | `/api/capture/ap` | session | triage a capture into the AP Log |

## Red Button (emergency shortcut)

`/red-button` is a standalone page meant to be added to a phone or desktop home screen (own
manifest `/red-button.webmanifest`; the main manifest also lists it as a shortcut). Hold the
button for 2.5 seconds, confirm, and the hub:

- posts one alert to the Matrix notification room (`INTRANET_MATRIX_*`),
- answers with `Clear-Site-Data: "cache", "storage", "cookies"` so the browser drops this origin's
  cache, storage and cookies,
- ends the session (the SSO cookie is expired server-side as well), and
- the page clears Cache Storage, localStorage/sessionStorage, IndexedDB and service workers itself.

The button lives on the hub origin, not on its own subdomain: `Clear-Site-Data` only covers the
origin that sends it, so a separate host could not clear the hub's data. Scope of v1: this browser's
hub-origin data only. Other module subdomains, other devices and the tailnet node are untouched.

## Usage reports (mechanical layer)

`POST /api/usage/event` accepts only a tiny allowlisted event contract: module slug, action class
(`module_open`, `module_dwell`, `feature_used`, `flow_completed`, `error`), outcome (`ok`, `error`,
`abort`), a coarse duration bucket, local hour and a daily-rotating HMAC pseudonym derived from the
session email. It never stores notes, titles, names, emails, search text or raw user IDs.
`shell.js` (and the extension bar) emit `module_open` and one coarse `module_dwell` per page visit.

**Privacy note.** The events are pseudonymous: the only identifier is 16 hex characters of an
HMAC over `day|email`, keyed by a per-install secret in `state/usage/.hmac-key` (mode 0600).
Because the key input changes daily, the identifier cannot be correlated across days. Raw
events are kept for 30 days and then pruned by the local rollup; the rollup drops the
pseudonym and applies per-module k-anonymity (default k=3) before aggregated reports are kept.
Purpose: to see which modules are actually used and where flows stall. Set
`INTRANET_USAGE_ANALYTICS=off` to disable event recording entirely.

The nightly local rollup + dream and the weekly DeepSeek dossier live in the private deployment repo
(`modules/usage-analytics/`), not in this public repo. They write sanitized reports under
`state/usage/reports/`, readable at `/usage.html` (tile **Usage Reports**) through the authenticated
endpoints above.

## License

AGPL-3.0-or-later. See `LICENSE`.

Banner and social preview art live in `assets/`, rendered by `branding/make_github_assets.py`.

## Local pre-commit hook

Tracked at `.githooks/pre-commit`; activate once per clone with `git config core.hooksPath .githooks`.
It refuses staged secret-looking filenames and runs `gitleaks protect --staged` when gitleaks is installed.

