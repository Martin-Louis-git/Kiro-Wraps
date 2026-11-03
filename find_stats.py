"""
Scan ALL S3 keys under the challenge prefix to find statistics files.
Also sample a few match XMLs to see if any have stats embedded.
"""
import boto3
from dotenv import load_dotenv
import xml.etree.ElementTree as ET

load_dotenv()

s3 = boto3.client("s3")
BUCKET  = "hackathon-data-639901417421"
ROOT    = "Challenge 1 \u2013 Build Bundesliga Wrapped/"
FEEDS   = ROOT + "data/feeds-exports-24-25/"
BAYERN  = "DFL-CLU-00000G"

paginator = s3.get_paginator("list_objects_v2")

# 1. List EVERYTHING under the challenge root (non-media)
print("=== All non-mp4 keys ===")
all_keys = []
for page in paginator.paginate(Bucket=BUCKET, Prefix=ROOT):
    for obj in page.get("Contents", []):
        k = obj["Key"]
        if not k.endswith(".mp4"):
            all_keys.append(k)
            print(k.replace(ROOT, ""))

# 2. Sample 5 different match XMLs and list their unique tags
print("\n=== Tags in first 5 match XMLs ===")
match_keys = [k for k in all_keys if "/matches/" in k][:5]
for key in match_keys:
    raw = s3.get_object(Bucket=BUCKET, Key=key)["Body"].read().decode("utf-8")
    root = ET.fromstring(raw)
    tags = sorted({el.tag for el in root.iter()})
    fname = key.split("/")[-1]
    has_bayern = BAYERN in raw
    print(f"\n  {fname}  (Bayern={has_bayern})  tags: {tags}")

# 3. Check if any match XML has a Statistics or Event tag
print("\n=== Scanning for Stats/Event tags in ALL match XMLs ===")
stat_tags = {"Statistics", "Statistic", "PlayerStatistic", "TeamStatistic",
             "Event", "Events", "Goals", "Goal", "xG", "Passes", "Saves"}
found = {}
for page in paginator.paginate(Bucket=BUCKET, Prefix=FEEDS + "matches/"):
    for obj in page.get("Contents", []):
        key = obj["Key"]
        raw = s3.get_object(Bucket=BUCKET, Key=key)["Body"].read().decode("utf-8")
        root_el = ET.fromstring(raw)
        tags = {el.tag for el in root_el.iter()}
        hits = tags & stat_tags
        if hits:
            found[key.split("/")[-1]] = hits
            print(f"  {key.split('/')[-1]}: {hits}")

if not found:
    print("  No statistics tags found in any match XML.")
    print("  These XMLs contain only lineup/team information.")
