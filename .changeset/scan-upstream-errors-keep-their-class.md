---
'@hokusai/scan': patch
---

A GitHub failure while the report scan discovers landings, reconstructs evidence or derives outcome labels now ends the scan as a GitHub failure (exit 3, with GitHub's classified message) instead of an internal error that names no cause. On a real cli/cli scan a transient GraphQL failure in the labelling step was reported as "unexpected: Unable to derive corrective-rework labels".
