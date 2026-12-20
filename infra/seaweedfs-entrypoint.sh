#!/bin/sh
# Writes the S3 identity from env, then starts a single-node SeaweedFS with the S3 gateway.
set -eu
: "${S3_ACCESS_KEY:?S3_ACCESS_KEY is required}"
: "${S3_SECRET_KEY:?S3_SECRET_KEY is required}"
cat > /tmp/s3.json <<JSON
{"identities":[{"name":"superbaileys","credentials":[{"accessKey":"${S3_ACCESS_KEY}","secretKey":"${S3_SECRET_KEY}"}],"actions":["Admin","Read","Write","List","Tagging"]}]}
JSON
# Every bucket takes several volumes of this size from the free disk; CI runners have little disk,
# so CI sets a smaller size (a full disk answers InternalError on writes).
exec weed server -dir=/data -s3 -s3.port=8333 -s3.config=/tmp/s3.json \
  -master.volumeSizeLimitMB="${S3_VOLUME_SIZE_MB:-1024}" -volume.max=0
