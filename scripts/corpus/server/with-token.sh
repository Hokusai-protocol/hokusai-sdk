#!/bin/bash
# Run a command with the GitHub token in its environment. The token is read from
# Secrets Manager at each start and is never written to disk.
set -euo pipefail
GH_TOKEN="$(python3 -c '
import boto3, os
print(boto3.client("secretsmanager").get_secret_value(SecretId=os.environ["GITHUB_TOKEN_SECRET_ID"])["SecretString"])')"
[ "$GH_TOKEN" != unset ] || { echo "The GitHub token has not been set" >&2; exit 1; }
export GH_TOKEN
exec "$@"
