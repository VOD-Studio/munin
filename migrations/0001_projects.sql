CREATE TABLE projects (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    slug text NOT NULL UNIQUE,
    ingest_enabled boolean NOT NULL DEFAULT true,
    CHECK (slug ~ '^[a-z][a-z0-9-]{0,47}$')
);

INSERT INTO projects (slug) VALUES ('arkclash');
