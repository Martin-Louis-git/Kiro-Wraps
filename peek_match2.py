"""
Peek deeper into a match XML - find the statistics section.
Also find a match where Bayern (DFL-CLU-00000G) actually played.
"""
import boto3
import xml.etree.ElementTree as ET
from dotenv import load_dotenv

load_dotenv()

s3 = boto3.client("s3")
BUCKET = "hackathon-data-639901417421"
FEEDS  = "Challenge 1 \u2013 Build Bundesliga Wrapped/data/feeds-exports-24-25/matches/"
BAYERN = "DFL-CLU-00000G"

# First find a Bayern match
paginator = s3.get_paginator("list_objects_v2")
bayern_match_key = None
for page in paginator.paginate(Bucket=BUCKET, Prefix=FEEDS):
    for obj in page.get("Contents", []):
        key = obj["Key"]
        raw = s3.get_object(Bucket=BUCKET, Key=key)["Body"].read().decode("utf-8")
        if BAYERN in raw:
            bayern_match_key = key
            break
    if bayern_match_key:
        break

print(f"Found Bayern match: {bayern_match_key}")
print("\n--- Full XML ---")
print(raw)
