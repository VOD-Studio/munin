WITH issue AS (
    SELECT s.project_id, s.id, s.kind
    FROM projects p JOIN issues s ON s.project_id = p.id
    WHERE p.slug = $1 AND s.id = $2
), active AS (
    SELECT i.id, i.project_id, i.occurred_at, i.app_version, i.representative_event_id
    FROM incidents i
    JOIN issue s ON (s.project_id, s.id) = (i.project_id, i.issue_id)
    WHERE i.expires_at > now()
), summary AS (
    SELECT count(*) AS count, min(occurred_at) AS first_seen, max(occurred_at) AS last_seen,
           (array_agg(DISTINCT app_version ORDER BY app_version DESC))[1:20] AS versions FROM active
), representative AS (
    SELECT i.id, r.process, r.frames -> 0 AS frame, r.symbol_status,
           r.symbolized_frames -> 0 AS resolved_frame
    FROM active i JOIN reports r ON (r.project_id, r.event_id) = (i.project_id, i.representative_event_id)
    ORDER BY i.occurred_at DESC, i.id DESC LIMIT 1
), page AS (
    SELECT i.id, i.occurred_at, i.app_version, r.symbol_status
    FROM active i
    JOIN reports r ON (r.project_id, r.event_id) = (i.project_id, i.representative_event_id)
    WHERE $3::timestamptz IS NULL OR (i.occurred_at, i.id) < ($3, $4::uuid)
    ORDER BY i.occurred_at DESC, i.id DESC LIMIT 13
), visible AS (
    SELECT * FROM page ORDER BY occurred_at DESC, id DESC LIMIT 12
)
SELECT jsonb_build_object(
    'issue', jsonb_build_object('id', 'ARK-' || s.id, 'kind', s.kind, 'process', r.process,
        'frame', r.frame, 'resolvedFrame', r.resolved_frame, 'count', g.count,
        'firstSeen', extract(epoch FROM g.first_seen) * 1000,
        'lastSeen', extract(epoch FROM g.last_seen) * 1000, 'versions', g.versions),
    'representativeId', r.id, 'symbolStatus', r.symbol_status,
    'timeline', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'version', app_version,
        'occurredAt', extract(epoch FROM occurred_at) * 1000, 'symbolStatus', symbol_status)
        ORDER BY occurred_at DESC, id DESC)
        FROM visible), '[]'::jsonb),
    'nextCursor', (SELECT to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                          || '~' || id
        FROM visible WHERE (SELECT count(*) FROM page) > 12 ORDER BY occurred_at, id LIMIT 1)
)
FROM issue s CROSS JOIN summary g CROSS JOIN representative r
