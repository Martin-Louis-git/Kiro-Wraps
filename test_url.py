"""
Test whether the pre-signed URLs are actually reachable.
Prints HTTP status + first 200 bytes of response.
"""
import urllib.request
import urllib.error
import re

TSX = r"D:\Softwares\AWS\P\Kiro-Wraps\BundesligaWrapped\FootballPitch.tsx"

with open(TSX, encoding="utf-8") as f:
    src = f.read()

# Pull all presigned URLs out of the TSX
urls = re.findall(r'"(https://hackathon-data[^"]+)"', src)
print(f"Found {len(urls)} URLs in FootballPitch.tsx\n")

for url in urls[:3]:   # test first 3
    short = url[:80] + "..."
    try:
        req = urllib.request.Request(url, method="HEAD")
        with urllib.request.urlopen(req, timeout=10) as resp:
            print(f"  HTTP {resp.status}  OK  {short}")
    except urllib.error.HTTPError as e:
        print(f"  HTTP {e.code}  ERROR  {short}")
        print(f"         Reason: {e.reason}")
    except Exception as e:
        print(f"  FAIL  {short}")
        print(f"         {e}")
