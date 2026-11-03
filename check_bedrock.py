"""Check which Bedrock models are available and test a caption call."""
import boto3, json
from dotenv import load_dotenv
load_dotenv()

bedrock = boto3.client("bedrock", region_name="eu-central-1")
rt      = boto3.client("bedrock-runtime", region_name="eu-central-1")

# List foundation models
try:
    models = bedrock.list_foundation_models(byOutputModality="TEXT")
    ids = [m["modelId"] for m in models["modelSummaries"]
           if m.get("modelLifecycle", {}).get("status") == "ACTIVE"]
    print("Active text models in eu-central-1:")
    for m in ids[:20]:
        print(f"  {m}")
except Exception as e:
    print(f"list_foundation_models error: {e}")

# Test a quick caption generation with Claude Haiku (cheapest/fastest)
PLAYER_STATS = {
    "name": "Harry Kane",
    "goals": 26,
    "xG": 22.5403,
    "xG_efficiency": 3.46,   # goals - xG
    "passes": 625,
    "playing_time": "42:21:03",
    "season": "2024/25",
    "team_xG_efficiency": 10.7806,
}

prompt = (
    f"Generate a single punchy 9-word caption for a goal highlight video. "
    f"Player: {PLAYER_STATS['name']}, {PLAYER_STATS['goals']} goals, "
    f"xG {PLAYER_STATS['xG']:.2f}, xG efficiency +{PLAYER_STATS['xG_efficiency']:.2f}. "
    f"Format: '<Name>: <stat insight>'. No quotes. No explanation."
)

for model_id in [
    "eu.anthropic.claude-3-haiku-20240307-v1:0",
    "anthropic.claude-3-haiku-20240307-v1:0",
    "eu.amazon.nova-micro-v1:0",
    "amazon.nova-micro-v1:0",
]:
    try:
        body = json.dumps({
            "anthropic_version": "bedrock-2023-05-31",
            "max_tokens": 60,
            "messages": [{"role": "user", "content": prompt}],
        })
        resp = rt.invoke_model(modelId=model_id, body=body)
        result = json.loads(resp["body"].read())
        caption = result["content"][0]["text"].strip()
        print(f"\n✔ {model_id}")
        print(f"  Caption: {caption}")
        break
    except Exception as e:
        print(f"✘ {model_id}: {e}")
