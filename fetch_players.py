"""
Fetch and inspect the FC Bayern München players XML (DFL-CLU-00000G)
to understand the player role/position schema.
"""
import boto3
import xml.etree.ElementTree as ET
from dotenv import load_dotenv

load_dotenv()

s3 = boto3.client("s3")
BUCKET = "hackathon-data-639901417421"
BASE = "Challenge 1 \u2013 Build Bundesliga Wrapped/data/feeds-exports-24-25/"

# Bayern ClubId is DFL-CLU-00000G
raw = s3.get_object(
    Bucket=BUCKET,
    Key=BASE + "players/01.05.DFL-CLU-00000G_DFL-SEA-0001K8.xml"
)["Body"].read().decode("utf-8")

print("=== Raw XML (first 3000 chars) ===")
print(raw[:3000])

print("\n=== Parsed Players ===")
root = ET.fromstring(raw)

# Walk all elements to find player nodes
for elem in root.iter():
    if "Player" in elem.tag or "player" in elem.tag:
        print(f"\nTag: {elem.tag}")
        print(f"Attribs: {dict(elem.attrib)}")
        break  # just show first match structure

# Print all players with key fields
players = []
for elem in root.iter():
    attribs = elem.attrib
    if "PlayerId" in attribs or "ObjectId" in attribs:
        players.append(attribs)

print(f"\nTotal player entries found: {len(players)}")
for p in players[:5]:
    print(p)
