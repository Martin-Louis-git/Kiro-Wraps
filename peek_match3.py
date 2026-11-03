"""
Write the Bayern match XML to a local file so we can inspect it properly.
"""
import boto3
from dotenv import load_dotenv

load_dotenv()

s3 = boto3.client("s3")
BUCKET = "hackathon-data-639901417421"
KEY    = "Challenge 1 \u2013 Build Bundesliga Wrapped/data/feeds-exports-24-25/matches/DFL-MAT-J0403A.xml"

raw = s3.get_object(Bucket=BUCKET, Key=KEY)["Body"].read().decode("utf-8")

with open("sample_match.xml", "w", encoding="utf-8") as f:
    f.write(raw)

print(f"Written {len(raw)} chars to sample_match.xml")
print("All XML tags found:")
import xml.etree.ElementTree as ET
root = ET.fromstring(raw)
tags = set()
for el in root.iter():
    tags.add(el.tag)
for t in sorted(tags):
    print(" ", t)
