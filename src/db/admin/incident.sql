WITH incident AS (
    SELECT i.*, s.kind, representative.process, representative.frames -> 0 AS frame,
           representative.symbolized_frames -> 0 AS resolved_frame
    FROM projects p
    JOIN incidents i ON i.project_id = p.id
    JOIN issues s ON (s.project_id, s.id) = (i.project_id, i.issue_id)
    JOIN reports representative ON (representative.project_id, representative.event_id) =
                                   (i.project_id, i.representative_event_id)
    WHERE p.slug = $1 AND i.id = $2 AND i.expires_at > now()
), evidence AS (
    SELECT r.*, r.event_id = i.representative_event_id AS representative
    FROM incident i JOIN reports r ON (r.project_id, r.incident_id) = (i.project_id, i.id)
    ORDER BY representative DESC, r.received_at, r.event_id LIMIT 64
)
SELECT jsonb_build_object(
    'incident', jsonb_build_object('id', i.id, 'occurredAt', extract(epoch FROM i.occurred_at) * 1000,
        'version', i.app_version, 'releaseId', i.release_id, 'abi', i.abi),
    'issue', jsonb_build_object('id', 'ARK-' || i.issue_id, 'kind', i.kind, 'process', i.process,
        'frame', i.frame, 'resolvedFrame', i.resolved_frame),
    'reportCount', (SELECT count(*) FROM reports r WHERE (r.project_id, r.incident_id) = (i.project_id, i.id)),
    'evidence', (SELECT jsonb_agg(jsonb_build_object('id', event_id, 'kind', kind,
        'source', source, 'process', process, 'occurredAt', extract(epoch FROM occurred_at) * 1000,
        'build', build, 'signal', signal, 'frames', frames,
        'symbolStatus', symbol_status, 'symbolizedFrames', symbolized_frames)
        ORDER BY representative DESC, received_at, event_id) FROM evidence)
)
FROM incident i
