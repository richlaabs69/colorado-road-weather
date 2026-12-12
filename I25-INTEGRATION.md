# I-25 integration

Adds Cheyenne–Raton Pass as the fifth corridor, retaining the existing four corridor definitions. CDOT sections are selected dynamically from the live I-25 road-condition features and displayed north to south with official names, IDs, and primaryMP/secondaryMP bounds. Expected IDs verified from the production feed: 250, 251, 252, 253, 254, 255, 257, 258, 259. CDOT has no section 256 in the retrieved I-25 set; no section is invented. The route filter spans Colorado MP 0 through the official northern endpoint 298.8789999876317. The southern road-condition section starts at MP 0.021500240517978587, as supplied by CDOT. See i25-sections.json for the evidence snapshot. Named exits and numeric bounds are reproduced independently because CDOT labels do not always coincide exactly with its numeric bounds.

The Worker adds a separate `wyoming` object to `/api/feeds`, preserving the existing CDOT `feeds` shape and CDOT `complete` semantics. It reads only the exact official WYDOT reporting row “Between the Colorado State Line and Cheyenne.” Rows north of Cheyenne are excluded. WYDOT does not provide a direction or numeric boundaries in this row, so neither is invented. Retrieval and report times remain separate. Failed/changed/duplicate report structure yields unavailable coverage; observations older than two hours are labeled stale. Ambiguous daylight saving timestamps are unverified. The five-minute complete-response backend cache is retained with a new namespace; WYDOT failures are not cached.

Existing NWS point forecasts and active alerts are extended to I-25 reference locations. These points are for weather sampling, not road-section definitions. Pavement reports remain separate from forecasts. The existing hourly monitoring automation is unchanged by this code.

## Validation

Run `node test-roads.cjs` and `node test-worker.mjs`. The latter uses a captured official WYDOT fixture and covers geographic isolation, malformed/duplicate rows, Mountain Time, missing secret handling and CORS.

## Production prerequisite

Before deployment, compare worker.js with the deployed Worker source and inspect current bindings, compatibility settings and routes. Preserve every existing binding and secret in place. Deploy the backend first, verify live WYDOT and CDOT responses, then publish the dashboard at its existing GitHub Pages URL and verify all five corridors. Cloudflare connection was pending during preparation; deployed Worker comparison and production validation have not yet occurred. Do not treat this branch as deployed. No credential values are present in these files.
