ALTER TABLE reports
    ADD COLUMN symbol_status text NOT NULL DEFAULT 'pending'
        CHECK (symbol_status IN ('pending', 'missing', 'partial', 'resolved', 'unavailable')),
    ADD COLUMN symbol_next_at timestamptz DEFAULT now(),
    ADD COLUMN symbol_lease_until timestamptz,
    ADD COLUMN symbol_token uuid,
    ADD COLUMN symbolized_frames jsonb NOT NULL DEFAULT '[]'::jsonb,
    ADD CHECK ((symbol_lease_until IS NULL) = (symbol_token IS NULL));

CREATE INDEX reports_symbol_pending ON reports (symbol_next_at, project_id, event_id)
    WHERE symbol_next_at IS NOT NULL;

CREATE INDEX reports_symbol_waiting ON reports (project_id, (build ->> 'abi'))
    WHERE symbol_status IN ('missing', 'partial');
