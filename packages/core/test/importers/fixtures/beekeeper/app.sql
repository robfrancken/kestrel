-- Synthetic fixture in the format of Beekeeper Studio 5.x: app.db, table saved_connection (TypeORM entity
-- SavedConnection) and connection_folder. The tests build app.db from this file.
CREATE TABLE connection_folder (id INTEGER PRIMARY KEY, name VARCHAR NOT NULL);
CREATE TABLE saved_connection (
  id INTEGER PRIMARY KEY,
  name VARCHAR,
  connectionType VARCHAR NOT NULL,
  host VARCHAR,
  port INTEGER,
  socketPath VARCHAR,
  socketPathEnabled BOOLEAN DEFAULT 0,
  username VARCHAR,
  defaultDatabase VARCHAR,
  path VARCHAR,
  password VARCHAR,
  sshEnabled BOOLEAN DEFAULT 0,
  sshHost VARCHAR,
  sshPort INTEGER,
  sshMode VARCHAR,
  sshKeyfile VARCHAR,
  sshUsername VARCHAR,
  sshPassword VARCHAR,
  sshKeyfilePassword VARCHAR,
  sshBastionHost VARCHAR,
  ssl BOOLEAN DEFAULT 0,
  sslCaFile VARCHAR,
  sslCertFile VARCHAR,
  sslKeyFile VARCHAR,
  sslRejectUnauthorized BOOLEAN DEFAULT 1,
  labelColor VARCHAR DEFAULT 'default',
  readOnlyMode BOOLEAN DEFAULT 0,
  connectionFolderId INTEGER,
  createdAt DATETIME,
  updatedAt DATETIME
);
INSERT INTO connection_folder (id, name) VALUES (1, 'Reporting');
INSERT INTO saved_connection (id, name, connectionType, host, port, username, defaultDatabase, password, labelColor, connectionFolderId)
  VALUES (1, 'Reporting replica', 'postgresql', 'replica.example.com', 5432, 'report', 'reporting', 'enc:abc', 'green', 1);
INSERT INTO saved_connection (id, name, connectionType, host, port, username, defaultDatabase, sshEnabled, sshHost, sshPort, sshMode, sshKeyfile, sshUsername, sshBastionHost)
  VALUES (2, 'App via bastion', 'mysql', '10.1.0.7', 3306, 'app', 'app', 1, 'db-gw.internal', 22, 'keyfile', '/home/me/.ssh/id_ed25519', 'ops', 'jump.example.com');
INSERT INTO saved_connection (id, name, connectionType, host, port, username, defaultDatabase, ssl, sslCaFile, sslCertFile, sslKeyFile, sslRejectUnauthorized, readOnlyMode)
  VALUES (3, 'Secure Maria', 'mariadb', 'maria.example.com', 3306, 'secure', 'main', 1, '/certs/ca.pem', '/certs/client.crt', '/certs/client.key', 1, 1);
INSERT INTO saved_connection (id, name, connectionType, path)
  VALUES (4, 'Scratch', 'sqlite', '/home/me/scratch.db');
INSERT INTO saved_connection (id, name, connectionType, host, port, username)
  VALUES (5, 'Big Query', 'bigquery', 'bigquery.googleapis.com', 443, 'svc');
INSERT INTO saved_connection (id, name, connectionType, host, port, username, sshEnabled, sshHost, sshMode, sshUsername)
  VALUES (6, NULL, 'postgresql', 'localhost', NULL, 'me', 1, 'box.example.com', 'userpass', 'me');
