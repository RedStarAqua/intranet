#!/usr/bin/env python3
"""IntraNet Hub — the one door (static page, /api/status, shared-session SSO).

Serves ./public, /api/status (module reachability dots) and the shared-session
rail: /api/sso/login, /api/sso/logout, /api/sso/me, /api/sso/whoami.

The session cookie `intranet_sso` is scoped to Domain=mesh.internal so every
module host reads it. Huly is the IdP: the cookie maps to a server-side session
holding the Huly workspace token for the signed-in person; module UIs call
whoami with the cookie to accept the session, then fall back to own login.
"""
import hashlib
import hmac
import json
import os
import queue
import re
import secrets
import ssl
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError
from urllib.parse import parse_qs, quote, urlsplit
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

HERE = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(HERE, "public")
CA = os.path.join(HERE, "caddy-root.crt")
PORT = int(os.environ.get("INTRANET_HUB_PORT", "8900"))
MODULES_FILE = os.environ.get("INTRANET_MODULES", os.path.join(HERE, "modules.json"))
INTEGRATIONS = os.path.join(HERE, "state", "integrations.json")
TZ = ZoneInfo(os.environ.get("INTRANET_TZ", "Europe/Berlin"))
CAPTURES_FILE = os.environ.get("INTRANET_CAPTURES", os.path.join(HERE, "state", "captures.json"))
APLOG_BASE = os.environ.get("INTRANET_APLOG", "")
MATRIX_URL = os.environ.get("INTRANET_MATRIX_URL", "").rstrip("/")
MATRIX_ROOM = os.environ.get("INTRANET_MATRIX_ROOM", "")
MATRIX_TOKEN = os.environ.get("INTRANET_MATRIX_TOKEN", "")

# --- usage analytics (mechanical, zero-token layer) ---------------------------
# Sanitized event contract only: module/action class/outcome/duration bucket.
# No notes, titles, names, emails, search text or raw user IDs are stored.
USAGE_DIR = os.environ.get("INTRANET_USAGE_DIR", os.path.join(HERE, "state", "usage"))
USAGE_ACTION_CLASSES = ("module_open", "module_dwell", "feature_used", "flow_completed", "error")
USAGE_OUTCOMES = ("ok", "error", "abort")
USAGE_BUCKETS = ("none", "lt30s", "30s_2m", "2m_10m", "gt10m")
_USAGE_MODULE_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,39}$")
_USAGE_REPORT_RE = re.compile(r"^(daily|weekly)/[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.md$")
_usage_lock = threading.Lock()

# --- shared session (rail 3) -------------------------------------------------
SSO_COOKIE = "intranet_sso"
SSO_DOMAIN = os.environ.get("INTRANET_SSO_DOMAIN", "mesh.internal")
# Exact-match origin allowlist for cross-module hub calls (CORS + CSRF guard).
# The module pages live on sibling hosts (home/library/platform/time/budget/element/admin),
# so they are enumerated explicitly instead of trusting every *.mesh.internal subdomain.
ALLOWED_ORIGINS = {
    o.strip().rstrip("/")
    for o in os.environ.get("INTRANET_ALLOWED_ORIGINS", "").split(",")
    if o.strip()
} or {"https://intranet." + SSO_DOMAIN}
# Shared secret for module-server -> hub calls (whoami / token handoff). Never sent to browsers.
SERVER_AUTH_SECRET = os.environ.get("INTRANET_SERVER_SECRET", "")
USAGE_ENABLED = os.environ.get("INTRANET_USAGE_ANALYTICS", "on").strip().lower() not in ("0", "off", "false", "no")
SSO_TTL = 14 * 24 * 3600
SSO_STATE = os.environ.get("INTRANET_SSO_STATE", os.path.join(HERE, "state", "sso.json"))
HULY_URL = os.environ.get("INTRANET_HULY_URL", "https://platform.mesh.internal")
HULY_ACCOUNTS = os.environ.get("INTRANET_HULY_ACCOUNTS", HULY_URL.rstrip("/") + "/_accounts/")
HULY_WORKSPACE = os.environ.get("INTRANET_HULY_WORKSPACE", "")

_sso_lock = threading.Lock()

# Refuse to start when the environment file (INTRANET_ENV_FILE) is group- or world-readable:
# it carries the Huly workspace secret, the Matrix bot token and the module-server secret.
_ENV_FILE = os.environ.get("INTRANET_ENV_FILE", "")
if _ENV_FILE and os.path.exists(_ENV_FILE):
    try:
        if os.stat(_ENV_FILE).st_mode & 0o077:
            raise SystemExit("intranet-hub: refusing to start: %s is group/world accessible" % _ENV_FILE)
    except OSError:
        pass


def _ensure_parent(path):
    """Create a state file's parent directory (also safe for relative filenames)."""
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)


def _usage_hmac_key():
    """Per-install HMAC key for daily-rotating pseudonyms (never leaves state/)."""
    os.makedirs(USAGE_DIR, mode=0o700, exist_ok=True)
    path = os.path.join(USAGE_DIR, ".hmac-key")
    try:
        with open(path, "r", encoding="utf-8") as f:
            key = f.read().strip()
        if key:
            return key.encode("utf-8")
    except FileNotFoundError:
        pass
    key = secrets.token_hex(32)
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        with open(path, "r", encoding="utf-8") as f:
            return f.read().strip().encode("utf-8")
    try:
        os.write(fd, key.encode("utf-8"))
    finally:
        os.close(fd)
    return key.encode("utf-8")


def iter_modules(data):
    """Every module in modules.json: gate -> category -> items, plus the centre node."""
    for gate in data.get("gates", []) or []:
        for cat in gate.get("categories", []) or []:
            for item in cat.get("items", []) or []:
                if isinstance(item, dict):
                    yield item
    center = data.get("center")
    if isinstance(center, dict):
        yield center


def _usage_module_allowlist():
    """Known module ids from modules.json (+ host fallbacks); None if unreadable."""
    try:
        with open(MODULES_FILE, encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        return None
    ids = set()
    for item in iter_modules(data):
        raw = str(item.get("id") or "").strip().lower()
        slug = re.sub(r"[^a-z0-9_-]+", "-", raw).strip("-_")[:40]
        if slug:
            ids.add(slug)
        href = str(item.get("href") or "")
        host = urlsplit(href).hostname or ""
        if host:
            ids.add(host.split(".")[0])
    if not ids:
        return None
    ids.update({"hub", "intranet", "usage"})
    return ids


def record_usage_event(body, email):
    """Validate and append one sanitized event. Returns nothing; raises ValueError."""
    raw_module = str(body.get("module") or "").strip().lower()
    module = re.sub(r"[^a-z0-9_-]+", "-", raw_module).strip("-_")[:40]
    if not module or not _USAGE_MODULE_RE.match(module):
        raise ValueError("invalid module")
    allowed = _usage_module_allowlist()
    if allowed is not None and module not in allowed:
        raise ValueError("unknown module")
    action = str(body.get("action") or "").strip()
    if action not in USAGE_ACTION_CLASSES:
        raise ValueError("invalid action")
    outcome = str(body.get("outcome") or "ok").strip()
    if outcome not in USAGE_OUTCOMES:
        raise ValueError("invalid outcome")
    bucket = str(body.get("duration_bucket") or "none").strip()
    if bucket not in USAGE_BUCKETS:
        raise ValueError("invalid duration_bucket")
    now = datetime.now(TZ)
    day = now.strftime("%Y-%m-%d")
    with _usage_lock:
        key = _usage_hmac_key()
        uid = hmac.new(key, (day + "|" + str(email or "")).encode("utf-8"), hashlib.sha256).hexdigest()[:16]
        rec = {"d": day, "h": now.hour, "m": module, "a": action, "o": outcome, "b": bucket, "u": uid}
        events_dir = os.path.join(USAGE_DIR, "events")
        os.makedirs(events_dir, mode=0o700, exist_ok=True)
        path = os.path.join(events_dir, day + ".jsonl")
        line = (json.dumps(rec, separators=(",", ":"), sort_keys=True) + "\n").encode("utf-8")
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        try:
            os.write(fd, line)
        finally:
            os.close(fd)


def _usage_reports_base():
    return os.path.realpath(os.path.join(USAGE_DIR, "reports"))


def list_usage_reports():
    out = {"daily": [], "weekly": []}
    base = _usage_reports_base()
    for kind in ("daily", "weekly"):
        d = os.path.join(base, kind)
        try:
            names = sorted(os.listdir(d), reverse=True)
        except OSError:
            continue
        for name in names:
            if not name.endswith(".md") or not re.match(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.md$", name):
                continue
            p = os.path.realpath(os.path.join(d, name))
            if not p.startswith(d + os.sep):
                continue
            try:
                st = os.stat(p)
                with open(p, "r", encoding="utf-8", errors="replace") as f:
                    first = f.readline().strip()
                title = first[2:].strip() if first.startswith("# ") else name[:-3]
                out[kind].append({"kind": kind, "name": name, "title": title[:200], "date": name[:-3], "size": st.st_size})
            except OSError:
                continue
            if len(out[kind]) >= 100:
                break
    return out


def read_usage_report(path):
    if not _USAGE_REPORT_RE.match(path or ""):
        raise ValueError("invalid report path")
    base = _usage_reports_base()
    p = os.path.realpath(os.path.join(base, path))
    if not p.startswith(base + os.sep):
        raise ValueError("invalid report path")
    with open(p, "r", encoding="utf-8", errors="replace") as f:
        data = f.read(400001)
    if len(data) > 400000:
        data = data[:400000] + "\n\n[truncated]\n"
    return data


def _load_sessions():
    try:
        with open(SSO_STATE) as f:
            data = json.load(f)
    except Exception:
        return {}
    now = time.time()
    return {k: v for k, v in data.items() if isinstance(v, dict) and v.get("expires", 0) > now}


_sessions = _load_sessions()


def _save_sessions():
    _ensure_parent(SSO_STATE)
    tmp = SSO_STATE + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(_sessions, f)
    os.replace(tmp, SSO_STATE)


class HulyError(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


HULY_CTX = ssl.create_default_context()
try:
    if os.path.exists(CA):
        HULY_CTX.load_verify_locations(cafile=CA)
except Exception:
    pass


def matrix_notify(text):
    """Post a message to the Matrix notification room (no-op when not configured)."""
    if not (MATRIX_URL and MATRIX_ROOM and MATRIX_TOKEN and text):
        return False
    txn = secrets.token_hex(12)
    url = "%s/_matrix/client/v3/rooms/%s/send/m.room.message/%s" % (
        MATRIX_URL, quote(MATRIX_ROOM, safe=""), txn)
    body = json.dumps({"msgtype": "m.text", "body": text}).encode()
    req = Request(url, data=body, method="PUT", headers={
        "Authorization": "Bearer " + MATRIX_TOKEN,
        "Content-Type": "application/json",
    })
    try:
        ctx = HULY_CTX if MATRIX_URL.startswith("https://") else None
        with urlopen(req, timeout=4, context=ctx) as r:  # nosec B310  # nosemgrep (operator-configured internal URL)
            return r.status == 200
    except Exception:
        return False


_notify_q = queue.Queue(maxsize=64)
_notify_worker_lock = threading.Lock()
_notify_worker_started = False


def _notify_worker():
    while True:
        text = _notify_q.get()
        try:
            matrix_notify(text)
        except Exception:
            pass
        finally:
            _notify_q.task_done()


def matrix_notify_async(text):
    """Queue a Matrix notification for the single bounded worker (drop when full)."""
    global _notify_worker_started
    if not (MATRIX_URL and MATRIX_ROOM and MATRIX_TOKEN and text):
        return False
    with _notify_worker_lock:
        if not _notify_worker_started:
            threading.Thread(target=_notify_worker, name="matrix-notify", daemon=True).start()
            _notify_worker_started = True
    try:
        _notify_q.put_nowait(text)
    except queue.Full:
        return False
    return True


def huly_rpc(method, params, token=None):
    body = json.dumps({"id": 1, "method": method, "params": params}).encode()
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    req = Request(HULY_ACCOUNTS, data=body, headers=headers)
    try:
        with urlopen(req, timeout=20, context=HULY_CTX) as r:  # nosec B310  # nosemgrep (operator-configured internal URL)
            data = json.loads(r.read().decode())
    except HTTPError as e:
        raise HulyError("http:%s" % e.code)
    except Exception as e:
        raise HulyError("unreachable: %s" % type(e).__name__)
    if data.get("error"):
        raise HulyError(data["error"].get("code", "unknown"))
    return data.get("result")


def huly_login(email, password, code=None):
    if not HULY_WORKSPACE:
        raise HulyError("not_configured: set INTRANET_HULY_WORKSPACE")
    li = huly_rpc("login", {"email": email, "password": password})
    if li.get("tfaRequired"):
        if not code:
            return {"tfaRequired": True}
        li = huly_rpc("verify2fa", {"code": code}, token=li.get("token"))
    ws = huly_rpc(
        "selectWorkspace",
        {"workspaceUrl": HULY_WORKSPACE, "kind": "external", "externalRegions": []},
        token=li.get("token"),
    )
    return {
        "email": email,
        "name": li.get("name") or ws.get("name") or "",
        "account": ws.get("account") or li.get("account") or "",
        "token": ws.get("token") or "",
        "role": ws.get("role") or "",
    }


# --- service reachability ----------------------------------------------------

def _load_modules():
    try:
        with open(MODULES_FILE) as f:
            return json.load(f)
    except Exception:
        return {"gates": []}


MODULES = _load_modules()
# id -> href, straight from modules.json: the same file the tiles and the shell bar read
SERVICES = {
    m["id"]: m["href"]
    for m in iter_modules(MODULES)
    if m.get("id") and m.get("href")
}
if not APLOG_BASE:
    APLOG_BASE = SERVICES.get("ap", "").rstrip("/")
# Idea button: the module-level POST /api/idea creates a Platform Issue through the courses
# module (which already holds the Huly Platform Issue schema lookup and the user's session).
IDEA_API = os.environ.get("INTRANET_IDEA_API", "")
if not IDEA_API and SERVICES.get("courses"):
    IDEA_API = SERVICES["courses"].rstrip("/") + "/api/idea"
# Idea attachments: at most 3 files, 4 MB each, 8 MB total (raw bytes). Base64
# inflates the JSON body by ~4/3, so the HTTP body cap leaves some headroom.
IDEA_MAX_FILES = 3
IDEA_MAX_FILE_BYTES = 4 * 1024 * 1024
IDEA_MAX_TOTAL_BYTES = 8 * 1024 * 1024
IDEA_MAX_BODY = 12 * 1024 * 1024
IDEA_ATTACH_TOO_BIG = "Attachments are too large — attach at most 3 files, 4 MB each (8 MB total)."

CTX = ssl.create_default_context()
try:
    if os.path.exists(CA):
        CTX.load_verify_locations(cafile=CA)
except Exception:
    pass
CACHE_TTL = 20
_cache = {"at": 0.0, "data": None}


def probe(url):
    try:
        req = Request(url, headers={"User-Agent": "intranet-hub-status/1"})
        with urlopen(req, timeout=4, context=CTX) as r:  # nosec B310  # nosemgrep (operator-configured internal URL)
            return r.status < 500
    except HTTPError as e:
        return e.code < 500
    except Exception:
        return False


_status_lock = threading.Lock()


def status():
    now = time.time()
    if _cache["data"] is not None and now - _cache["at"] < CACHE_TTL:
        return _cache["data"]
    with _status_lock:
        now = time.time()
        if _cache["data"] is not None and now - _cache["at"] < CACHE_TTL:
            return _cache["data"]
        with ThreadPoolExecutor(max_workers=8) as ex:
            result = dict(zip(SERVICES, ex.map(probe, SERVICES.values())))
        data = {"checked": int(now), "services": result}
        _cache.update(at=now, data=data)
        return data


def fmt_dur(secs):
    secs = int(secs or 0)
    h, m = divmod(secs // 60, 60)
    return ("%dh %02dm" % (h, m)) if h else ("%dm" % m)


def clean_idea_attachments(raw):
    """Validate the browser-shaped attachment list; return (clean, error)."""
    if raw is None:
        return [], None
    if not isinstance(raw, list):
        return None, "Attachments are malformed."
    if len(raw) > IDEA_MAX_FILES:
        return None, "Attach at most 3 files."
    out = []
    total = 0
    for a in raw:
        if not isinstance(a, dict):
            return None, "Attachments are malformed."
        name = " ".join(str(a.get("name") or "file").split())[:180] or "file"
        mime = " ".join(str(a.get("type") or "application/octet-stream").split())[:120] or "application/octet-stream"
        data = a.get("data")
        if not isinstance(data, str) or not data.strip():
            return None, "%s is empty or unreadable." % name
        data = "".join(data.split())
        size = (len(data) * 3) // 4 - data.count("=")
        if size <= 0:
            return None, "%s is empty or unreadable." % name
        if size > IDEA_MAX_FILE_BYTES:
            return None, "%s is larger than 4 MB." % name
        total += size
        if total > IDEA_MAX_TOTAL_BYTES:
            return None, "Attachments total more than 8 MB."
        try:
            last_modified = int(a.get("lastModified") or 0)
        except (TypeError, ValueError):
            last_modified = 0
        out.append({"name": name, "type": mime, "data": data, "lastModified": last_modified})
    return out, None


def _get_json(url, headers=None, timeout=8):
    req = Request(url, headers=headers or {})
    with urlopen(req, timeout=timeout, context=CTX) as r:  # nosec B310  # nosemgrep (operator-configured internal URL)
        return json.loads(r.read().decode())


def _integrations():
    try:
        with open(INTEGRATIONS) as f:
            return json.load(f)
    except Exception:
        return {}


def today_data(sid):
    """Rail 4 — the today line: live numbers from the modules, under the shared session."""
    now = datetime.now(TZ)
    now_ms = int(time.time() * 1000)
    start_utc = (
        now.replace(hour=0, minute=0, second=0, microsecond=0)
        .astimezone(timezone.utc)
        .strftime("%Y-%m-%dT%H:%M:%SZ")
    )
    out = {"signedIn": True, "date": now.strftime("%Y-%m-%d"), "now": now_ms}

    # AP Log — open APs overdue / due today (same rule as the AP Log UI: dueDate < now = overdue)
    try:
        st = _get_json(
            SERVICES.get("ap", "") + "api/state",
            {"Cookie": "%s=%s" % (SSO_COOKIE, sid), "Accept": "application/json"},
            timeout=12,
        )
        overdue = due_today = open_ = 0
        for i in st.get("issues") or []:
            if i.get("isDone"):
                continue
            open_ += 1
            due = i.get("dueDate")
            if not due:
                continue
            if due < now_ms:
                overdue += 1
            elif datetime.fromtimestamp(due / 1000, TZ).date() == now.date():
                due_today += 1
        out["ap"] = {
            "overdue": overdue,
            "dueToday": due_today,
            "open": open_,
            "projects": [
                {"id": p.get("identifier"), "name": p.get("name")}
                for p in (st.get("projects") or [])
                if p.get("identifier") and not p.get("private")
            ],
        }
    except Exception as e:
        out["ap"] = None
        out["apError"] = type(e).__name__

    # SolidTime — seconds tracked today + the running entry (read-only API token in state/integrations.json)
    integ = _integrations()
    tok = integ.get("solidtime_token")
    org = integ.get("solidtime_org")
    mem = integ.get("solidtime_member")
    if tok and org:
        h = {"Authorization": "Bearer " + tok, "Accept": "application/json"}
        base = SERVICES.get("time", "") + "api/v1"
        try:
            url = "%s/organizations/%s/time-entries?start=%s" % (base, org, quote(start_utc))
            if mem:
                url += "&member_id=" + quote(mem)
            data = _get_json(url, h, timeout=12)
            secs = 0
            for e in data.get("data") or []:
                if e.get("type") == "break":
                    continue
                secs += int(e.get("duration") or 0)
            out["time"] = {"seconds": secs, "label": fmt_dur(secs), "active": None}
            try:
                a = _get_json(base + "/users/me/time-entries/active", h, timeout=8)
                te = a.get("data") if isinstance(a.get("data"), dict) else a
                out["time"]["active"] = {
                    "description": (te or {}).get("description") or "",
                    "start": (te or {}).get("start"),
                }
            except Exception:
                pass
        except Exception as e:
            out["time"] = None
            out["timeError"] = type(e).__name__
    else:
        out["time"] = None
    return out

# --- insights (v0: You / Commissions / Org) ----------------------------------

def _weeks_back(now, n=8):
    """Monday dates of the last n ISO weeks, oldest first (current week last)."""
    d = now.date()
    monday = d - timedelta(days=d.weekday())
    return [monday - timedelta(days=7 * (n - 1 - i)) for i in range(n)]


def insights_data(sid, s):
    """Small honest numbers: your work, commissions, org (read-only, session-scoped)."""
    now = datetime.now(TZ)
    now_ms = int(time.time() * 1000)
    month_start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    month_start_ms = int(month_start.timestamp() * 1000)
    month_start_utc = month_start.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    out = {"signedIn": True, "date": now.strftime("%Y-%m-%d")}
    cookie = {"Cookie": "%s=%s" % (SSO_COOKIE, sid), "Accept": "application/json"}

    # AP Log state under this session
    try:
        ap = _get_json(SERVICES.get("ap", "") + "api/state", cookie, timeout=15)
    except Exception:
        ap = None
    issues = (ap or {}).get("issues") or []
    me = (ap or {}).get("me") or {}
    projects = (ap or {}).get("projects") or []

    def is_overdue(i):
        return (not i.get("isDone")) and bool(i.get("dueDate")) and i["dueDate"] < now_ms

    # Organogram: commissions and people
    try:
        organo = _get_json(SERVICES.get("organogram", "") + "api/state", cookie, timeout=15)
    except Exception:
        organo = None
    frames = (organo or {}).get("frames") or []
    if not frames:
        frames = [{"code": p.get("identifier"), "short": p.get("name"), "members": []} for p in projects]

    # SolidTime: entries this month (org-wide read; the token lives in state/integrations.json)
    time_ok = False
    my_seconds = None
    org_seconds = None
    by_comm_seconds = {}
    integ = _integrations()
    st_tok = integ.get("solidtime_token")
    st_org = integ.get("solidtime_org")
    if st_tok and st_org:
        h = dict(cookie)
        h["Authorization"] = "Bearer " + st_tok
        base = SERVICES.get("time", "") + "api/v1"
        try:
            members = _get_json("%s/organizations/%s/members" % (base, st_org), h, timeout=12).get("data") or []
            entries = _get_json(
                "%s/organizations/%s/time-entries?start=%s" % (base, st_org, quote(month_start_utc)), h, timeout=15
            ).get("data") or []
            projs = _get_json("%s/organizations/%s/projects" % (base, st_org), h, timeout=12).get("data") or []
            pcode = {}
            for p in projs:
                m = re.match(r"^\[([A-Z]{2,6})\]", p.get("name") or "")
                if m:
                    pcode[p.get("id")] = m.group(1)
            email = (s.get("email") or "").lower()
            my_uid = next((m.get("user_id") for m in members
                           if (m.get("email") or "").lower() == email), None)
            my_seconds = 0
            org_seconds = 0
            for e in entries:
                if e.get("type") == "break":
                    continue
                dur = int(e.get("duration") or 0)
                org_seconds += dur
                if my_uid and e.get("user_id") == my_uid:
                    my_seconds += dur
                code = pcode.get(e.get("project_id"))
                if code:
                    by_comm_seconds[code] = by_comm_seconds.get(code, 0) + dur
            time_ok = True
        except Exception:
            my_seconds = None
            org_seconds = None
            by_comm_seconds = {}

    # You — assigned to me
    mine_open = [i for i in issues if i.get("assignedToMe") and not i.get("isDone")]
    mine_done = [i for i in issues if i.get("assignedToMe") and i.get("isDone")]
    you = {
        "name": me.get("name") or s.get("name") or "",
        "open": len(mine_open),
        "overdue": sum(1 for i in mine_open if is_overdue(i)),
        "done": len(mine_done),
        "doneThisMonth": sum(1 for i in mine_done if (i.get("modifiedOn") or 0) >= month_start_ms),
        "captures": sum(1 for i in capture_list(s.get("email")) if i.get("status") == "new"),
        "commissions": me.get("commissions") or [],
        "seconds": my_seconds,
    }

    # Commissions — AP counts by project code; members/coordinator from the organogram
    counts = {}
    for i in issues:
        c = counts.setdefault(i.get("project") or "", {"open": 0, "done": 0, "overdue": 0})
        if i.get("isDone"):
            c["done"] += 1
        else:
            c["open"] += 1
            if is_overdue(i):
                c["overdue"] += 1
    my_name = (me.get("name") or s.get("name") or "").strip().lower()
    comms = []
    my_teams = []
    for f in frames:
        code = f.get("code") or ""
        c = counts.get(code, {"open": 0, "done": 0, "overdue": 0})
        coord = f.get("coordinator")
        team = f.get("spaceMembers") or f.get("members") or []
        if my_name and any(str(n).strip().lower() == my_name for n in team):
            my_teams.append(code)
        comms.append({
            "code": code,
            "name": f.get("short") or code,
            "members": len(f.get("members") or []),
            "team": team,
            "coordinator": (coord or {}).get("name") if isinstance(coord, dict) else None,
            "open": c["open"], "done": c["done"], "overdue": c["overdue"],
            "seconds": by_comm_seconds.get(code, 0) if time_ok else None,
        })
    comms.sort(key=lambda x: (-x["open"], x["code"]))
    you["teams"] = my_teams

    # Org — the whole picture plus a small weekly completion sparkline
    weeks = _weeks_back(now, 8)
    bucket = {w: 0 for w in weeks}
    for i in issues:
        if not i.get("isDone") or not i.get("modifiedOn"):
            continue
        d = datetime.fromtimestamp(i["modifiedOn"] / 1000, TZ).date()
        monday = d - timedelta(days=d.weekday())
        if monday in bucket:
            bucket[monday] += 1
    persons = (organo or {}).get("persons") or []
    offices = (organo or {}).get("offices") or []
    out["you"] = you
    out["commissions"] = comms
    out["org"] = {
        "people": len(persons),
        "commissions": len(frames),
        "officesTotal": len(offices),
        "officesHeld": sum(1 for o in offices if o.get("holderId")),
        "open": sum(1 for i in issues if not i.get("isDone")),
        "done": sum(1 for i in issues if i.get("isDone")),
        "overdue": sum(1 for i in issues if is_overdue(i)),
        "doneThisMonth": sum(1 for i in issues if i.get("isDone") and (i.get("modifiedOn") or 0) >= month_start_ms),
        "weeks": [{"label": w.strftime("%d %b"), "n": bucket[w]} for w in weeks],
        "seconds": org_seconds,
    }
    out["timeOk"] = time_ok
    return out


_cap_lock = threading.Lock()
CAPTURE_TOTAL_MAX = 2000
CAPTURE_PER_USER_MAX = 200
CAPTURE_RETENTION_DAYS = 180


def _prune_captures(items, now):
    """Drop expired captures and cap the total (newest kept)."""
    cutoff = now - CAPTURE_RETENTION_DAYS * 86400
    items = [i for i in items if isinstance(i, dict) and i.get("at", 0) >= cutoff]
    if len(items) > CAPTURE_TOTAL_MAX:
        items = sorted(items, key=lambda i: i.get("at", 0), reverse=True)[:CAPTURE_TOTAL_MAX]
    return items


def _load_captures():
    try:
        with open(CAPTURES_FILE) as f:
            return json.load(f)
    except Exception:
        return {"items": []}


def _save_captures(data):
    _ensure_parent(CAPTURES_FILE)
    tmp = CAPTURES_FILE + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(data, f)
    os.replace(tmp, CAPTURES_FILE)


def capture_list(email):
    with _cap_lock:
        items = _load_captures().get("items", [])
    out = [i for i in items if isinstance(i, dict) and i.get("by") == email]
    out.sort(key=lambda i: i.get("at", 0), reverse=True)
    return out


def _post_json(url, obj, headers=None, timeout=15):
    data = json.dumps(obj).encode()
    h = {"Content-Type": "application/json", "Accept": "application/json"}
    h.update(headers or {})
    req = Request(url, data=data, headers=h)
    with urlopen(req, timeout=timeout, context=CTX) as r:  # nosec B310  # nosemgrep (operator-configured internal URL)
        return json.loads(r.read().decode())


_triaging = set()  # capture ids in flight to the AP Log (guarded by _cap_lock)


def capture_to_ap(sid, email, cid, project):
    """Triage one capture into an AP: POST the AP Log's own /api/create as the signed-in user.

    Check-and-claim happens under _cap_lock, so two concurrent triage requests for the
    same capture cannot both reach the AP Log (one creates it, the other gets refused).
    """
    with _cap_lock:
        data = _load_captures()
        item = next((i for i in data.get("items", []) if i.get("id") == cid and i.get("by") == email), None)
        if not item:
            return None, "capture not found"
        if item.get("status") != "new":
            return None, "already triaged"
        if cid in _triaging:
            return None, "triage already in progress"
        project = str(project or "").strip().upper()
        if not project:
            return None, "pick a project"
        _triaging.add(cid)
        title = (item.get("text") or "").strip().splitlines()[0][:200]
        text = item.get("text") or ""
    body = {"title": title, "project": project, "text": text}
    try:
        res = _post_json(APLOG_BASE + "/api/create", body, {"Cookie": "%s=%s" % (SSO_COOKIE, sid)}, timeout=30)
    except HTTPError as e:
        with _cap_lock:
            _triaging.discard(cid)
        msg = ""
        try:
            msg = json.loads(e.read().decode()).get("error") or ""
        except Exception:
            pass
        return None, msg or ("AP Log error %s" % e.code)
    except Exception as e:
        with _cap_lock:
            _triaging.discard(cid)
        return None, "AP Log unreachable (%s)" % type(e).__name__
    issue = (res or {}).get("issue") or {}
    ident = issue.get("identifier") or ""
    with _cap_lock:
        _triaging.discard(cid)
        data = _load_captures()
        for i in data.get("items", []):
            if i.get("id") == cid:
                i["status"] = "triaged"
                i["identifier"] = ident
                i["project"] = project
                i["triagedAt"] = int(time.time())
        _save_captures(data)
    return {"identifier": ident, "title": issue.get("title") or title}, None


def _cookie(req, name):
    raw = req.headers.get("Cookie", "")
    for part in raw.split(";"):
        if "=" not in part:
            continue
        k, v = part.split("=", 1)
        if k.strip() == name:
            return v.strip()
    return None


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=WEB, **kw)

    def _cors(self):
        """Exact-match CORS: only origins listed in INTRANET_ALLOWED_ORIGINS get ACAO.

        Module pages call /api/sso/me, /api/usage/event and /api/idea cross-origin, so their
        hosts are enumerated explicitly instead of trusting any *.mesh.internal subdomain."""
        origin = (self.headers.get("Origin") or "").strip().rstrip("/")
        if origin not in ALLOWED_ORIGINS:
            return {}
        # The value comes from the configured allowlist, not from the request; still strip
        # newlines inline so static analysers (py/http-response-splitting) see the guard.
        return {
            "Access-Control-Allow-Origin": origin.replace("\r", "").replace("\n", ""),
            "Access-Control-Allow-Credentials": "true",
            "Vary": "Origin",
        }

    def end_headers(self):
        """CORS on every response (static files too) so cross-origin module pages can fetch
        shell.css/js from the hub. Static files revalidate every time: the hub ships no
        fingerprinted URLs, and a stale cached app.js against a fresh modules.json showed
        "No module matches that" (Lyra, 2026-12-28)."""
        if not getattr(self, "_cachectl_sent", False):
            self.send_header("Cache-Control", "no-cache")
        if not getattr(self, "_cors_sent", False):
            c = self._cors()
            if c:
                self.send_header("Access-Control-Allow-Origin", c["Access-Control-Allow-Origin"])
                self.send_header("Vary", "Origin")
                if c.get("Access-Control-Allow-Credentials"):
                    self.send_header("Access-Control-Allow-Credentials", "true")
        super().end_headers()

    def _json(self, code, obj, headers=None, cors=True):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self._cachectl_sent = True
        merged = dict(self._cors() if cors else {})
        merged.update(headers or {})
        for k, v in merged.items():
            self.send_header(k, v)
        self._cors_sent = True
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _body(self, max_size=100000):
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        if n <= 0 or n > max_size:
            return {}
        try:
            return json.loads(self.rfile.read(n).decode() or "{}")
        except Exception:
            return {}

    def _session(self):
        sid = _cookie(self, SSO_COOKIE)
        if not sid:
            return None, None
        s = _sessions.get(sid)
        if not s:
            return None, None
        now = time.time()
        if s.get("expires", 0) <= now:
            with _sso_lock:
                _sessions.pop(sid, None)
                _save_sessions()
            return None, None
        s["lastUsed"] = int(now)
        return sid, s

    def _origin_ok(self):
        """CSRF guard: state-changing calls must come from the hub's own origin.

        Browsers send Origin on cross-site and same-site POSTs; a subdomain page on
        *.mesh.internal therefore cannot trip logout / capture delete / AP triage.
        Non-browser callers (curl, module servers) send no Origin and pass.
        """
        origin = self.headers.get("Origin")
        if origin:
            host = origin.split("://", 1)[-1].split("/", 1)[0].split(":")[0].lower()
            req_host = (self.headers.get("Host") or "").split(":")[0].lower()
            if not host or host != req_host:
                return False
        sfs = self.headers.get("Sec-Fetch-Site")
        if sfs and sfs not in ("same-origin", "none"):
            return False
        return True

    def _origin_mesh_ok(self):
        """CSRF guard for cross-module hub calls: Origin must exactly match INTRANET_ALLOWED_ORIGINS.

        Used by /api/idea and /api/usage/event, which module pages call from sibling hosts.
        A wildcard *.mesh.internal match was the F-01 finding: any internal subdomain (or a
        subdomain takeover) could POST with the victim's session cookie. The allowlist is
        configured explicitly; a browser Origin not on it is refused. Non-browser callers
        send no Origin and pass here (they still need a session cookie)."""
        origin = self.headers.get("Origin")
        if origin:
            if origin.strip().rstrip("/") not in ALLOWED_ORIGINS:
                return False
        sfs = self.headers.get("Sec-Fetch-Site")
        if sfs and sfs not in ("same-origin", "same-site", "none"):
            return False
        return True

    def _server_only(self):
        """True only for a caller that presents the module-server shared secret.

        Replaces the old header-absence heuristic (F-02): omitting Origin/Referer/
        Sec-Fetch-* is trivial for any non-browser client. Module servers send
        `X-Intranet-Server-Auth: <INTRANET_SERVER_SECRET>`; the comparison is constant-time,
        and an unset secret refuses everyone."""
        if not SERVER_AUTH_SECRET:
            return False
        supplied = self.headers.get("X-Intranet-Server-Auth", "")
        return hmac.compare_digest(supplied.encode("utf-8"), SERVER_AUTH_SECRET.encode("utf-8"))

    def do_POST(self):
        path = self.path.split("?")[0]
        if path not in ("/api/idea", "/api/usage/event") and not self._origin_ok():
            return self._json(403, {"ok": False, "error": "cross-origin request refused"})
        if path == "/api/sso/login":
            b = self._body()
            email = str(b.get("email") or "").strip()
            password = str(b.get("password") or "")
            code = str(b.get("code") or "").strip() or None
            if not email or not password:
                return self._json(400, {"ok": False, "error": "Email and password are required."})
            try:
                r = huly_login(email, password, code)
            except HulyError as e:
                code_ = e.code or ""
                if "AccountNotFound" in code_ or "Password" in code_ or "Unauthorized" in code_:
                    return self._json(401, {"ok": False, "error": "Sign-in failed — check your email and password."})
                if "EmailNotConfirmed" in code_:
                    return self._json(401, {"ok": False, "error": "This email is not confirmed yet."})
                if "Forbidden" in code_:
                    return self._json(403, {"ok": False, "error": "This account is not in the workspace yet."})
                return self._json(502, {"ok": False, "error": "Sign-in service unavailable (%s)." % code_})
            if r.get("tfaRequired"):
                return self._json(200, {"ok": False, "tfaRequired": True})
            sid = secrets.token_hex(32)
            now = int(time.time())
            rec = {
                "email": r["email"],
                "name": r.get("name") or "",
                "account": r["account"],
                "token": r["token"],
                "role": r["role"],
                "created": now,
                "lastUsed": now,
                "expires": now + SSO_TTL,
            }
            with _sso_lock:
                _sessions[sid] = rec
                _save_sessions()
            cookie = (
                "%s=%s; Domain=%s; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=%d"
                % (SSO_COOKIE, sid, SSO_DOMAIN, SSO_TTL)
            )
            return self._json(
                200,
                {"ok": True, "email": rec["email"], "name": rec["name"], "role": rec["role"]},
                {"Set-Cookie": cookie},
            )
        if path == "/api/sso/logout":
            sid = _cookie(self, SSO_COOKIE)
            if sid:
                with _sso_lock:
                    _sessions.pop(sid, None)
                    _save_sessions()
            cookie = "%s=; Domain=%s; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0" % (SSO_COOKIE, SSO_DOMAIN)
            return self._json(200, {"ok": True}, {"Set-Cookie": cookie})
        if path == "/api/red-button":
            # Emergency panic: one Matrix alert + clear this device's hub data. No tailnet change (v1).
            sid, s = self._session()
            s = s or {}
            name = str(s.get("name") or "").strip()
            email = str(s.get("email") or "").strip()
            who = name or email or "an unauthenticated device"
            if name and email:
                who = "%s (%s)" % (name, email)
            when = datetime.now(TZ).strftime("%a %d %b %Y, %H:%M %Z")
            text = "\U0001F6A8 Red Button pressed by %s at %s. IntraNet data cleared on that device." % (who, when)
            ua = (self.headers.get("User-Agent") or "").strip()[:120]
            if ua:
                text += "\nDevice: " + ua
            try:
                notified = matrix_notify(text)
            except Exception:
                notified = False
            out_headers = {"Clear-Site-Data": '"cache", "storage", "cookies"'}
            if sid:
                with _sso_lock:
                    _sessions.pop(sid, None)
                    _save_sessions()
                out_headers["Set-Cookie"] = "%s=; Domain=%s; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0" % (SSO_COOKIE, SSO_DOMAIN)
            print("[red-button] %s (notified=%s)" % (who, notified), flush=True)
            return self._json(200, {"ok": True, "notified": notified, "signedIn": bool(sid)}, out_headers)
        if path == "/api/usage/event":
            if not self._origin_mesh_ok():
                return self._json(403, {"ok": False, "error": "cross-origin request refused"})
            if not USAGE_ENABLED:
                return self._json(200, {"ok": True, "disabled": True})
            _, s = self._session()
            if not s:
                return self._json(401, {"ok": False, "error": "Sign in first."})
            try:
                record_usage_event(self._body(), s.get("email"))
            except ValueError as e:
                return self._json(400, {"ok": False, "error": str(e)})
            except Exception:
                return self._json(500, {"ok": False, "error": "usage event not recorded"})
            return self._json(200, {"ok": True})
        if path == "/api/idea":
            if not self._origin_mesh_ok():
                return self._json(403, {"ok": False, "error": "cross-origin request refused"})
            sid, s = self._session()
            if not s:
                return self._json(401, {"ok": False, "error": "Sign in first."})
            if not IDEA_API:
                return self._json(503, {"ok": False, "error": "Idea Box is not configured."})
            try:
                n = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                n = 0
            if n > IDEA_MAX_BODY:
                return self._json(413, {"ok": False, "error": IDEA_ATTACH_TOO_BIG})
            b = self._body(IDEA_MAX_BODY)
            where = str(b.get("where") or "").strip()[:300]
            what = str(b.get("what") or "").strip()[:2000]
            if not where:
                return self._json(400, {"ok": False, "error": "Missing the module name."})
            if not what:
                return self._json(400, {"ok": False, "error": "Say in a few words what is missing."})
            attachments, att_err = clean_idea_attachments(b.get("attachments"))
            if att_err:
                return self._json(400, {"ok": False, "error": att_err})
            payload = {"where": where, "what": what}
            if attachments:
                payload["attachments"] = attachments
            req = Request(
                IDEA_API,
                data=json.dumps(payload).encode("utf-8"),
                method="POST",
                headers={"Content-Type": "application/json", "Cookie": "%s=%s" % (SSO_COOKIE, sid)},
            )
            try:
                with urlopen(req, timeout=45, context=CTX) as r:  # nosec B310  # nosemgrep (operator-configured internal URL)
                    data = json.loads(r.read().decode("utf-8") or "{}")
                return self._json(200, data)
            except HTTPError as e:
                try:
                    data = json.loads(e.read().decode("utf-8") or "{}")
                except Exception:
                    data = {"ok": False, "error": "Could not file the idea (%s)." % e.code}
                return self._json(e.code if 400 <= e.code < 500 else 502, data)
            except Exception:
                return self._json(502, {"ok": False, "error": "The Idea Box is unreachable right now — try again in a minute."})
        if path == "/api/capture":
            sid, s = self._session()
            if not s:
                return self._json(401, {"ok": False, "error": "Sign in first."})
            b = self._body()
            text = str(b.get("text") or "").strip()[:2000]
            if not text:
                return self._json(400, {"ok": False, "error": "Nothing to capture."})
            op_id = str(b.get("op_id") or "").strip()
            if op_id and not re.match(r"^[A-Za-z0-9_-]{8,80}$", op_id):
                return self._json(400, {"ok": False, "error": "Invalid outbox id."})
            try:
                client_at = int(b.get("client_at") or 0)
            except (TypeError, ValueError):
                client_at = 0
            now = int(time.time())
            item = {"id": secrets.token_hex(6), "by": s.get("email"), "text": text, "at": now, "status": "new"}
            if op_id:
                item["op_id"] = op_id
            if client_at and now - 30 * 86400 <= client_at <= now + 300:
                item["capturedAt"] = client_at
            with _cap_lock:
                data = _load_captures()
                items = data.setdefault("items", [])
                if op_id:
                    existing = next((i for i in items if isinstance(i, dict) and i.get("by") == s.get("email") and i.get("op_id") == op_id), None)
                    if existing:
                        return self._json(200, {"ok": True, "item": existing, "duplicate": True})
                if sum(1 for i in items if isinstance(i, dict) and i.get("by") == s.get("email")) >= CAPTURE_PER_USER_MAX:
                    return self._json(429, {"ok": False, "error": "Capture limit reached, triage or delete some first."})
                items = _prune_captures(items, item["at"])
                items.append(item)
                data["items"] = items
                _save_captures(data)
            who = s.get("name") or s.get("email") or "someone"
            note = text if len(text) <= 500 else text[:499] + "…"
            matrix_notify_async("📥 %s captured: %s" % (who, note))
            return self._json(200, {"ok": True, "item": item})
        if path == "/api/capture/delete":
            _, s = self._session()
            if not s:
                return self._json(401, {"ok": False, "error": "Sign in first."})
            cid = str(self._body().get("id") or "")
            with _cap_lock:
                data = _load_captures()
                before = len(data.get("items", []))
                data["items"] = [i for i in data.get("items", []) if not (i.get("id") == cid and i.get("by") == s.get("email"))]
                removed = before - len(data["items"])
                _save_captures(data)
            return self._json(200, {"ok": removed > 0, "removed": removed})
        if path == "/api/capture/ap":
            sid, s = self._session()
            if not s:
                return self._json(401, {"ok": False, "error": "Sign in first."})
            b = self._body()
            res, err = capture_to_ap(sid, s.get("email"), str(b.get("id") or ""), b.get("project"))
            if err:
                return self._json(400, {"ok": False, "error": err})
            return self._json(200, {"ok": True, "identifier": res.get("identifier"), "title": res.get("title")})
        return self._json(404, {"error": "not found"})

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/api/status":
            return self._json(200, status())
        if path == "/api/modules":
            try:
                with open(MODULES_FILE) as f:
                    return self._json(200, json.load(f))
            except Exception:
                return self._json(500, {"error": "modules list missing"})
        if path == "/api/usage/reports":
            _, s = self._session()
            if not s:
                return self._json(401, {"ok": False, "error": "Sign in first."})
            return self._json(200, {"ok": True, "reports": list_usage_reports()})
        if path == "/api/usage/report":
            _, s = self._session()
            if not s:
                return self._json(401, {"ok": False, "error": "Sign in first."})
            qs = parse_qs(urlsplit(self.path).query)
            report_path = (qs.get("path") or [""])[0]
            try:
                content = read_usage_report(report_path)
            except ValueError as e:
                return self._json(400, {"ok": False, "error": str(e)})
            except FileNotFoundError:
                return self._json(404, {"ok": False, "error": "report not found"})
            except Exception:
                return self._json(500, {"ok": False, "error": "report unreadable"})
            return self._json(200, {"ok": True, "path": report_path, "content": content})
        if path == "/api/today":
            sid, s = self._session()
            if not s:
                return self._json(200, {"signedIn": False})
            out = today_data(sid)
            out["captures"] = sum(1 for i in capture_list(s.get("email")) if i.get("status") == "new")
            return self._json(200, out)
        if path == "/api/insights":
            sid, s = self._session()
            if not s:
                return self._json(200, {"signedIn": False})
            return self._json(200, insights_data(sid, s))
        if path == "/api/capture":
            _, s = self._session()
            if not s:
                return self._json(401, {"ok": False, "error": "Sign in first."})
            return self._json(200, {"items": capture_list(s.get("email"))})
        if path == "/api/sso/me":
            _, s = self._session()
            if not s:
                return self._json(401, {"signedIn": False})
            return self._json(200, {"signedIn": True, "email": s.get("email"), "name": s.get("name"), "role": s.get("role")})
        if path == "/api/sso/whoami":
            # Module-server only (shared secret, no CORS): identity claim, never a token.
            if not self._server_only():
                return self._json(403, {"error": "whoami is for module servers"}, cors=False)
            _, s = self._session()
            if not s:
                return self._json(401, {"error": "no session"}, cors=False)
            return self._json(200, {"email": s.get("email"), "account": s.get("account"), "role": s.get("role"), "name": s.get("name")}, cors=False)
        if path == "/api/sso/token":
            # Module-server only (shared secret, no CORS): the Huly workspace token handoff.
            # Browsers never hold the shared secret, so this never reaches the browser channel.
            if not self._server_only():
                return self._json(403, {"error": "token handoff is for module servers"}, cors=False)
            _, s = self._session()
            if not s:
                return self._json(401, {"error": "no session"}, cors=False)
            return self._json(200, {"token": s.get("token")}, cors=False)
        if path.startswith("/gate/"):
            # one page per gate: the hub page itself decides by path what to render
            self.path = "/index.html"
            return super().do_GET()
        if path in ("/red-button", "/red-button/"):
            # the emergency button page (installable shortcut; own manifest)
            self.path = "/red-button.html"
            return super().do_GET()
        return super().do_GET()

    def log_message(self, fmt, *args):
        pass


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
