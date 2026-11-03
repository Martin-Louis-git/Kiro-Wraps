"""
Replace all S3/presigned URLs in FootballPitch.tsx with local proxy URLs.
"""
import re, urllib.parse

LOCAL_IP   = "192.168.178.37"
PORT       = 8765
PROXY_BASE = f"http://{LOCAL_IP}:{PORT}/play/"

TSX = r"D:\Softwares\AWS\P\Kiro-Wraps\BundesligaWrapped\FootballPitch.tsx"

CLIP_FILES = [
    "2425_MDC_MD19_KaneGoalSMMF_916_ENG_01.mp4",
    "9x16_Kane Hat-Trick MDC_VJ_DIR_F\u00dcR_241021_4246883.mp4",
    "9x16_MDC_Kane_ClassicalMusic_VJ_DIR_FIS_251124_4311638.mp4",
    "9x16_MDC_Kane_VJ_DIR_FIS_251124_4311639.mp4",
    "9x16_GoalMusiala_VJ_DIR_HED_250224_MDF_4486194.mp4",
    "9x16_JamalMusialaGoalSMMF_VJ_DIR_GOL_241223_MDF_4373229.mp4",
    "9x16_MD10-MusialaGoal_VJ_DIR_FIS_241111_4291283.mp4",
    "9x16_DaviesGoalMD15_VJ_DIR_GOL_241223_03_MDF_4372981.mp4",
    "9x16_ThomasMullerGoalMD2_VJ_DIR_GOL_020924_4165454.mp4",
]

entries = ",\n  ".join(
    f'"{f}": "{PROXY_BASE}{urllib.parse.quote(f)}"'
    for f in CLIP_FILES
)
new_block = f"const PRESIGNED_URLS: Record<string, string> = {{\n  {entries}\n}};"

with open(TSX, "r", encoding="utf-8") as fh:
    src = fh.read()

# Replace the entire PRESIGNED_URLS block (handles any previous content)
src = re.sub(
    r"const PRESIGNED_URLS: Record<string, string> = \{.*?\};",
    new_block,
    src,
    flags=re.DOTALL,
)

with open(TSX, "w", encoding="utf-8") as fh:
    fh.write(src)

print("Patched FootballPitch.tsx with proxy URLs.")
print(f"Proxy base: {PROXY_BASE}")
for f in CLIP_FILES:
    print(f"  {PROXY_BASE}{urllib.parse.quote(f)[:60]}")
