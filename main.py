"""
Bundesliga Wrapped — Unified Pipeline Entry Point
==================================================
Runs all five pipeline steps in sequence:

  Step 1  Load user behaviour from S3, show top clubs, resolve target club
  Step 2  Build season summary JSON  (<slug>_season_summary.json)
  Step 3  Verify media assets (Goal Clips, Spiel-Highlights, Other Single Clips)
  Step 4  Generate AI persona via Bedrock + apply persona tagging
  Step 5  (optional) Patch BundesligaWrapped/FootballPitch.tsx with proxy URLs

Usage:
    uv run python main.py --help
    uv run python main.py
    uv run python main.py --club "Borussia Dortmund"
    uv run python main.py --club-id DFL-CLU-000007 --timeline mid-season
    uv run python main.py --club "FC Bayern München" --patch-proxy
"""

from __future__ import annotations

import argparse
import json
import re
import urllib.parse
import xml.etree.ElementTree as ET
from collections import Counter

import boto3
from dotenv import load_dotenv

load_dotenv()

# ── CLI ───────────────────────────────────────────────────────────────────────
parser = argparse.ArgumentParser(
    description="Bundesliga Wrapped — unified pipeline",
    formatter_class=argparse.RawDescriptionHelpFormatter,
)
group = parser.add_mutually_exclusive_group()
group.add_argument("--club",    type=str, help="Club long name, e.g. 'Borussia Dortmund'")
group.add_argument("--club-id", type=str, dest="club_id", help="DFL Club ID, e.g. DFL-CLU-000007")
parser.add_argument("--user-id",  type=str, dest="user_id",  default=None,
                    help="Specific user_id for persona generation")
parser.add_argument("--timeline", choices=["mid-season", "full-season"], default="full-season",
                    help="Season timeline (default: full-season)")
parser.add_argument("--patch-proxy", action="store_true", dest="patch_proxy",
                    help="Patch BundesligaWrapped/FootballPitch.tsx with local proxy URLs")
args = parser.parse_args()

# ── AWS / S3 constants ────────────────────────────────────────────────────────
REGION    = "eu-central-1"
BUCKET    = "hackathon-data-639901417421"
BASE      = "Challenge 1 \u2013 Build Bundesliga Wrapped/data/"
FEEDS     = BASE + "feeds-exports-24-25/"
MEDIA     = BASE + "260210 Hackathon 2026 Recherche/"
SEASON_ID = "DFL-SEA-0001K8"

BEDROCK_MODEL = "eu.anthropic.claude-3-haiku-20240307-v1:0"

POSITION_TO_LINE = {
    "goalkeeper": "Goalkeeper",
    "defense":    "Defense",
    "midfield":   "Midfield",
    "offense":    "Attack",
}

ASSET_FOLDERS = {
    "Goal Clips":         MEDIA + "Goal Clips/",
    "Spiel-Highlights":   MEDIA + "Spiel-Highlights/",
    "Other Single Clips": MEDIA + "Other Single Clips/",
}

# ── AWS clients ───────────────────────────────────────────────────────────────
s3      = boto3.client("s3",              region_name=REGION)
bedrock = boto3.client("bedrock-runtime", region_name=REGION)


# ── Low-level S3 helpers ──────────────────────────────────────────────────────

def s3_text(key: str) -> str:
    return s3.get_object(Bucket=BUCKET, Key=key)["Body"].read().decode("utf-8")


def s3_list(prefix: str) -> list[str]:
    keys: list[str] = []
    paginator = s3.get_paginator("list_objects_v2")
    for page in paginator.paginate(Bucket=BUCKET, Prefix=prefix):
        for obj in page.get("Contents", []):
            keys.append(obj["Key"])
    return keys


# ── resolve_club ──────────────────────────────────────────────────────────────

def resolve_club(club_name: str | None, club_id: str | None) -> dict:
    clubs_xml  = s3_text(FEEDS + "01.04.Clubs.xml")
    clubs_root = ET.fromstring(clubs_xml)
    all_clubs  = [c.attrib for c in clubs_root.iter("Club")]

    if not club_name and not club_id:
        print("  No club specified — detecting from user behaviour data …")
        raw    = s3_text(BASE + "bundesliga_wrapped_challenge_dataset.json")
        rows   = json.loads(raw)
        counts = Counter(r["favorite_club"] for r in rows if r.get("favorite_club"))
        club_name = counts.most_common(1)[0][0]
        print(f"  Auto-detected top club: {club_name}")

    for c in all_clubs:
        if club_id and c.get("ClubId") == club_id:
            return c
        if club_name and (
            c.get("LongName") == club_name
            or c.get("ClubName", "").startswith(club_name)
            or club_name in c.get("ClubName", "")
        ):
            return c

    raise ValueError(f"Club not found: club_name={club_name!r}, club_id={club_id!r}")


# ── build_season_summary ──────────────────────────────────────────────────────

def build_season_summary(club_meta: dict) -> tuple[dict, str]:
    club_id    = club_meta["ClubId"]
    club_name  = club_meta.get("LongName") or club_meta.get("ClubName", club_id)
    club_code  = club_meta.get("ThreeLetterCode", club_id[-3:])
    club_color = club_meta.get("ClubColorOneRGB", "#dc0a2d")

    # Player role mapping
    players_xml  = s3_text(FEEDS + f"players/01.05.{club_id}_{SEASON_ID}.xml")
    players_root = ET.fromstring(players_xml)
    player_line: dict[str, str] = {}

    for obj in players_root.iter("Object"):
        a = obj.attrib
        if a.get("Type") != "player":
            continue
        pid  = a["ObjectId"]
        pos  = a.get("PlayingPositionEnglish", "").lower()
        player_line[pid] = POSITION_TO_LINE.get(pos, "Unknown")

    print(f"  {len(player_line)} players mapped across {len(set(player_line.values()))} lines")

    # Find SeasonStatistic XML
    print("  Searching for SeasonStatistic XML …")
    stat_key: str | None = None
    paginator = s3.get_paginator("list_objects_v2")
    for page in paginator.paginate(Bucket=BUCKET, Prefix=BASE):
        for obj in page.get("Contents", []):
            key   = obj["Key"]
            fname = key.split("/")[-1]
            if (fname.endswith(".xml")
                    and "feeds-exports" not in key
                    and "Recherche"     not in key
                    and "documentation" not in key):
                try:
                    raw = s3_text(key)
                    if f'TeamId="{club_id}"' in raw:
                        stat_key = key
                        print(f"  Found: {fname}")
                        break
                except Exception:
                    pass
        if stat_key:
            break

    if not stat_key:
        raise FileNotFoundError(f"No SeasonStatistic XML found for {club_id}.")

    stats_xml   = s3_text(stat_key)
    stats_root  = ET.fromstring(stats_xml)
    season_stat = stats_root.find("SeasonStatistic")
    team_stat   = season_stat.find("TeamStatistic")

    # Aggregate per-line totals
    line_totals: dict[str, dict] = {
        line: {"Passes": 0.0, "Goals": 0.0, "xG": 0.0, "Saves": 0.0}
        for line in ["Goalkeeper", "Defense", "Midfield", "Attack"]
    }
    player_details: list[dict] = []
    unmapped: list[str] = []

    for ps in team_stat.findall("PlayerStatistic"):
        a   = ps.attrib
        pid = a.get("PlayerId", "")

        if pid in player_line:
            line = player_line[pid]
        elif a.get("GoalKeeper", "false").lower() == "true":
            line = "Goalkeeper"
        else:
            unmapped.append(a.get("PlayerAlias") or pid)
            line = "Unknown"

        passes = float(a.get("PassesSum",              0))
        goals  = float(a.get("ShotsAtGoalSuccessfull", 0))
        xg     = float(a.get("xG",                     0))
        saves  = float(a.get("GoalkeeperSaves",         0))

        if line in line_totals:
            line_totals[line]["Passes"] += passes
            line_totals[line]["Goals"]  += goals
            line_totals[line]["xG"]     += xg
            line_totals[line]["Saves"]  += saves

        player_details.append({
            "player_id":    pid,
            "name":         a.get("PlayerAlias") or a.get("PlayerLastName"),
            "line":         line,
            "playing_time": a.get("PlayingTime"),
            "passes":       int(passes),
            "goals":        int(goals),
            "xG":           round(xg, 4),
            "saves":        int(saves),
            "goalkeeper":   a.get("GoalKeeper", "false").lower() == "true",
        })

    for line in line_totals:
        line_totals[line]["xG"]     = round(line_totals[line]["xG"], 2)
        line_totals[line]["Passes"] = int(line_totals[line]["Passes"])
        line_totals[line]["Goals"]  = int(line_totals[line]["Goals"])
        line_totals[line]["Saves"]  = int(line_totals[line]["Saves"])

    team_summary = {
        "team":           team_stat.attrib.get("TeamName", club_name),
        "club_id":        club_id,
        "club_code":      club_code,
        "club_color":     club_color,
        "matches_played": int(team_stat.attrib.get("MatchesPlayedTracking", 0)),
        "total_passes":   int(team_stat.attrib.get("PassesSum",              0)),
        "total_goals":    int(team_stat.attrib.get("ShotsAtGoalSuccessfull", 0)),
        "total_xG":       float(team_stat.attrib.get("xG",                  0)),
        "total_saves":    int(team_stat.attrib.get("GoalkeeperSaves",        0)),
        "goals_conceded": int(team_stat.attrib.get("GoalsConceded",          0)),
        "clean_sheets":   int(team_stat.attrib.get("CleanSheets",            0)),
        "xG_efficiency":  float(team_stat.attrib.get("xGEfficiency",         0)),
    }

    output: dict = {
        "meta": {
            "club":       club_name,
            "club_id":    club_id,
            "club_code":  club_code,
            "club_color": club_color,
            "season":     season_stat.attrib.get("Season", "2024/2025"),
            "source":     stat_key.split("/")[-1],
            "stat_notes": {
                "Passes": "PassesSum — total passes attempted",
                "Goals":  "ShotsAtGoalSuccessfull — goals scored",
                "xG":     "xG — expected goals",
                "Saves":  "GoalkeeperSaves — shots saved (GK only)",
            },
        },
        "team_totals": team_summary,
        "by_line":     line_totals,
        "players":     sorted(player_details, key=lambda p: (p["line"], -p["passes"])),
    }

    if unmapped:
        output["meta"]["unmapped_players"] = unmapped
        print(f"  ⚠  {len(unmapped)} unmapped players")

    slug     = re.sub(r"[^a-z0-9]+", "_", club_name.lower()).strip("_")
    out_path = f"{slug}_season_summary.json"
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(output, f, indent=2, ensure_ascii=False)

    print(f"  Saved → {out_path}")
    return output, out_path


# ── Persona tagging ───────────────────────────────────────────────────────────

def derive_persona_tag(user: dict) -> str:
    """
    Rule-based persona tag from user behaviour counts.
      screen_view_match_center_total_count > 30  → "Tactical Mastermind"
      video/article dominant                     → "Superfan"
      stats dominant                             → "Stats Analyst"
      lineups dominant                           → "Formation Fanatic"
      else                                       → "Casual Fan"
    """
    mc_total   = user.get("screen_view_match_center_total_count", 0) or 0
    mc_stats   = user.get("screen_view_match_center_stats_count", 0) or 0
    mc_lineups = user.get("screen_view_match_center_lineups_count", 0) or 0
    mc_ticker  = user.get("screen_view_match_center_ticker_count", 0) or 0
    media      = (user.get("video_view_count", 0) or 0) + (user.get("article_view_count", 0) or 0)

    if mc_total > 30:
        return "Tactical Mastermind"

    dominant = max(
        ("media",   media),
        ("stats",   mc_stats),
        ("lineups", mc_lineups),
        ("ticker",  mc_ticker),
        key=lambda x: x[1],
    )
    if dominant[1] == 0:
        return "Casual Fan"

    return {"media": "Superfan", "stats": "Stats Analyst",
            "lineups": "Formation Fanatic", "ticker": "Casual Fan"}[dominant[0]]


def generate_ai_persona(user: dict, season_data: dict, timeline_label: str) -> dict:
    club_name  = season_data.get("meta", {}).get("club", "FC Bayern München")
    team_xg    = season_data.get("team_totals", {}).get("xG_efficiency", 0.0)
    players    = sorted(season_data.get("players", []),
                        key=lambda p: p.get("goals", 0), reverse=True)
    top_player = players[0] if players else {}
    persona_tag = derive_persona_tag(user)

    mc_total   = user.get("screen_view_match_center_total_count", 0) or 0
    mc_stats   = user.get("screen_view_match_center_stats_count", 0) or 0
    mc_lineups = user.get("screen_view_match_center_lineups_count", 0) or 0
    mc_ticker  = user.get("screen_view_match_center_ticker_count", 0) or 0

    prompt = (
        "Write a 2-sentence fan persona bio for a Bundesliga app user. "
        "Be punchy, specific, and use football language. No quotes.\n"
        f"Persona title: {persona_tag}\n"
        f"Favourite club: {club_name}\n"
        f"Age group: {user.get('age_group','Unknown')}, "
        f"Country: {user.get('country','Unknown')}, "
        f"Platform: {user.get('platform','iOS')}\n"
        f"Match center visits: {mc_total} "
        f"(stats: {mc_stats}, lineups: {mc_lineups}, ticker: {mc_ticker})\n"
        f"Most-followed player: {top_player.get('name','Harry Kane')} "
        f"({top_player.get('goals',0)} goals, xG {top_player.get('xG',0):.2f})\n"
        f"Team xG efficiency: +{team_xg:.2f}\n"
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
        print(f"  ⚠  Bedrock error: {exc}")
        bio = (
            f"A dedicated {club_name} supporter who lives and breathes every match. "
            f"Their app behaviour puts them firmly in the {persona_tag} camp."
        )

    return {
        "persona_tag":   persona_tag,
        "persona_bio":   bio,
        "timeline":      timeline_label,
        "top_player": {
            "player_id": top_player.get("player_id", ""),
            "name":      top_player.get("name", ""),
            "goals":     top_player.get("goals", 0),
            "xG":        round(top_player.get("xG", 0), 2),
            "passes":    top_player.get("passes", 0),
        },
        "match_visits":  mc_total,
        "stats_views":   mc_stats,
        "lineups_views": mc_lineups,
        "ticker_views":  mc_ticker,
        "age_group":     user.get("age_group", "Unknown"),
        "country":       user.get("country", "Unknown"),
        "favorite_club": club_name,
        "platform":      user.get("platform", "iOS"),
        "xG_efficiency": team_xg,
    }


# ── patch_proxy_urls (inlined) ────────────────────────────────────────────────

_PROXY_LOCAL_IP = "192.168.178.37"
_PROXY_PORT     = 8765
_PROXY_BASE_URL = f"http://{_PROXY_LOCAL_IP}:{_PROXY_PORT}/play/"
_TSX_PATH       = r"D:\Softwares\AWS\P\Kiro-Wraps\BundesligaWrapped\FootballPitch.tsx"

_CLIP_FILES = [
    "2425_MDC_MD19_KaneGoalSMMF_916_ENG_01.mp4",
    "9x16_Kane Hat-Trick MDC_VJ_DIR_F\u00dcR_241021_4246883.mp4",
    "9x16_MDC_Kane_ClassicalMusic_VJ_DIR_FIS_251124_4311638.mp4",
    "9x16_MDC_Kane_VJ_DIR_FIS_251124_4311639.mp4",
    "9x16_GoalMusiala_VJ_DIR_HED_250224_MDF_4486194.mp4",
    "9x16_JamalMusialaGoalSMMF_VJ_DIR_GOL_241223_MDF_4373229.mp4",
    "9x16_MD10-MusialaGoal_VJ_DIR_FIS_241111_4291283.mp4",
    "9x16_DaviesGoalMD15_VJ_DIR_GOL_241223_03_MDF_4372981.mp4",
    "9x16_ThomasMullerGoalMD2_VJ_DIR_GOL_020924_4165454.mp4",
]


def patch_proxy_urls() -> None:
    entries = ",\n  ".join(
        f'"{f}": "{_PROXY_BASE_URL}{urllib.parse.quote(f)}"'
        for f in _CLIP_FILES
    )
    new_block = f"const PRESIGNED_URLS: Record<string, string> = {{\n  {entries}\n}};"

    with open(_TSX_PATH, "r", encoding="utf-8") as fh:
        src = fh.read()

    src = re.sub(
        r"const PRESIGNED_URLS: Record<string, string> = \{.*?\};",
        new_block,
        src,
        flags=re.DOTALL,
    )

    with open(_TSX_PATH, "w", encoding="utf-8") as fh:
        fh.write(src)

    print(f"  Patched {_TSX_PATH}")
    for f in _CLIP_FILES:
        print(f"    {_PROXY_BASE_URL}{urllib.parse.quote(f)[:70]}")


# ── Pipeline steps ────────────────────────────────────────────────────────────

def step1_load_user_behaviour(
    club_arg: str | None,
    club_id_arg: str | None,
    user_id_arg: str | None,
) -> tuple[str | None, str | None, dict | None]:
    print("\n" + "=" * 62)
    print("STEP 1 — Load User Behaviour & Resolve Target Club")
    print("=" * 62)

    raw  = s3_text(BASE + "bundesliga_wrapped_challenge_dataset.json")
    rows: list[dict] = json.loads(raw)

    club_counts = Counter(r["favorite_club"] for r in rows if r.get("favorite_club"))
    print(f"  Total user records : {len(rows)}")
    print(f"  Unique clubs       : {len(club_counts)}")
    print("\n  Top 10 favorite clubs:")
    for rank, (club, count) in enumerate(club_counts.most_common(10), 1):
        marker = " ◀ top" if rank == 1 else ""
        print(f"    {rank:>2}. {club:<38} {count:>5} users{marker}")

    if club_arg:
        resolved_name, resolved_id = club_arg, None
        print(f"\n  ✔  Using --club: {resolved_name}")
    elif club_id_arg:
        resolved_name, resolved_id = None, club_id_arg
        print(f"\n  ✔  Using --club-id: {resolved_id}")
    else:
        resolved_name = club_counts.most_common(1)[0][0]
        resolved_id   = None
        print(f"\n  ✔  Auto-resolved top club: {resolved_name}")

    sample_user: dict | None = None
    if user_id_arg:
        matches = [r for r in rows if str(r.get("user_id")) == user_id_arg]
        sample_user = matches[0] if matches else None
        if sample_user:
            print(f"  ✔  Found user_id={user_id_arg}")
        else:
            print(f"  ⚠  user_id={user_id_arg} not found — will use first club member")

    if sample_user is None:
        target_name = resolved_name or ""
        for r in rows:
            if target_name and target_name in r.get("favorite_club", ""):
                sample_user = r
                break
        if sample_user is None and rows:
            sample_user = rows[0]
        if sample_user:
            print(f"  ✔  Sample user: id={sample_user.get('user_id')}  "
                  f"club={sample_user.get('favorite_club')}")

    return resolved_name, resolved_id, sample_user


def step2_build_summary(club_name: str | None, club_id: str | None) -> tuple[dict, str, dict]:
    print("\n" + "=" * 62)
    print("STEP 2 — Build Season Summary")
    print("=" * 62)

    club_meta = resolve_club(club_name, club_id)
    cname = club_meta.get("LongName") or club_meta.get("ClubName", club_meta["ClubId"])
    print(f"  Club   : {cname}  ({club_meta.get('ThreeLetterCode', '')})")
    print(f"  ClubId : {club_meta['ClubId']}")
    print(f"  Color  : {club_meta.get('ClubColorOneRGB', '#dc0a2d')}")

    season_data, out_path = build_season_summary(club_meta)

    print(f"\n  {'Line':<12}  {'Passes':>8}  {'Goals':>6}  {'xG':>8}  {'Saves':>6}")
    print(f"  {'-'*12}  {'-'*8}  {'-'*6}  {'-'*8}  {'-'*6}")
    for line in ["Goalkeeper", "Defense", "Midfield", "Attack"]:
        t = season_data["by_line"][line]
        print(f"  {line:<12}  {t['Passes']:>8,}  {t['Goals']:>6}  {t['xG']:>8.2f}  {t['Saves']:>6}")
    tt = season_data["team_totals"]
    print(f"\n  xG Efficiency : {tt['xG_efficiency']:+.2f}")
    print(f"  Clean sheets  : {tt['clean_sheets']} / {tt['matches_played']}")

    return season_data, out_path, club_meta


def step3_verify_assets() -> dict[str, int]:
    print("\n" + "=" * 62)
    print("STEP 3 — Verify Media Assets")
    print("=" * 62)

    counts: dict[str, int] = {}
    for label, prefix in ASSET_FOLDERS.items():
        keys  = s3_list(prefix)
        files = [k.split("/")[-1] for k in keys if k.split("/")[-1]]
        counts[label] = len(files)
        status = "✔" if files else "✘  (empty)"
        print(f"\n  {status}  {label} — {len(files)} file(s)")
        for f in files[:6]:
            print(f"       {f}")
        if len(files) > 6:
            print(f"       … and {len(files) - 6} more")

    return counts


def step4_generate_persona(
    sample_user: dict,
    season_data: dict,
    timeline: str,
) -> dict:
    print("\n" + "=" * 62)
    print("STEP 4 — Generate AI Persona")
    print("=" * 62)

    timeline_label = "Herbstmeisterschaft" if timeline == "mid-season" else "End of Season"
    print(f"  Timeline : {timeline_label}")
    print(f"  User     : id={sample_user.get('user_id')}  "
          f"club={sample_user.get('favorite_club')}")

    persona_tag = derive_persona_tag(sample_user)
    print(f"  Persona tag (rule-based): {persona_tag}")
    print("  Calling Bedrock for bio …")

    persona = generate_ai_persona(sample_user, season_data, timeline_label)

    print(f"\n  Persona tag : {persona['persona_tag']}")
    print(f"  Timeline    : {persona['timeline']}")
    print(f"  Bio preview : {persona['persona_bio'][:120]}…")

    # Bake into season_data.meta
    season_data["meta"]["ai_persona"] = persona["persona_tag"]
    season_data["meta"]["timeline"]   = persona["timeline"]

    return persona


def step5_patch_proxy() -> None:
    print("\n" + "=" * 62)
    print("STEP 5 — Patch Proxy URLs in FootballPitch.tsx")
    print("=" * 62)
    patch_proxy_urls()


def print_summary(
    club_meta: dict,
    out_path: str,
    asset_counts: dict[str, int],
    persona: dict,
    patched_proxy: bool,
) -> None:
    club_name = club_meta.get("LongName") or club_meta.get("ClubName", "")
    print("\n" + "=" * 62)
    print("PIPELINE COMPLETE — Summary")
    print("=" * 62)
    print(f"  {'Club':<28} {club_name}")
    print(f"  {'Season summary':<28} {out_path}")
    print(f"  {'Timeline':<28} {persona['timeline']}")
    print(f"  {'AI Persona tag':<28} {persona['persona_tag']}")
    print()
    print(f"  {'Asset':<28} {'Files':>6}")
    print(f"  {'-'*28}  {'-'*6}")
    for label, count in asset_counts.items():
        status = "✔" if count else "✘"
        print(f"  {status}  {label:<26} {count:>6}")
    print()
    if patched_proxy:
        print("  ✔  FootballPitch.tsx patched with proxy URLs")
    else:
        print("  –  FootballPitch.tsx not patched (use --patch-proxy to enable)")
    print()


# ── Main ──────────────────────────────────────────────────────────────────────

if __name__ == "__main__":
    club_name, club_id, sample_user = step1_load_user_behaviour(
        args.club, args.club_id, args.user_id
    )

    season_data, out_path, club_meta = step2_build_summary(club_name, club_id)

    asset_counts = step3_verify_assets()

    if sample_user is None:
        sample_user = {"favorite_club": club_meta.get("LongName", "")}
    persona = step4_generate_persona(sample_user, season_data, args.timeline)

    # Persist updated JSON (now includes meta.ai_persona + meta.timeline)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(season_data, f, indent=2, ensure_ascii=False)
    print(f"\n  Updated {out_path} with ai_persona + timeline metadata.")

    if args.patch_proxy:
        step5_patch_proxy()

    print_summary(
        club_meta=club_meta,
        out_path=out_path,
        asset_counts=asset_counts,
        persona=persona,
        patched_proxy=args.patch_proxy,
    )
