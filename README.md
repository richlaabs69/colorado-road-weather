# Colorado Road & Weather Command Center

Existing GitHub Pages dashboard: https://richlaabs69.github.io/colorado-road-weather/

The four existing corridors, NWS point forecasts and alerts, filtering, manual refresh, and five-minute refresh remain in place. Official CDOT reports are read from a separate Cloudflare Worker. Never store credentials in GitHub, browser storage, or frontend code.

## Backend

`worker.js` is deployed to `colorado-road-watch-api.rich-laabs.workers.dev`. Configure `CDOT_API_KEY` as a Cloudflare Production **Secret**, not a plaintext variable. The backend requests only the four fixed official endpoints: roadConditions, incidents, plannedEvents, and weatherStations. It follows Next-Offset pagination, sanitizes records, uses bounded requests, and caches complete results for five minutes. It never returns credentials, upstream request URLs, raw upstream errors, or operator names.

## Coverage and freshness

`roads.js` maps verified official reporting-segment IDs to each corridor. Reports can extend outside corridor boundaries; their full official extent is displayed. Incidents and stations are filtered by route plus milepoints (I-70) or geographic extent (the two Yampa corridors). Both directions are included; unspecified direction stays unspecified. No returned incident is not proof of reopening or unrestricted travel.

NDFD forecasts are displayed separately from OPERATOR/MDSS reports. Feed responses older than 15 minutes are withheld; pavement observations older than two hours are labeled stale; non-operational or older-than-30-minute station values are withheld. These are dashboard freshness policies, not CDOT guarantees. Future planned work is labeled upcoming, scheduled windows are not treated as confirmed activation, and expired events are excluded. Records are deduplicated by official ID. Monitoring and notifications outside the open dashboard are not implemented here.

## Checks

Run `node test-roads.cjs` for corridor boundaries, aliases, deduplication, forecasts, stale data, feed failures, and scheduled/expired events. After deployment, verify live feed counts and timestamps, all four panels, filtering, manual refresh, and NWS behavior on desktop and mobile.
