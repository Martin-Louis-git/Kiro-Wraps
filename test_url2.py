"""
Diagnose the exact URL format and find the correct key.
"""
import boto3
import urllib.request
import urllib.error
from dotenv import load_dotenv

load_dotenv()

s3     = boto3.client("s3", region_name="eu-central-1")
BUCKET = "hackathon-data-639901417421"

# List the actual keys in the Goal Clips folder to get exact bytes
paginator = s3.get_paginator("list_objects_v2")
print("=== Exact S3 keys in Goal Clips/ ===")
keys = []
for page in paginator.paginate(
    Bucket=BUCKET,
    Prefix="Challenge 1"   # short prefix to catch both dash variants
):
    for obj in page.get("Contents", []):
        k = obj["Key"]
        if "Goal Clips" in k and k.endswith(".mp4"):
            keys.append(k)
            # Show hex of the dash character
            dash_char = k[10]
            print(f"  key[10]=U+{ord(dash_char):04X}  {k[:80]}")

# Generate a presigned URL for the first key and test it
if keys:
    test_key = keys[0]
    print(f"\nTesting presigned URL for:\n  {test_key}\n")
    url = s3.generate_presigned_url(
        "get_object",
        Params={"Bucket": BUCKET, "Key": test_key},
        ExpiresIn=3600,
    )
    print(f"URL (first 120 chars):\n  {url[:120]}\n")
    try:
        req = urllib.request.Request(url, method="HEAD")
        with urllib.request.urlopen(req, timeout=10) as resp:
            print(f"HTTP {resp.status} — URL works!")
            ct = resp.headers.get("Content-Type", "?")
            cl = resp.headers.get("Content-Length", "?")
            print(f"  Content-Type  : {ct}")
            print(f"  Content-Length: {cl} bytes")
    except urllib.error.HTTPError as e:
        print(f"HTTP {e.code} {e.reason}")
        body = e.read().decode()[:500]
        print(f"Body: {body}")
