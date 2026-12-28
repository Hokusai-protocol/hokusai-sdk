---
'@hokusai/scan': patch
---

Stop corpus labelling when the GitHub token cannot see PR mentions (HOK-3751). GitHub returns an empty list with no error for some fine-grained tokens, which silently dropped every fix found through an issue. When a batch has no mentions, the scanner now checks a public PR known to have some, and fails before caching anything if that is empty too.
