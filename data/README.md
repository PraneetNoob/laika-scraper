# Boundary attribution

`wards.geojson` contains the 369-ward December 2025 Greater Bengaluru Authority map. Retrieved 8 December 2026 from [Civic Data Commons](https://kaun.city/bengaluru-gba-369.geojson), which identifies its upstream as [OpenCity's final KML](https://data.opencity.in/dataset/863209cb-4ced-4f51-b5c5-156939c50922/resource/9013d656-8051-4e2d-9648-46efd0d86d3d/download/gba-369-wards-december-2025.kml). Non-Latin name properties were removed; source coordinates were rounded to six decimal places (about 0.11 meters). Ward identity is corporation ID plus ward number, since numbers restart in each corporation.

The [OpenCity dataset](https://data.opencity.in/dataset/gba-wards-delimitation-2025) labels its resources Other (Public Domain). The government notifications it hosts identify five corporations. The official GBA website was unreachable during verification, and the direct OpenCity download was blocked; this is a provenance limitation, not independent official-host verification.

`wards-legacy.geojson` is [DataMeet's 198-ward 2012 map](https://github.com/datameet/Municipal_Spatial_Data/tree/master/Bangalore), provided under [CC BY-SA 2.5 India](https://creativecommons.org/licenses/by-sa/2.5/in/). It does not itself identify the eight old zones. Do not infer those labels from modern corporation names.

Gazetteer coordinates and postcodes are cached Nominatim / OpenStreetMap search results, credited to [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), subject to ODbL. Coordinates are approximate locality centers, not incident positions, and require human review. A postcode returned for a locality center does not cover every address in that locality.
