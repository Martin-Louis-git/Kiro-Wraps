"""
Bundesliga Wrapped — Season Summary Builder
============================================
Fully club-agnostic. Pass any Bundesliga club via --club or --club-id.

Usage:
    python build_season_summary.py                        # auto: top club from user data
    python build_season_summary.py --club "Borussia Dortmund"
    python build_season_summary.py --club-id DFL-CLU-000007
    python build_season_summary.py --club "FC Bayern München" --out my_output.json

Sources:
    SeasonStatistic XML  →  s3://<bucket>/data/<ClubCode>_<SeasonId>.xml
    Players XML          →  s3://<bucket>/data/feeds-exports-24-25/players/01.05.<ClubId>_<SeasonId>.xml
    Clubs XML            →  s3://<bucket>/data/feeds-exports-24-25/01.04.Clubs.xml
    User behaviour JSON  →  s3://<bucket>/data/bundesliga_wrapped_challenge_dataset.json
"""

import argparse
import json
import re
import xml.etree.ElementTree as ET
from collections import Counter
from dotenv import load_dotenv
import boto3

load_dotenv()

# ── CLI ───────────────────────────────────────────────────────────────────────
parser = argparse.ArgumentParser(description="Build a club season summary JSON.")
group  = parser.add_mutually_exclusive_group()
group.add_argument("--club",    type=str, help="Club long name, e.g. 'Borussia Dortmund'")
group.add_argument("--club-id", type=str, help="DFL Club ID, e.g. DFL-CLU-000007")
parser.add_argument("--out",    type=str, default=None, help="Output JSON path (default: <slug>_season_summary.json)")
args = parser.parse_args()

# ── AWS ───────────────────────────────────────────────────────────────────────
s3     = boto3.client("s3", region_name="eu-central-1")
BUCKET = "hackathon-data-639901417421"
BASE   = "Challenge 1 \u2013 Build Bundesliga Wrapped/data/"
FEEDS  = BASE + "feeds-exports-24-25/"
SEASON_ID = "DFL-SEA-0001K8"

POSITION_TO_LINE = {
    "goalkeeper": "Goalkeeper",
    "defense":    "Defense",
    "midfield":   "Midfield",
    "offense":    "Attack",
}


def fetch(key: str) -> str:
    return s3.get_object(Bucket=BUCKET, Key=key)["Body"].read().decode("utf-8")


# ── Step 0: Resolve club ──────────────────────────────────────────────────────
def resolve_club(club_name: str | None, club_id: str | None) -> dict:
    """
    Return a dict with all club metadata from 01.04.Clubs.xml.
    If neither arg is given, use the most common favorite_club in user data.
    """
    clubs_xml  = fetch(FEEDS + "01.04.Clubs.xml")
    clubs_root = ET.fromstring(clubs_xml)
    all_clubs  = [c.attrib for c in clubs_root.iter("Club")]

    # Auto-detect from user data if nothing specified
    if not club_name and not club_id:
        print("No club specified — detecting from user behaviour data …")
        raw   = fetch(BASE + "bundesliga_wrapped_challenge_dataset.json")
        rows  = json.loads(raw)
        counts = Counter(r["favorite_club"] for r in rows if r.get("favorite_club"))
        club_name = counts.most_common(1)[0][0]
        print(f"  Top club: {club_name}")

    # Match by ID first, then by LongName / ClubName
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


print("\n" + "=" * 60)
print("Bundesliga Wrapped — Season Summary Builder")
print("=" * 60)

club_meta = resolve_club(args.club, args.club_id)
CLUB_ID   = club_meta["ClubId"]
CLUB_NAME = club_meta.get("LongName") or club_meta.get("ClubName", CLUB_ID)
CLUB_CODE = club_meta.get("ThreeLetterCode", CLUB_ID[-3:])

# Club colors from XML (primary kit color)
CLUB_COLOR_HEX = club_meta.get("ClubColorOneRGB", "#dc0a2d")

print(f"  Club     : {CLUB_NAME}  ({CLUB_CODE})")
print(f"  ClubId   : {CLUB_ID}")
print(f"  Color    : {CLUB_COLOR_HEX}")

# ── Step 1: Player role mapping ───────────────────────────────────────────────
print("\nLoading player role mapping …")
players_xml  = fetch(FEEDS + f"players/01.05.{CLUB_ID}_{SEASON_ID}.xml")
players_root = ET.fromstring(players_xml)

player_line: dict[str, str] = {}
player_meta: dict[str, dict] = {}

for obj in players_root.iter("Object"):
    a = obj.attrib
    if a.get("Type") != "player":
        continue
    pid  = a["ObjectId"]
    pos  = a.get("PlayingPositionEnglish", "").lower()
    line = POSITION_TO_LINE.get(pos, "Unknown")
    player_line[pid] = line
    player_meta[pid] = {
        "name":     a.get("Alias") or a.get("Name"),
        "shirt":    a.get("ShirtNumber"),
        "position": a.get("PlayingPositionEnglish"),
        "line":     line,
    }

print(f"  {len(player_line)} players mapped across {len(set(player_line.values()))} lines")

# ── Step 2: Find and parse the SeasonStatistic XML ───────────────────────────
# The file is named like "1K8_Bayern.xml" — pattern: <SeasonCode>_<ClubShortName>.xml
# We search for it by listing the bucket rather than guessing the name.
print("\nSearching for SeasonStatistic XML …")
paginator = s3.get_paginator("list_objects_v2")
stat_key  = None
for page in paginator.paginate(Bucket=BUCKET, Prefix=BASE):
    for obj in page.get("Contents", []):
        key = obj["Key"]
        fname = key.split("/")[-1]
        # Match files that contain the season ID fragment and end in .xml
        # but are NOT in feeds-exports or media subfolders
        if (fname.endswith(".xml")
                and "feeds-exports" not in key
                and "Recherche" not in key
                and "documentation" not in key):
            # Verify it actually contains this club's stats by peeking at TeamId
            try:
                raw = fetch(key)
                if f'TeamId="{CLUB_ID}"' in raw:
                    stat_key = key
                    print(f"  Found: {fname}")
                    break
            except Exception:
                pass
    if stat_key:
        break

if not stat_key:
    raise FileNotFoundError(
        f"No SeasonStatistic XML found for {CLUB_ID}. "
        "The bucket may only contain Bayern data for this hackathon."
    )

stats_xml  = fetch(stat_key)
stats_root = ET.fromstring(stats_xml)
season_stat = stats_root.find("SeasonStatistic")
team_stat   = season_stat.find("TeamStatistic")

# ── Step 3: Aggregate per-line totals ─────────────────────────────────────────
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

# ── Step 4: Team totals ───────────────────────────────────────────────────────
team_summary = {
    "team":           team_stat.attrib.get("TeamName", CLUB_NAME),
    "club_id":        CLUB_ID,
    "club_code":      CLUB_CODE,
    "club_color":     CLUB_COLOR_HEX,
    "matches_played": int(team_stat.attrib.get("MatchesPlayedTracking", 0)),
    "total_passes":   int(team_stat.attrib.get("PassesSum",              0)),
    "total_goals":    int(team_stat.attrib.get("ShotsAtGoalSuccessfull", 0)),
    "total_xG":       float(team_stat.attrib.get("xG",                  0)),
    "total_saves":    int(team_stat.attrib.get("GoalkeeperSaves",        0)),
    "goals_conceded": int(team_stat.attrib.get("GoalsConceded",          0)),
    "clean_sheets":   int(team_stat.attrib.get("CleanSheets",            0)),
    "xG_efficiency":  float(team_stat.attrib.get("xGEfficiency",         0)),
}

# ── Step 5: Assemble output ───────────────────────────────────────────────────
output = {
    "meta": {
        "club":     CLUB_NAME,
        "club_id":  CLUB_ID,
        "club_code":CLUB_CODE,
        "club_color": CLUB_COLOR_HEX,
        "season":   season_stat.attrib.get("Season", "2024/2025"),
        "source":   stat_key.split("/")[-1],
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
    print(f"  ⚠  {len(unmapped)} unmapped players: {unmapped}")

# ── Step 6: Save ──────────────────────────────────────────────────────────────
slug     = re.sub(r"[^a-z0-9]+", "_", CLUB_NAME.lower()).strip("_")
out_path = args.out or f"{slug}_season_summary.json"

with open(out_path, "w", encoding="utf-8") as f:
    json.dump(output, f, indent=2, ensure_ascii=False)

print(f"\nSaved → {out_path}")
print("\n" + "=" * 60)
print(f"{CLUB_NAME} — 2024/25 Season Summary")
print("=" * 60)
print(f"  {'Line':<12}  {'Passes':>8}  {'Goals':>6}  {'xG':>8}  {'Saves':>6}")
print(f"  {'-'*12}  {'-'*8}  {'-'*6}  {'-'*8}  {'-'*6}")
for line in ["Goalkeeper", "Defense", "Midfield", "Attack"]:
    t = line_totals[line]
    print(f"  {line:<12}  {t['Passes']:>8,}  {t['Goals']:>6}  {t['xG']:>8.2f}  {t['Saves']:>6}")
print(f"\n  xG Efficiency : {team_summary['xG_efficiency']:+.2f}")
print(f"  Clean sheets  : {team_summary['clean_sheets']} / {team_summary['matches_played']}")
