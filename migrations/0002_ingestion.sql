CREATE TABLE issues (
    project_id bigint NOT NULL REFERENCES projects(id),
    id bigint GENERATED ALWAYS AS IDENTITY,
    fingerprint_version smallint NOT NULL,
    fingerprint bytea NOT NULL CHECK (octet_length(fingerprint) = 32),
    kind text NOT NULL,
    PRIMARY KEY (project_id, id),
    UNIQUE (project_id, fingerprint_version, fingerprint)
);

CREATE TABLE incidents (
    project_id bigint NOT NULL REFERENCES projects(id),
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    association_key uuid NOT NULL,
    correlated boolean NOT NULL,
    app_version text NOT NULL,
    release_id text,
    abi text NOT NULL,
    occurred_at timestamptz NOT NULL,
    first_received_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 days'),
    issue_id bigint,
    representative_event_id uuid,
    PRIMARY KEY (project_id, id),
    UNIQUE (project_id, correlated, association_key),
    FOREIGN KEY (project_id, issue_id) REFERENCES issues(project_id, id),
    CHECK ((issue_id IS NULL) = (representative_event_id IS NULL))
);

CREATE INDEX incidents_issue_time ON incidents (project_id, issue_id, occurred_at DESC, id);
CREATE INDEX incidents_expiration ON incidents (expires_at);

CREATE TABLE reports (
    project_id bigint NOT NULL,
    event_id uuid NOT NULL,
    incident_id uuid NOT NULL,
    kind text NOT NULL,
    source text NOT NULL,
    process text NOT NULL,
    occurred_at timestamptz NOT NULL,
    received_at timestamptz NOT NULL DEFAULT now(),
    payload_digest bytea NOT NULL CHECK (octet_length(payload_digest) = 32),
    build jsonb NOT NULL,
    signal jsonb,
    frames jsonb NOT NULL,
    PRIMARY KEY (project_id, event_id),
    FOREIGN KEY (project_id, incident_id) REFERENCES incidents(project_id, id) ON DELETE CASCADE
);

CREATE INDEX reports_incident ON reports (project_id, incident_id);
CREATE INDEX reports_received ON reports (project_id, received_at DESC);

ALTER TABLE incidents ADD CONSTRAINT incidents_representative
    FOREIGN KEY (project_id, representative_event_id)
    REFERENCES reports(project_id, event_id) DEFERRABLE INITIALLY DEFERRED;
