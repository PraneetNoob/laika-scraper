// Public backend contract: deliberately excludes contacts and exact coordinates.
export function caseEvent(incident, detectedAt = new Date().toISOString()) {
  return {
    case_id: incident.id, source: incident.source, source_url: incident.source_url ?? null,
    animal: incident.species, situation: [...new Set(incident.classification.situation_hits.map(h => h.group))],
    urgency: incident.classification.urgency,
    location: { lat: incident.geo.lat == null ? null : +incident.geo.lat.toFixed(3), lon: incident.geo.lon == null ? null : +incident.geo.lon.toFixed(3), area: incident.geo.area_id, confidence: incident.geo.geo_confidence, scope: incident.geo.city, accuracy_m: incident.geo.accuracy_m == null ? null : Math.max(100, incident.geo.accuracy_m) },
    description: incident.text, image_urls: [], language: incident.classification.language,
    detected_at: detectedAt, published_at: incident.published_at,
    confidence: .5, confidence_kind: 'uncalibrated_keyword_candidate',
    schema_version: 1, review_status: 'pending', requires_human_confirmation: true,
    timestamp_estimated: incident.timestamp_estimated ?? false
  };
}
