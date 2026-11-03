"""
Bundesliga Wrapped — Local Backend Server
==========================================
Serves endpoints to the Expo app over local WiFi:

  GET  /users?club=FC+Bayern+München&limit=50
       Returns a filtered, slim list of user records from the dataset.
       Query params (all optional):
         club    – filter by favorite_club (default: all clubs)
         limit   – max records to return   (default: 50, max: 200)
         offset  – pagination offset       (default: 0)

  GET  /clips
       JSON list of all goal clips with proxy URLs.

  GET  /play/<filename>
       Streams the MP4 from S3 in 512 KB chunks.
       Supports Range requests so expo-av can seek.

  POST /caption
       Body: { "player_id": "DFL-OBJ-J00ZZ3" }
       Calls Amazon Bedrock (Claude Haiku) and returns:
       { "caption": "Harry Kane: 26 goals, +3.46 xG efficiency" }

  POST /persona
       Body: any user record object (from /users or custom)
       Returns a full persona card payload.

Run:  python video_proxy.py
Keep running while the Expo app is open.
"""

import json
import os
import socket
import urllib.parse
from http.server import BaseHTTPRequestHandler, HTTPServer

import boto3
from dotenv import load_dotenv

load_dotenv()

# ── Config ────────────────────────────────────────────────────────────────────
BUCKET       = "hackathon-data-639901417421"
DATASET_KEY  = (
    "Challenge 1 \u2013 Build Bundesliga Wrapped/data/"
    "bundesliga_wrapped_challenge_dataset.json"
)
CLIPS_PREFIX = (
    "Challenge 1 \u2013 Build Bundesliga Wrapped/data/"
    "260210 Hackathon 2026 Recherche/Goal Clips/"
)
PORT          = 8765
BEDROCK_MODEL = "eu.anthropic.claude-3-haiku-20240307-v1:0"
REGION        = "eu-central-1"

# ── AWS clients ───────────────────────────────────────────────────────────────
s3      = boto3.client("s3",              region_name=REGION)
bedrock = boto3.client("bedrock-runtime", region_name=REGION)

# ── Season stats (loaded once) ────────────────────────────────────────────────
import glob as _glob

_stats_dir   = os.path.dirname(os.path.abspath(__file__))
_stats_files = sorted(
    _glob.glob(os.path.join(_stats_dir, "*_season_summary.json")),
    key=os.path.getmtime,
    reverse=True,
)
if not _stats_files:
    raise FileNotFoundError(
        "No *_season_summary.json found. Run build_season_summary.py first."
    )
_STATS_PATH = _stats_files[0]
print(f"Loading season data from: {os.path.basename(_STATS_PATH)}")

with open(_STATS_PATH, encoding="utf-8") as _f:
    _SEASON = json.load(_f)

TEAM_XG_EFF = _SEASON["team_totals"]["xG_efficiency"]

# player_id → stats dict
PLAYER_STATS: dict[str, dict] = {
    p["player_id"]: p for p in _SEASON["players"]
}

# ── User dataset (loaded once, cached in memory) ──────────────────────────────
_ALL_USERS: list[dict] | None = None

def _load_users() -> list[dict]:
    global _ALL_USERS
    if _ALL_USERS is not None:
        return _ALL_USERS
    print("Loading user dataset from S3…")
    raw = s3.get_object(Bucket=BUCKET, Key=DATASET_KEY)["Body"].read()
    _ALL_USERS = json.loads(raw)
    print(f"  Loaded {len(_ALL_USERS)} user records.")
    return _ALL_USERS

def get_users(club: str | None, limit: int, offset: int) -> dict:
    """
    Return a paginated, slim view of the user dataset.
    Each record contains only the fields the app needs for the picker.
    """
    all_users = _load_users()

    # Filter by club if requested
    filtered = (
        [u for u in all_users if u.get("favorite_club") == club]
        if club else all_users
    )

    total = len(filtered)
    page  = filtered[offset : offset + limit]

    slim = [
        {
            "user_id":      u.get("user_id", ""),
            "favorite_club": u.get("favorite_club", ""),
            "country":      u.get("country", ""),
            "age_group":    u.get("age_group", ""),
            "platform":     u.get("platform", ""),
            "month":        u.get("month", ""),
            "match_visits": u.get("screen_view_match_center_total_count", 0),
            "stats_count":  u.get("screen_view_match_center_stats_count", 0),
            "lineups_count":u.get("screen_view_match_center_lineups_count", 0),
            "ticker_count": u.get("screen_view_match_center_ticker_count", 0),
        }
        for u in page
    ]

    # Collect distinct clubs for the filter UI
    clubs = sorted({u.get("favorite_club", "") for u in all_users if u.get("favorite_club")})

    return {"total": total, "offset": offset, "limit": limit, "clubs": clubs, "users": slim}

# ── Clip catalogue (fetched once at startup) ──────────────────────────────────
def _list_clips() -> dict[str, str]:
    """Return {filename: s3_key}"""
    paginator = s3.get_paginator("list_objects_v2")
    result = {}
    for page in paginator.paginate(Bucket=BUCKET, Prefix=CLIPS_PREFIX):
        for obj in page.get("Contents", []):
            key = obj["Key"]
            if key.endswith(".mp4"):
                result[key.split("/")[-1]] = key
    return result

KEY_MAP = _list_clips()
print(f"Loaded {len(KEY_MAP)} clips from S3.")

# ── Bedrock caption generator ─────────────────────────────────────────────────
_caption_cache: dict[str, str] = {}

def generate_caption(player_id: str) -> str:
    if player_id in _caption_cache:
        return _caption_cache[player_id]

    p = PLAYER_STATS.get(player_id)
    if not p:
        club_name = _SEASON.get("meta", {}).get("club", "Bundesliga")
        return f"{club_name} 2024/25"

    xg_eff = round(p["goals"] - p["xG"], 2)
    sign   = "+" if xg_eff >= 0 else ""

    prompt = (
        "Write ONE punchy football highlight caption, max 10 words. "
        "No quotes. No explanation. Just the caption.\n"
        f"Player: {p['name']}\n"
        f"Season goals: {p['goals']}\n"
        f"Expected goals (xG): {p['xG']:.2f}\n"
        f"xG efficiency: {sign}{xg_eff:.2f} (goals minus xG)\n"
        f"Team xG efficiency: +{TEAM_XG_EFF:.2f}\n"
        "Format: '<Name>: <compelling stat insight>'"
    )

    body = json.dumps({
        "anthropic_version": "bedrock-2023-05-31",
        "max_tokens": 60,
        "messages": [{"role": "user", "content": prompt}],
    })

    try:
        resp    = bedrock.invoke_model(modelId=BEDROCK_MODEL, body=body)
        result  = json.loads(resp["body"].read())
        caption = result["content"][0]["text"].strip().strip('"')
    except Exception as exc:
        print(f"  Bedrock error: {exc}")
        caption = f"{p['name']}: {p['goals']} goals · {sign}{xg_eff:.2f} xG eff"

    _caption_cache[player_id] = caption
    return caption


# ── Bedrock persona generator ─────────────────────────────────────────────────
_persona_cache: dict[str, dict] = {}
_TOP_PLAYERS = sorted(PLAYER_STATS.values(), key=lambda p: p["goals"], reverse=True)

def generate_persona(user: dict) -> dict:
    cache_key = str(user.get("user_id", ""))
    if cache_key in _persona_cache:
        return _persona_cache[cache_key]

    mc_total   = user.get("screen_view_match_center_total_count") or user.get("match_visits") or 0
    mc_stats   = user.get("screen_view_match_center_stats_count") or user.get("stats_count") or 0
    mc_lineups = user.get("screen_view_match_center_lineups_count") or user.get("lineups_count") or 0
    mc_ticker  = user.get("screen_view_match_center_ticker_count") or user.get("ticker_count") or 0
    age_group  = user.get("age_group", "Unknown")
    country    = user.get("country", "Unknown")
    club       = user.get("favorite_club", "FC Bayern München")
    platform   = user.get("platform", "iOS")

    short = club.split()[-1] if club else "Football"
    if mc_stats >= 10 and mc_lineups >= 8:
        persona_title = f"{short} Tactical Mastermind"
    elif mc_stats >= 8:
        persona_title = "Stats Obsessed Supporter"
    elif mc_lineups >= 8:
        persona_title = "Formation Fanatic"
    elif mc_ticker >= 20:
        persona_title = "Live Match Devotee"
    else:
        persona_title = f"Passionate {short} Fan"

    top_player = _TOP_PLAYERS[0] if _TOP_PLAYERS else {}

    prompt = (
        f"Write a 2-sentence fan persona bio for a Bundesliga app user. "
        f"Be punchy, specific, and use football language. No quotes.\n"
        f"Persona title: {persona_title}\n"
        f"Favourite club: {club}\n"
        f"Age group: {age_group}, Country: {country}, Platform: {platform}\n"
        f"Match center visits: {mc_total} (stats tab: {mc_stats}, lineups: {mc_lineups}, live ticker: {mc_ticker})\n"
        f"Most-followed player: {top_player.get('name','Harry Kane')} "
        f"({top_player.get('goals',26)} goals, xG {top_player.get('xG',22.54):.2f})\n"
        f"Team xG efficiency: +{TEAM_XG_EFF:.2f}\n"
        "Output only the bio text, nothing else."
    )

    body = json.dumps({
        "anthropic_version": "bedrock-2023-05-31",
        "max_tokens": 120,
        "messages": [{"role": "user", "content": prompt}],
    })

    try:
        resp = bedrock.invoke_model(modelId=BEDROCK_MODEL, body=body)
        bio  = json.loads(resp["body"].read())["content"][0]["text"].strip()
    except Exception as exc:
        print(f"  Bedrock persona error: {exc}")
        bio = (
            f"A dedicated {club} supporter who dissects every formation and "
            f"stat before the final whistle. Their match-center obsession "
            f"puts them in the top tier of tactical fans."
        )

    result = {
        "persona_title":  persona_title,
        "persona_bio":    bio,
        "top_player": {
            "player_id": top_player.get("player_id", "DFL-OBJ-J00ZZ3"),
            "name":      top_player.get("name", "Harry Kane"),
            "goals":     top_player.get("goals", 26),
            "xG":        round(top_player.get("xG", 22.54), 2),
            "passes":    top_player.get("passes", 625),
        },
        "stats_badge":   f"{mc_stats} Stats Views",
        "lineups_badge": f"{mc_lineups} Lineup Views",
        "ticker_badge":  f"{mc_ticker} Live Tickers",
        "match_visits":  mc_total,
        "age_group":     age_group,
        "country":       country,
        "favorite_club": club,
        "platform":      platform,
        "xG_efficiency": TEAM_XG_EFF,
    }

    _persona_cache[cache_key] = result
    return result


# ── HTTP handler ──────────────────────────────────────────────────────────────
class Handler(BaseHTTPRequestHandler):

    def log_message(self, fmt, *args):  # noqa: N802
        print(f"  {self.address_string()}  {fmt % args}")

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin",  "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def do_OPTIONS(self):  # noqa: N802
        self.send_response(204)
        self._cors()
        self.end_headers()

    # ── GET ───────────────────────────────────────────────────────────────────
    def do_GET(self):  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        path   = urllib.parse.unquote(parsed.path)
        params = urllib.parse.parse_qs(parsed.query)

        # /users — paginated user list
        if path == "/users":
            club   = urllib.parse.unquote(params.get("club",   [""])[0]) or None
            limit  = min(int(params.get("limit",  ["50"])[0]), 200)
            offset = int(params.get("offset", ["0"])[0])
            try:
                data = get_users(club, limit, offset)
                self._json(200, data)
            except Exception as exc:
                self._json(500, {"error": str(exc)})
            return

        # /clips — catalogue
        if path == "/clips":
            local_ip = self.server.local_ip
            data = [
                {
                    "filename": fname,
                    "url": f"http://{local_ip}:{PORT}/play/{urllib.parse.quote(fname)}",
                }
                for fname in KEY_MAP
            ]
            self._json(200, data)
            return

        # /play/<filename> — video stream with Range support
        if path.startswith("/play/"):
            filename = path[len("/play/"):]
            key = KEY_MAP.get(filename)
            if not key:
                self._text(404, "Clip not found")
                return
            self._stream_video(key)
            return

        self._text(404, "Not found")

    # ── POST ──────────────────────────────────────────────────────────────────
    def do_POST(self):  # noqa: N802
        path = urllib.parse.unquote(self.path)

        if path == "/caption":
            length = int(self.headers.get("Content-Length", 0))
            body   = self.rfile.read(length)
            try:
                payload   = json.loads(body)
                player_id = payload.get("player_id", "")
                caption   = generate_caption(player_id)
                self._json(200, {"caption": caption})
            except Exception as exc:
                self._json(500, {"error": str(exc)})
            return

        if path == "/persona":
            length = int(self.headers.get("Content-Length", 0))
            body   = self.rfile.read(length)
            try:
                payload = json.loads(body)
                result  = generate_persona(payload)
                self._json(200, result)
            except Exception as exc:
                self._json(500, {"error": str(exc)})
            return

        self._text(404, "Not found")

    # ── Helpers ───────────────────────────────────────────────────────────────
    def _json(self, code: int, data):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type",   "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self._cors()
        self.end_headers()
        self.wfile.write(body)

    def _text(self, code: int, msg: str):
        body = msg.encode()
        self.send_response(code)
        self.send_header("Content-Type",   "text/plain")
        self.send_header("Content-Length", str(len(body)))
        self._cors()
        self.end_headers()
        self.wfile.write(body)

    def _stream_video(self, key: str):
        """Stream S3 object, honouring Range header for seeking."""
        range_header = self.headers.get("Range", "")
        s3_kwargs: dict = {"Bucket": BUCKET, "Key": key}

        try:
            head   = s3.head_object(Bucket=BUCKET, Key=key)
            total  = head["ContentLength"]
            ctype  = head.get("ContentType", "video/mp4")

            byte_start = 0
            byte_end   = total - 1

            if range_header.startswith("bytes="):
                parts = range_header[6:].split("-")
                byte_start = int(parts[0]) if parts[0] else 0
                byte_end   = int(parts[1]) if parts[1] else total - 1
                s3_kwargs["Range"] = f"bytes={byte_start}-{byte_end}"

            resp   = s3.get_object(**s3_kwargs)
            length = byte_end - byte_start + 1

            if range_header:
                self.send_response(206)
                self.send_header("Content-Range", f"bytes {byte_start}-{byte_end}/{total}")
            else:
                self.send_response(200)

            self.send_header("Content-Type",   ctype)
            self.send_header("Content-Length", str(length))
            self.send_header("Accept-Ranges",  "bytes")
            self._cors()
            self.end_headers()

            chunk = 512 * 1024
            stream = resp["Body"]
            while True:
                data = stream.read(chunk)
                if not data:
                    break
                self.wfile.write(data)

        except BrokenPipeError:
            pass
        except Exception as exc:
            print(f"  Stream error: {exc}")
            try:
                self._text(500, str(exc))
            except Exception:
                pass


# ── Entry point ───────────────────────────────────────────────────────────────
class _Server(HTTPServer):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.connect(("8.8.8.8", 80))
            self.local_ip = s.getsockname()[0]
            s.close()
        except Exception:
            self.local_ip = "127.0.0.1"


if __name__ == "__main__":
    server = _Server(("0.0.0.0", PORT), Handler)
    ip = server.local_ip
    print(f"\nServer running on http://0.0.0.0:{PORT}")
    print(f"  Users    : http://{ip}:{PORT}/users?club=FC+Bayern+M%C3%BCnchen&limit=20")
    print(f"  Clips    : http://{ip}:{PORT}/clips")
    print(f"  Caption  : POST http://{ip}:{PORT}/caption")
    print(f"  Persona  : POST http://{ip}:{PORT}/persona")
    print(f"  Video    : http://{ip}:{PORT}/play/2425_MDC_MD19_KaneGoalSMMF_916_ENG_01.mp4")
    print(f"\n  Phone    : http://{ip}:{PORT}")
    print("\nPress Ctrl+C to stop.\n")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")

import json
import os
import socket
import urllib.parse
from http.server import BaseHTTPRequestHandler, HTTPServer

import boto3
from dotenv import load_dotenv

load_dotenv()

# ── Config ────────────────────────────────────────────────────────────────────
BUCKET       = "hackathon-data-639901417421"
CLIPS_PREFIX = (
    "Challenge 1 \u2013 Build Bundesliga Wrapped/data/"
    "260210 Hackathon 2026 Recherche/Goal Clips/"
)
PORT         = 8765
BEDROCK_MODEL = "eu.anthropic.claude-3-haiku-20240307-v1:0"
REGION        = "eu-central-1"

# ── AWS clients ───────────────────────────────────────────────────────────────
s3      = boto3.client("s3",              region_name=REGION)
bedrock = boto3.client("bedrock-runtime", region_name=REGION)

# ── Season stats (loaded once) ────────────────────────────────────────────────
# Accepts any *_season_summary.json in the same directory.
# If multiple exist, picks the most recently modified one.
import glob as _glob

_stats_dir   = os.path.dirname(os.path.abspath(__file__))
_stats_files = sorted(
    _glob.glob(os.path.join(_stats_dir, "*_season_summary.json")),
    key=os.path.getmtime,
    reverse=True,
)
if not _stats_files:
    raise FileNotFoundError(
        "No *_season_summary.json found. Run build_season_summary.py first."
    )
_STATS_PATH = _stats_files[0]
print(f"Loading season data from: {os.path.basename(_STATS_PATH)}")

with open(_STATS_PATH, encoding="utf-8") as _f:
    _SEASON = json.load(_f)

TEAM_XG_EFF = _SEASON["team_totals"]["xG_efficiency"]   # +10.78

# player_id → stats dict
PLAYER_STATS: dict[str, dict] = {
    p["player_id"]: p for p in _SEASON["players"]
}

# ── Clip catalogue (fetched once at startup) ──────────────────────────────────
def _list_clips() -> dict[str, str]:
    """Return {filename: s3_key}"""
    paginator = s3.get_paginator("list_objects_v2")
    result = {}
    for page in paginator.paginate(Bucket=BUCKET, Prefix=CLIPS_PREFIX):
        for obj in page.get("Contents", []):
            key = obj["Key"]
            if key.endswith(".mp4"):
                result[key.split("/")[-1]] = key
    return result

KEY_MAP = _list_clips()
print(f"Loaded {len(KEY_MAP)} clips from S3.")

# ── Bedrock caption generator ─────────────────────────────────────────────────
_caption_cache: dict[str, str] = {}

def generate_caption(player_id: str) -> str:
    if player_id in _caption_cache:
        return _caption_cache[player_id]

    p = PLAYER_STATS.get(player_id)
    if not p:
        club_name = _SEASON.get("meta", {}).get("club", "Bundesliga")
        return f"{club_name} 2024/25"

    xg_eff = round(p["goals"] - p["xG"], 2)
    sign   = "+" if xg_eff >= 0 else ""

    prompt = (
        "Write ONE punchy football highlight caption, max 10 words. "
        "No quotes. No explanation. Just the caption.\n"
        f"Player: {p['name']}\n"
        f"Season goals: {p['goals']}\n"
        f"Expected goals (xG): {p['xG']:.2f}\n"
        f"xG efficiency: {sign}{xg_eff:.2f} (goals minus xG)\n"
        f"Team xG efficiency: +{TEAM_XG_EFF:.2f}\n"
        "Format: '<Name>: <compelling stat insight>'"
    )

    body = json.dumps({
        "anthropic_version": "bedrock-2023-05-31",
        "max_tokens": 60,
        "messages": [{"role": "user", "content": prompt}],
    })

    try:
        resp    = bedrock.invoke_model(modelId=BEDROCK_MODEL, body=body)
        result  = json.loads(resp["body"].read())
        caption = result["content"][0]["text"].strip().strip('"')
    except Exception as exc:
        print(f"  Bedrock error: {exc}")
        caption = f"{p['name']}: {p['goals']} goals · {sign}{xg_eff:.2f} xG eff"

    _caption_cache[player_id] = caption
    return caption


# ── Bedrock persona generator ─────────────────────────────────────────────────

_persona_cache: dict[str, dict] = {}

# Top players lookup (by goals, pre-sorted)
_TOP_PLAYERS = sorted(PLAYER_STATS.values(), key=lambda p: p["goals"], reverse=True)

def generate_persona(user: dict) -> dict:
    """
    Given a user behaviour record, return:
    {
      "persona_title":  "Bayern Tactical Mastermind",
      "persona_bio":    "2-3 sentence Bedrock-generated bio",
      "top_player":     { name, goals, xG, player_id },
      "stats_badge":    "11 Stats Views",
      "lineups_badge":  "10 Lineup Views",
      "match_visits":   33,
      "age_group":      "25-34",
      "country":        "DE",
      "favorite_club":  "FC Bayern München",
    }
    """
    cache_key = str(user.get("user_id", ""))
    if cache_key in _persona_cache:
        return _persona_cache[cache_key]

    mc_total   = user.get("screen_view_match_center_total_count") or 0
    mc_stats   = user.get("screen_view_match_center_stats_count") or 0
    mc_lineups = user.get("screen_view_match_center_lineups_count") or 0
    mc_ticker  = user.get("screen_view_match_center_ticker_count") or 0
    age_group  = user.get("age_group", "Unknown")
    country    = user.get("country", "Unknown")
    club       = user.get("favorite_club", "FC Bayern München")
    platform   = user.get("platform", "iOS")

    # Determine persona title from behaviour — club-agnostic
    short = club.split()[-1] if club else "Football"   # e.g. "München" → "München", "Dortmund"
    if mc_stats >= 10 and mc_lineups >= 8:
        persona_title = f"{short} Tactical Mastermind"
    elif mc_stats >= 8:
        persona_title = "Stats Obsessed Supporter"
    elif mc_lineups >= 8:
        persona_title = "Formation Fanatic"
    elif mc_ticker >= 20:
        persona_title = "Live Match Devotee"
    else:
        persona_title = f"Passionate {short} Fan"

    # Most-viewed player = top scorer (proxy for most highlighted in app)
    top_player = _TOP_PLAYERS[0] if _TOP_PLAYERS else {}

    prompt = (
        f"Write a 2-sentence fan persona bio for a Bundesliga app user. "
        f"Be punchy, specific, and use football language. No quotes.\n"
        f"Persona title: {persona_title}\n"
        f"Favourite club: {club}\n"
        f"Age group: {age_group}, Country: {country}, Platform: {platform}\n"
        f"Match center visits: {mc_total} (stats tab: {mc_stats}, lineups: {mc_lineups}, live ticker: {mc_ticker})\n"
        f"Most-followed player: {top_player.get('name','Harry Kane')} "
        f"({top_player.get('goals',26)} goals, xG {top_player.get('xG',22.54):.2f})\n"
        f"Team xG efficiency: +{TEAM_XG_EFF:.2f}\n"
        "Output only the bio text, nothing else."
    )

    body = json.dumps({
        "anthropic_version": "bedrock-2023-05-31",
        "max_tokens": 120,
        "messages": [{"role": "user", "content": prompt}],
    })

    try:
        resp = bedrock.invoke_model(modelId=BEDROCK_MODEL, body=body)
        bio  = json.loads(resp["body"].read())["content"][0]["text"].strip()
    except Exception as exc:
        print(f"  Bedrock persona error: {exc}")
        bio = (
            f"A dedicated {club} supporter who dissects every formation and "
            f"stat before the final whistle. Their match-center obsession "
            f"puts them in the top tier of tactical fans."
        )

    result = {
        "persona_title":  persona_title,
        "persona_bio":    bio,
        "top_player": {
            "player_id": top_player.get("player_id", "DFL-OBJ-J00ZZ3"),
            "name":      top_player.get("name", "Harry Kane"),
            "goals":     top_player.get("goals", 26),
            "xG":        round(top_player.get("xG", 22.54), 2),
            "passes":    top_player.get("passes", 625),
        },
        "stats_badge":   f"{mc_stats} Stats Views",
        "lineups_badge": f"{mc_lineups} Lineup Views",
        "ticker_badge":  f"{mc_ticker} Live Tickers",
        "match_visits":  mc_total,
        "age_group":     age_group,
        "country":       country,
        "favorite_club": club,
        "platform":      platform,
        "xG_efficiency": TEAM_XG_EFF,
    }

    _persona_cache[cache_key] = result
    return result


# ── HTTP handler ──────────────────────────────────────────────────────────────
class Handler(BaseHTTPRequestHandler):

    def log_message(self, fmt, *args):  # noqa: N802
        print(f"  {self.address_string()}  {fmt % args}")

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin",  "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def do_OPTIONS(self):  # noqa: N802
        self.send_response(204)
        self._cors()
        self.end_headers()

    # ── GET ───────────────────────────────────────────────────────────────────
    def do_GET(self):  # noqa: N802
        path = urllib.parse.unquote(self.path.split("?")[0])

        # /clips — catalogue
        if path == "/clips":
            local_ip = self.server.local_ip
            data = [
                {
                    "filename": fname,
                    "url": f"http://{local_ip}:{PORT}/play/{urllib.parse.quote(fname)}",
                }
                for fname in KEY_MAP
            ]
            self._json(200, data)
            return

        # /play/<filename> — video stream with Range support
        if path.startswith("/play/"):
            filename = path[len("/play/"):]
            key = KEY_MAP.get(filename)
            if not key:
                self._text(404, "Clip not found")
                return
            self._stream_video(key)
            return

        self._text(404, "Not found")

    # ── POST ──────────────────────────────────────────────────────────────────
    def do_POST(self):  # noqa: N802
        path = urllib.parse.unquote(self.path)

        if path == "/caption":
            length = int(self.headers.get("Content-Length", 0))
            body   = self.rfile.read(length)
            try:
                payload   = json.loads(body)
                player_id = payload.get("player_id", "")
                caption   = generate_caption(player_id)
                self._json(200, {"caption": caption})
            except Exception as exc:
                self._json(500, {"error": str(exc)})
            return

        if path == "/persona":
            length = int(self.headers.get("Content-Length", 0))
            body   = self.rfile.read(length)
            try:
                payload = json.loads(body)
                result  = generate_persona(payload)
                self._json(200, result)
            except Exception as exc:
                self._json(500, {"error": str(exc)})
            return

        self._text(404, "Not found")

    # ── Helpers ───────────────────────────────────────────────────────────────
    def _json(self, code: int, data):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type",   "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self._cors()
        self.end_headers()
        self.wfile.write(body)

    def _text(self, code: int, msg: str):
        body = msg.encode()
        self.send_response(code)
        self.send_header("Content-Type",   "text/plain")
        self.send_header("Content-Length", str(len(body)))
        self._cors()
        self.end_headers()
        self.wfile.write(body)

    def _stream_video(self, key: str):
        """Stream S3 object, honouring Range header for seeking."""
        range_header = self.headers.get("Range", "")
        s3_kwargs: dict = {"Bucket": BUCKET, "Key": key}

        try:
            # HEAD to get total size
            head   = s3.head_object(Bucket=BUCKET, Key=key)
            total  = head["ContentLength"]
            ctype  = head.get("ContentType", "video/mp4")

            byte_start = 0
            byte_end   = total - 1

            if range_header.startswith("bytes="):
                parts = range_header[6:].split("-")
                byte_start = int(parts[0]) if parts[0] else 0
                byte_end   = int(parts[1]) if parts[1] else total - 1
                s3_kwargs["Range"] = f"bytes={byte_start}-{byte_end}"

            resp   = s3.get_object(**s3_kwargs)
            length = byte_end - byte_start + 1

            if range_header:
                self.send_response(206)
                self.send_header(
                    "Content-Range",
                    f"bytes {byte_start}-{byte_end}/{total}",
                )
            else:
                self.send_response(200)

            self.send_header("Content-Type",   ctype)
            self.send_header("Content-Length", str(length))
            self.send_header("Accept-Ranges",  "bytes")
            self._cors()
            self.end_headers()

            chunk = 512 * 1024
            stream = resp["Body"]
            while True:
                data = stream.read(chunk)
                if not data:
                    break
                self.wfile.write(data)

        except BrokenPipeError:
            pass   # client closed connection (normal for video seeking)
        except Exception as exc:
            print(f"  Stream error: {exc}")
            try:
                self._text(500, str(exc))
            except Exception:
                pass


# ── Entry point ───────────────────────────────────────────────────────────────
class _Server(HTTPServer):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        # Resolve local IP once
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.connect(("8.8.8.8", 80))
            self.local_ip = s.getsockname()[0]
            s.close()
        except Exception:
            self.local_ip = "127.0.0.1"


if __name__ == "__main__":
    server = _Server(("0.0.0.0", PORT), Handler)
    ip = server.local_ip
    print(f"\nServer running on http://0.0.0.0:{PORT}")
    print(f"  Clips    : http://{ip}:{PORT}/clips")
    print(f"  Caption  : POST http://{ip}:{PORT}/caption  body: {{\"player_id\":\"DFL-OBJ-J00ZZ3\"}}")
    print(f"  Video    : http://{ip}:{PORT}/play/2425_MDC_MD19_KaneGoalSMMF_916_ENG_01.mp4")
    print(f"\n  Phone IP : http://{ip}:{PORT}")
    print("\nPress Ctrl+C to stop.\n")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
