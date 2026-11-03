"""
Schema exploration script - fetches and inspects key S3 assets for the
Bundesliga Wrapped challenge.
"""
import boto3
import json
import xml.etree.ElementTree as ET
from dotenv import load_dotenv

load_dotenv()

s3 = boto3.client("s3")
BUCKET = "hackathon-data-639901417421"
BASE = "Challenge 1 \u2013 Build Bundesliga Wrapped/data/"


def get_text(key):
    resp = s3.get_object(Bucket=BUCKET, Key=key)
    return resp["Body"].read().decode("utf-8")


# ── 1. User behaviour dataset ────────────────────────────────────────────────
print("\n" + "=" * 60)
print("1. bundesliga_wrapped_challenge_dataset.json")
print("=" * 60)
raw = get_text(BASE + "bundesliga_wrapped_challenge_dataset.json")
data = json.loads(raw)

if isinstance(data, dict):
    for k, v in data.items():
        suffix = f" (len={len(v)})" if isinstance(v, list) else ""
        print(f"  {k}: {type(v).__name__}{suffix}")
    # Print a sample
    print("\nFull content (first 3000 chars):")
    print(raw[:3000])
elif isinstance(data, list):
    print(f"List of {len(data)} items.")
    if data:
        print(f"First item keys: {list(data[0].keys())}")
        print(json.dumps(data[0], indent=2, default=str)[:3000])


# ── 2. Clubs XML ─────────────────────────────────────────────────────────────
print("\n" + "=" * 60)
print("2. 01.04.Clubs.xml  (first 4000 chars)")
print("=" * 60)
clubs_xml = get_text(BASE + "feeds-exports-24-25/01.04.Clubs.xml")
print(clubs_xml[:4000])


# ── 3. Asset inventory ───────────────────────────────────────────────────────
print("\n" + "=" * 60)
print("3. Asset inventory check")
print("=" * 60)

asset_prefixes = {
    "Goal Clips":        BASE + "260210 Hackathon 2026 Recherche/Goal Clips/",
    "Spiel-Highlights":  BASE + "260210 Hackathon 2026 Recherche/Spiel-Highlights/",
    "Other Single Clips":BASE + "260210 Hackathon 2026 Recherche/Other Single Clips/",
    "SMCS-Beitraege":    BASE + "260210 Hackathon 2026 Recherche/SMCS-Beitr\u00e4ge/",
}

for label, prefix in asset_prefixes.items():
    resp = s3.list_objects_v2(Bucket=BUCKET, Prefix=prefix)
    keys = [o["Key"].split("/")[-1] for o in resp.get("Contents", [])]
    print(f"\n  {label} ({len(keys)} files):")
    for k in keys:
        print(f"    - {k}")

# Check for PlayerStatistic / TeamStatistic XML files
print("\n  Searching for Statistic XML files...")
paginator = s3.get_paginator("list_objects_v2")
stat_files = []
for page in paginator.paginate(Bucket=BUCKET, Prefix=BASE + "feeds-exports-24-25/"):
    for obj in page.get("Contents", []):
        key = obj["Key"]
        fname = key.split("/")[-1]
        if "Statistic" in fname or "statistic" in fname:
            stat_files.append(fname)

if stat_files:
    print(f"  Found {len(stat_files)} statistic files:")
    for f in stat_files[:20]:
        print(f"    - {f}")
else:
    print("  No dedicated Statistic XML files found under feeds-exports-24-25/")
    # List all non-match files
    print("\n  All non-match files under feeds-exports-24-25/:")
    for page in paginator.paginate(Bucket=BUCKET, Prefix=BASE + "feeds-exports-24-25/"):
        for obj in page.get("Contents", []):
            key = obj["Key"]
            if "/matches/" not in key:
                print(f"    - {key.replace(BASE, '')}")
