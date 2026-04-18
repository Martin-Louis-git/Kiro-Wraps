from dotenv import load_dotenv
import boto3

load_dotenv()

s3 = boto3.client('s3')
response = s3.list_objects_v2(Bucket='hackathon-data-639901417421', Prefix='Challenge 1 – Build Bundesliga Wrapped/')
for obj in response['Contents']:
    print(obj['Key'])