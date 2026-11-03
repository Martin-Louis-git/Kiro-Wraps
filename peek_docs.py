"""
Read the DATA_REFERENCE.md and inspect 1K8_Bayern.xml - these likely
explain where stats actually live.
"""
import boto3
from dotenv import load_dotenv
import xml.etree.ElementTree as ET

load_dotenv()

s3 = boto3.client("s3")
BUCKET = "hackathon-data-639901417421"
ROOT   = "Challenge 1 \u2013 Build Bundesliga Wrapped/"

# 1. DATA_REFERENCE.md
ref = s3.get_object(Bucket=BUCKET, Key=ROOT + "documentation/DATA_REFERENCE.md")["Body"].read().decode("utf-8")
with open("DATA_REFERENCE.md", "w", encoding="utf-8") as f:
    f.write(ref)
print("=== DATA_REFERENCE.md ===")
print(ref)

# 2. 1K8_Bayern.xml - tags + first 6000 chars
raw = s3.get_object(Bucket=BUCKET, Key=ROOT + "data/1K8_Bayern.xml")["Body"].read().decode("utf-8")
with open("1K8_Bayern.xml", "w", encoding="utf-8") as f:
    f.write(raw)

root = ET.fromstring(raw)
tags = sorted({el.tag for el in root.iter()})
print(f"\n=== 1K8_Bayern.xml ===")
print(f"Size: {len(raw)} chars")
print(f"Tags: {tags}")
print("\nFirst 6000 chars:")
print(raw[:6000])
