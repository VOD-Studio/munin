CREATE TABLE symbol_artifacts (
    project_id bigint NOT NULL REFERENCES projects(id),
    kind text NOT NULL CHECK (kind IN ('native', 'arkts')),
    abi text NOT NULL CHECK (abi IN ('arm64-v8a', 'x86_64')),
    build_key text NOT NULL,
    sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    registered_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (project_id, kind, abi, build_key),
    CHECK (
        (kind = 'native' AND build_key ~ '^([0-9a-f]{2}){4,64}$') OR
        (kind = 'arkts' AND build_key ~ '^[0-9A-Za-z._-]{1,96}$')
    )
);
