---
'@hokusai/scan': minor
---

`hokusai-scan outcomes` reports, for a list of merged PRs, whether each was reverted or explicitly repaired within a horizon (HOK-3720). It uses the report's existing detection and the `cr-x.y.z` definitions unchanged. A PR whose horizon hasn't passed, or that detection couldn't cover, has no outcome and says why. `collectOutcomes` is the library entry.
