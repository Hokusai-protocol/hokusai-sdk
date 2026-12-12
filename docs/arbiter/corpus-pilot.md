# Rework Risk corpus pilot

The pilot runner executes the SDK corpus steps against a pinned public-repository
manifest. The manifest contains kept repository entries, the UTC merge window,
the outcome cutoff, the SDK commit, the roster SHA-256, `cr-0.2.0`, and the
14-, 30-, and 60-day horizons.

Build the SDK revision pinned in the manifest and run the pilot from a private
work directory. Pass `--sdk-dir` if the built SDK and the runner are in different
checkouts. Archive arguments are local roots in preference order.

```sh
python3 scripts/corpus/run-pilot.py \
  --manifest "$pilot_manifest" --work-dir "$pilot_work" \
  --sdk-dir "$built_sdk" --archive "$historical_cache" --jobs 3 \
  --repo mattermost/mattermost --repo laravel/framework --repo tldraw/tldraw
```

Repeat the command to verify the checkpoints. Run it without repository filters
to continue through the rest of the same manifest. Checkpoints record the SDK
commit, manifest hash, cutoff, and artifact hashes. Use `--retry-ci` to request
remaining optional CI batches and refresh the feature output. Use a separate
work directory when changing the cutoff or manifest.

For a rollout manifest with `qualification_sha256`, use the private qualification
work directory containing `qualification.json` and `corpus/`. The runner checks
the receipt, branch tip, census and PR list hashes before reusing enumeration.

The runner backfills Git blobs before feature extraction and records GitHub CLI
calls and elapsed time per stage. It saves the CI, S2, and corrective manifests
in each repository's job directory. A required stage failure stops that
repository and retains the completed stages for the next invocation.

```sh
node scripts/corpus/measure-pilot.mjs "$pilot_manifest" "$pilot_work"
```

The measurement joins features, named attribution, and the pinned outcomes.
It records missing text and per-agent results by horizon. Keep the work
directory and per-PR evidence private. The aggregate summary can be shared
without the raw PR titles, bodies, and diffs.
