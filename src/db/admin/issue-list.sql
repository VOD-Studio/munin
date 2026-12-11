WITH project AS (
    SELECT id FROM projects WHERE slug = $1
), time_window AS (
    SELECT date_bin('1 day', now(), TIMESTAMPTZ '2000-01-01 00:00:00+08') AS today
), days AS (
    SELECT generate_series(today - ($2::integer - 1) * interval '1 day',
                           today, interval '1 day') AS day FROM time_window
), recent AS MATERIALIZED (
    SELECT i.id AS incident_id, i.issue_id, i.app_version, i.occurred_at, s.kind,
           r.process, r.frames -> 0 AS frame, r.symbolized_frames -> 0 AS resolved_frame,
           date_bin('1 day', i.occurred_at, w.today) AS day
    FROM project p
    JOIN incidents i ON i.project_id = p.id
    JOIN issues s ON (s.project_id, s.id) = (i.project_id, i.issue_id)
    JOIN reports r ON (r.project_id, r.event_id) = (i.project_id, i.representative_event_id)
    CROSS JOIN time_window w
    WHERE i.expires_at > now()
      AND i.occurred_at >= w.today - ($2::integer - 1) * interval '1 day'
      AND i.occurred_at < w.today + interval '1 day'
), matching AS MATERIALIZED (
    SELECT * FROM recent
    WHERE ($3::text IS NULL OR kind = $3)
      AND ($4::text IS NULL OR process = $4)
      AND ($5::text IS NULL OR app_version = $5)
      AND ($6::text IS NULL OR strpos(lower(concat_ws(' ', 'ARK-' || issue_id,
          frame ->> 'module', frame ->> 'function', frame ->> 'relative_pc',
          frame ->> 'file', resolved_frame ->> 'name', resolved_frame ->> 'file',
          kind, app_version)), lower($6)) > 0)
), grouped AS MATERIALIZED (
    SELECT issue_id, count(*) AS count, min(occurred_at) AS first_seen,
           max(occurred_at) AS last_seen, extract(epoch FROM max(occurred_at)) * 1000000 AS last_us,
           (array_agg(DISTINCT app_version ORDER BY app_version DESC))[1:20] AS versions
    FROM matching GROUP BY issue_id
), ordered AS MATERIALIZED (
    SELECT *, CASE WHEN $7::boolean THEN last_us::bigint ELSE count END AS primary_key,
              CASE WHEN $7::boolean THEN count ELSE last_us::bigint END AS secondary_key
    FROM grouped
), page AS (
    SELECT * FROM ordered
    WHERE $8::bigint IS NULL OR
         (CASE WHEN $11::boolean THEN (primary_key, secondary_key, issue_id) > ($8, $9::bigint, $10::bigint)
               ELSE (primary_key, secondary_key, issue_id) < ($8, $9, $10) END)
    ORDER BY (CASE WHEN $11 THEN 1 ELSE -1 END) * primary_key,
             (CASE WHEN $11 THEN 1 ELSE -1 END) * secondary_key,
             (CASE WHEN $11 THEN 1 ELSE -1 END) * issue_id
    LIMIT 7
), page_rows AS (
    SELECT g.*, r.kind, r.process, r.frame, r.resolved_frame,
           concat_ws('.', primary_key, secondary_key, g.issue_id) AS cursor
    FROM page g
    CROSS JOIN LATERAL (
        SELECT kind, process, frame, resolved_frame FROM matching m WHERE m.issue_id = g.issue_id
        ORDER BY occurred_at DESC, incident_id DESC LIMIT 1
    ) r
), first_row AS (
    SELECT * FROM page_rows ORDER BY primary_key DESC, secondary_key DESC, issue_id DESC LIMIT 1
), last_row AS (
    SELECT * FROM page_rows ORDER BY primary_key, secondary_key, issue_id LIMIT 1
)
SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM matching),
    'groupCount', (SELECT count(*) FROM grouped),
    'versions', ARRAY(SELECT DISTINCT app_version FROM recent ORDER BY app_version DESC LIMIT 100),
    'trend', (SELECT jsonb_agg(jsonb_build_object('day', extract(epoch FROM day) * 1000, 'count', count)
                  ORDER BY day)
              FROM (SELECT d.day, count(m.incident_id) AS count FROM days d
                    LEFT JOIN matching m USING (day) GROUP BY d.day) daily),
    'rows', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id', 'ARK-' || issue_id, 'kind', kind, 'process', process, 'frame', frame,
        'resolvedFrame', resolved_frame,
        'count', count, 'firstSeen', extract(epoch FROM first_seen) * 1000,
        'lastSeen', extract(epoch FROM last_seen) * 1000, 'versions', versions
    ) ORDER BY primary_key DESC, secondary_key DESC, issue_id DESC) FROM page_rows), '[]'::jsonb),
    'previousCursor', (SELECT cursor FROM first_row f WHERE EXISTS (
        SELECT FROM ordered o WHERE (o.primary_key, o.secondary_key, o.issue_id) >
                                    (f.primary_key, f.secondary_key, f.issue_id))),
    'nextCursor', (SELECT cursor FROM last_row l WHERE EXISTS (
        SELECT FROM ordered o WHERE (o.primary_key, o.secondary_key, o.issue_id) <
                                    (l.primary_key, l.secondary_key, l.issue_id)))
)
WHERE EXISTS (SELECT FROM project)
