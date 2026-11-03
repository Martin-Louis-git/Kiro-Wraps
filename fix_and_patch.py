"""
1. List exact S3 keys for Goal Clips to get the real key bytes
2. Generate pre-signed URLs using boto3 (it handles encoding internally)
3. Verify each URL with a HEAD request
4. Patch FootballPitch.tsx with working URLs
"""
import boto3
import urllib.request
import urllib.error
import re
import json
from dotenv import load_dotenv

load_dotenv()

s3     = boto3.client("s3", region_name="eu-central-1")
BUCKET = "hackathon-data-639901417421"
EXPIRES = 43200  # 12 hours

# ── Step 1: Get exact keys from S3 ───────────────────────────────────────────
print("Listing exact S3 keys...")
paginator = s3.get_paginator("list_objects_v2")

goal_keys   = {}   # filename → full S3 key
for page in paginator.paginate(Bucket=BUCKET, Prefix="Challenge 1"):
    for obj in page.get("Contents", []):
        key = obj["Key"]
        if "Goal Clips" in key and key.endswith(".mp4"):
            filename = key.split("/")[-1]
            goal_keys[filename] = key
            print(f"  {filename}")

print(f"\n{len(goal_keys)} clips found.\n")

# ── Step 2: Generate + verify pre-signed URLs ─────────────────────────────────
print("Generating and verifying pre-signed URLs...")
verified: dict[str, str] = {}

for filename, key in goal_keys.items():
    url = s3.generate_presigned_url(
        "get_object",
        Params={"Bucket": BUCKET, "Key": key},
        ExpiresIn=EXPIRES,
    )
    # Verify with HEAD request
    try:
        req = urllib.request.Request(url, method="HEAD")
        with urllib.request.urlopen(req, timeout=10) as resp:
            size_mb = int(resp.headers.get("Content-Length", 0)) / 1_000_000
            print(f"  ✔  {filename[:50]:<50}  {size_mb:.1f} MB")
            verified[filename] = url
    except urllib.error.HTTPError as e:
        print(f"  ✘  HTTP {e.code}  {filename[:50]}")
        body = e.read().decode()[:300]
        print(f"     {body}")
    except Exception as e:
        print(f"  ✘  {filename[:50]}  {e}")

print(f"\n{len(verified)}/{len(goal_keys)} URLs verified.\n")

if not verified:
    print("No working URLs — aborting patch.")
    raise SystemExit(1)

# ── Step 3: Patch FootballPitch.tsx ──────────────────────────────────────────
TSX = r"D:\Softwares\AWS\P\Kiro-Wraps\BundesligaWrapped\FootballPitch.tsx"

with open(TSX, "r", encoding="utf-8") as f:
    src = f.read()

# Build the new PRESIGNED_URLS block
entries = ",\n  ".join(
    f'"{fname}": "{url}"'
    for fname, url in verified.items()
)
new_block = f"const PRESIGNED_URLS: Record<string, string> = {{\n  {entries}\n}};"

# Replace any existing PRESIGNED_URLS block (handles re-runs)
if "const PRESIGNED_URLS" in src:
    src = re.sub(
        r"const PRESIGNED_URLS: Record<string, string> = \{.*?\};",
        new_block,
        src,
        flags=re.DOTALL,
    )
    print("Replaced existing PRESIGNED_URLS block.")
else:
    # First time — also replace the old S3_BASE_URL + clipUrl
    src = re.sub(
        r"// S3 bucket.*?function clipUrl\(filename: string\): string \{[^}]+\}",
        new_block + '\n\n/** Return the pre-signed URL for a clip filename */\nfunction clipUrl(filename: string): string {\n  return PRESIGNED_URLS[filename] ?? "";\n}',
        src,
        flags=re.DOTALL,
    )
    print("Injected PRESIGNED_URLS block (first time).")

with open(TSX, "w", encoding="utf-8") as f:
    f.write(src)

print(f"Saved → {TSX}")

# ── Step 4: Also update the GOAL_CLIPS catalogue keys to match exact filenames
# Print a mapping so we can verify player_id → filename alignment
print("\n── Clip → Player mapping check ──")
PLAYER_KEYWORDS = {
    "DFL-OBJ-J00ZZ3":  ["Kane", "kane"],
    "DFL-OBJ-002GCR":  ["Musiala", "musiala"],
    "DFL-OBJ-002FWZ":  ["Davies", "davies"],
    "DFL-OBJ-0000IA":  ["Muller", "Müller", "muller"],
}
for pid, keywords in PLAYER_KEYWORDS.items():
    matches = [f for f in verified if any(k.lower() in f.lower() for k in keywords)]
    print(f"  {pid}: {matches}")

print("\nDone. Reload the Expo app to test.")
