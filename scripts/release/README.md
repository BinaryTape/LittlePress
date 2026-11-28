# Client SDK release

The [Release client SDKs workflow](../../.github/workflows/release.yml) prepares
Maven, npm, and Python distributions from a commit on the main branch. A Git
tag at the same commit makes the SwiftPM products available. The service has
its own image and deployment bundle.

## Configure registry access

- Give the GitHub `release` environment a required reviewer and restrict it to
  the `main` branch. Restrict creation, update, and deletion of version tags to
  release maintainers.
- Check that the Central Portal account can publish to `ai.littlepress.foundation`.
  Add `MAVEN_CENTRAL_USERNAME`, `MAVEN_CENTRAL_PASSWORD`, `SIGNING_KEY`, and
  `SIGNING_KEY_PASSWORD` to the `release` environment secrets. Use a Central Portal
  user token and an armored OpenPGP signing key. [Central Portal documentation](https://central.sonatype.org/publish/generate-portal-token/)
- Create the `littlepress` npm organization. For each package, configure its
  trusted publisher after the first upload. Select `BinaryTape/LittlePress`,
  `release.yml`, and the `release` environment, and allow `npm publish`.
  [npm documentation](https://docs.npmjs.com/trusted-publishers/)
- Create a pending PyPI trusted publisher for each Python distribution.
  Select `BinaryTape/LittlePress`, `release.yml`, and the `release` environment.
  [PyPI documentation](https://docs.pypi.org/trusted-publishers/creating-a-project-through-oidc/)

## Rehearse on the release commit

1. Select `main`, the version from [VERSION](../../VERSION), and stage `rehearse`.
   The workflow reports the source SHA in the run summary.
2. After the full CI gate passes, approve the job that prepares the release files.
   It builds and signs the Maven packages in a local repository, then packs the
   npm and Python packages. Review the exact artifact ID and checksums in the
   successful run. The rehearsal produces files for review and ends before upload.
3. Use that artifact ID for the remaining stages. The workflow checks out its
   approved source commit and verifies that the commit is still in main's
   history. An artifact can expire under the repository's Actions retention policy.

## Publish the prepared files

For the first npm release, download the rehearsal artifact and verify its files,
then publish the reviewed tarballs as an npm organization maintainer.

```bash
shasum -a 256 -c SHA256SUMS
npm publish npm/littlepress-ui-foundation-contracts-1.0.0.tgz --access public
npm publish npm/littlepress-ui-foundation-aegis-1.0.0.tgz --access public
npm publish npm/littlepress-renderer-web-1.0.0.tgz --access public
npm publish npm/littlepress-harness-integrations-1.0.0.tgz --access public
```

Bind each package's trusted publisher after the upload. Leave `npm_bootstrap`
enabled for the first workflow run so it compares the registered package bytes.
For later releases, clear it to let the npm job publish through OIDC.

Run stage `publish` with the reviewed artifact ID and approve the registry jobs.
The Maven job creates a user-managed Central Portal deployment. Review and
publish that deployment in the Portal, then wait for `PUBLISHED`. The Python job
uploads Foundation first so the integration package can resolve it.

Run `verify` after the registry versions become visible. It compares the public
Maven, npm, and PyPI files with the rehearsal and installs the public npm and
Python packages.

### Resume after a partial upload

Reuse the artifact ID from the rehearsal that supplied the published files.
Choose the unfinished registry in the publish workflow. The job compares
published files before sending missing files again. Review the Central Portal
before retrying Maven after an interrupted upload. If the deployment already
exists, finish it there and run `verify`. If a published file differs from its
rehearsal file, resolve the release under a new version.

## Make the Swift package and release available

After `verify` succeeds, a release maintainer creates the version tag on the
verified SHA. Pushing the tag makes SwiftPM installations available. Run stage
`finalize` with the same artifact ID. It resolves the GitHub tag from a fresh
Swift package and builds the iOS 15 decoder and iOS 18 renderer before drafting
the GitHub Release with the reviewed files. Publish the draft once its notes
and assets are ready.
