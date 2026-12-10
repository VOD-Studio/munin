#!/usr/bin/env bash
set -euo pipefail

psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --set ON_ERROR_STOP=1 <<'SQL'
\getenv munin_password MUNIN_DB_PASSWORD
CREATE ROLE munin LOGIN PASSWORD :'munin_password';
ALTER DATABASE munin OWNER TO munin;
SQL
