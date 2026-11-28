# Client SDK release

The [Release client SDKs workflow](../../.github/workflows/release.yml) prepares
Maven, npm, and Python distributions from a commit on the main branch. A Git
tag at the same commit makes the SwiftPM products available. The service has
its own image and deployment bundle.

## SDK package names

| Capability | Maven | npm | PyPI | SwiftPM product |
| --- | --- | --- | --- | --- |
| Contracts and decoding | `ai.littlepress:contracts` | `@littlepress/contracts` | `littlepress-contracts` | `LittlePressContracts` |
| State and streaming | `ai.littlepress:runtime` | Included in Web | — | Included in SwiftUI |
| Renderer | `ai.littlepress:compose` | `@littlepress/web` | — | `LittlePressSwiftUI` |
| Aegis host | `ai.littlepress:aegis` | `@littlepress/aegis` | — | `LittlePressAegis` |
| Image loading | `ai.littlepress:coil` | — | — | `LittlePressKingfisher` (local) |
| Integration clients | — | `@littlepress/integrations` | `littlepress-integrations` | — |

The root SwiftPM package is `LittlePress`. The optional Kingfisher adapter is
a sibling package for local use. Gradle selects the platform variants of
`contracts`, `runtime`, and `compose` from their published metadata. Python
imports use `littlepress_contracts` and `littlepress_integrations`.

The release workflow reads [package-names.json](package-names.json) and checks
the prepared Maven POMs, npm manifests, Python distributions, and SwiftPM
manifest against it before uploading the rehearsal artifact.

## Configure registry access

- Give the GitHub `release` environment a required reviewer and restrict it to
  the `main` branch. Restrict creation, update, and deletion of version tags to
  release maintainers.
- Check that the Central Portal account can publish to `ai.littlepress`.
  Add `MAVEN_CENTRAL_USERNAME`, `MAVEN_CENTRAL_PASSWORD`, `SIGNING_KEY`, and
  `SIGNING_KEY_PASSWORD` to the `release` environment secrets. Use a Central Portal
  user token and an armored OpenPGP signing key. [Central Portal documentation](https://central.sonatype.org/publish/generate-portal-token/)
- Create the `littlepress` npm organization. For the first release, the
  organization maintainer needs npm CLI 11.15.0 or later, Node.js 22.14.0 or
  later, package publish access, and 2FA so the reviewed archives can use
  [staged publishing](https://docs.npmjs.com/staged-publishing/).
- For the first PyPI release, create a pending trusted publisher for
  `littlepress-contracts`. Select `BinaryTape/LittlePress`, `release.yml`,
  and the `release` environment. PyPI allows one pending project for this
  configuration at a time.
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
then stage all four reviewed tarballs as an npm organization maintainer. Staging
does not make version `1.0.0` public until a maintainer approves it with 2FA.

```bash
shasum -a 256 -c SHA256SUMS
npm stage publish npm/littlepress-contracts-1.0.0.tgz --access public
npm stage publish npm/littlepress-aegis-1.0.0.tgz --access public
npm stage publish npm/littlepress-web-1.0.0.tgz --access public
npm stage publish npm/littlepress-integrations-1.0.0.tgz --access public
```

In the Staged Packages tab on npmjs.com, the npm organization owner checks
the four package names and versions, adds them to one batch, and approves it
with 2FA. Once the four versions are public, leave `npm_bootstrap=true` when
the GitHub `publish` stage includes npm. The npm job compares the public
tarballs with the reviewed rehearsal.

Configure trusted publishers just before the next automated npm release.
Trusted publishing requires an existing package. For each of the four
packages, select `BinaryTape/LittlePress`, `release.yml`, and the
`release` environment, and allow `npm publish`. Set `npm_bootstrap=false`
and complete the first successful OIDC publish within two days of setup.
[npm trust prerequisites](https://docs.npmjs.com/cli/commands/npm-trust/#prerequisites) · [Configuration expiry](https://docs.npmjs.com/trusted-publishers/#trusted-publisher-configuration-expiry)

Run stage `publish` for the registries ready to upload, using the reviewed
artifact ID, and approve the registry jobs.
The Maven job creates a user-managed Central Portal deployment. Review and
publish that deployment in the Portal, then wait for `PUBLISHED`. The Python job
uploads Contracts first so the integration package can resolve it. Follow
[First PyPI release](#first-pypi-release) when creating the Python projects.

Run `verify` after the registry versions become visible. It compares the public
Maven, npm, and PyPI files with the rehearsal and installs the public npm and
Python packages.

### First PyPI release

Run `publish` with `registry=pypi` and the reviewed rehearsal artifact ID.
The first upload step creates `littlepress-contracts` and activates its
pending publisher. PyPI then rejects the upload of
`littlepress-integrations` until that project has a publisher.

Once both Contracts files are visible on PyPI, register a pending publisher
for `littlepress-integrations` with the same repository, workflow, and
environment. Start a new `publish` run with `registry=pypi` and the same
artifact ID. The job checks the published Contracts files against the
rehearsal and uploads the missing integration files. Run `verify` after the
Maven, npm, and both PyPI distributions are available.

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

### Resume an interrupted draft upload

If `finalize` fails during asset upload, set `VERSION` to the release version
and look up the release as a repository maintainer.

```bash
gh release view "$VERSION" --repo BinaryTape/LittlePress \
  --json isDraft,tagName,assets
```

If the release is absent, rerun `finalize` with the same rehearsal artifact ID.
To resume an existing release, confirm `isDraft` is true and the release tag
resolves to the commit in `REVISION`. Download the same rehearsal artifact and
run `shasum -a 256 -c SHA256SUMS` from the extracted directory.

A complete draft contains `REVISION`, `SHA256SUMS`, `SWIFTPM.json`,
`maven.zip`, four npm tarballs, and the wheel and source archive for each
Python distribution.
Compare each uploaded asset's SHA-256 digest with the corresponding file.
Get the checksum file's own digest with `shasum -a 256 SHA256SUMS`.
Keep matching assets and upload only missing files. For example, if the
verified Maven archive is missing, run:

```bash
gh release upload "$VERSION" maven.zip --repo BinaryTape/LittlePress
```

If GitHub reports an empty asset in the `starter` state, remove that entry before
uploading the file again. List the assets again and investigate any digest
mismatch before publishing.
[GitHub release asset documentation](https://docs.github.com/en/rest/releases/assets#upload-a-release-asset)
