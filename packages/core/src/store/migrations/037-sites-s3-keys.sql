-- B8 (2.78.0; WP 13.25): the S3 service's key pair, one per computer, made the first time an S3 instance is set up and
-- shared by the native instance and every generated Compose service. The access key id is shown in the .env lines;
-- the secret key is kept only as main's ciphertext.
CREATE TABLE local_s3_keys (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  access_key_id TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  backend TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
