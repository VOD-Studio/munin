UPDATE reports r SET symbol_next_at = now()
FROM incidents i
WHERE (i.project_id, i.id, i.representative_event_id) = (r.project_id, r.incident_id, r.event_id)
  AND i.expires_at > now()
  AND r.symbol_next_at IS NULL
  AND r.symbol_status IN ('resolved', 'partial')
  AND r.symbolized_frames @? '$[*] ? (@.index == 0 && @.name.type() == "string")';
