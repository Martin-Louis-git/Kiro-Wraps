"""
Peek at one match XML to understand the statistics schema.
"""
import boto3
import xml.etree.ElementTree as ET
from dotenv import load_dotenv

load_dotenv()

s3 = boto3.client("s3")
BUCKET = "hackathon-data-639901417421"
FEEDS  = "Challenge 1 \u2013 Build Bundesliga Wrapped/data/feeds-exports-24-25/matches/"
BAYERN = "DFL-CLU-00000G"

raw = s3.get_object(Bucket=BUCKET, Key=FEEDS + "DFL-MAT-J04034.xml")["Body"].read().decode("utf-8")

# Print full XML so we can see every tag/attribute
print(raw[:8000])
