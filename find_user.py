"""
Find the user with 33 match-center visits and pull their full record.
Also extract top players from 1K8_Bayern.xml for the 'most-viewed' mapping.
"""
import boto3, json, xml.etree.ElementTree as ET
from dotenv import load_dotenv
load_dotenv()

s3     = boto3.client("s3", region_name="eu-central-1")
BUCKET = "hackathon-data-639901417421"
BASE   = "Challenge 1 \u2013 Build Bundesliga Wrapped/data/"

# ── 1. Find user with 33 match-center visits ──────────────────────────────────
raw   = s3.get_object(Bucket=BUCKET, Key=BASE+"bundesliga_wrapped_challenge_dataset.json")["Body"].read()
users = json.loads(raw)

# screen_view_match_center_total_count == 33
matches = [u for u in users if u.get("screen_view_match_center_total_count") == 33]
print(f"Users with exactly 33 match-center visits: {len(matches)}")
for u in matches[:5]:
    print(json.dumps(u, indent=2, ensure_ascii=False))

# Also find the highest match-center visitor for reference
top = sorted(users, key=lambda u: u.get("screen_view_match_center_total_count") or 0, reverse=True)
print(f"\nTop 3 match-center visitors:")
for u in top[:3]:
    print(f"  {u['user_id'][:20]}  visits={u['screen_view_match_center_total_count']}  club={u['favorite_club']}")

# ── 2. Top players from 1K8_Bayern.xml by goals ───────────────────────────────
raw2  = s3.get_object(Bucket=BUCKET, Key=BASE+"1K8_Bayern.xml")["Body"].read().decode("utf-8")
root  = ET.fromstring(raw2)
team  = root.find("SeasonStatistic/TeamStatistic")

players = []
for ps in team.findall("PlayerStatistic"):
    a = ps.attrib
    players.append({
        "id":    a.get("PlayerId"),
        "name":  a.get("PlayerAlias") or a.get("PlayerLastName"),
        "goals": int(a.get("ShotsAtGoalSuccessfull", 0)),
        "xG":    float(a.get("xG", 0)),
        "passes":int(a.get("PassesSum", 0)),
        "gk":    a.get("GoalKeeper","false").lower() == "true",
        "time":  a.get("PlayingTime",""),
    })

players.sort(key=lambda p: p["goals"], reverse=True)
print("\nTop 10 players by goals (1K8_Bayern.xml):")
for p in players[:10]:
    print(f"  {p['name']:<22} goals={p['goals']:>3}  xG={p['xG']:>6.2f}  passes={p['passes']:>5}")
