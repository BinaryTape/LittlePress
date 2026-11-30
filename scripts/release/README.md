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

The release also prepares the DeepSeek Harness plugin as `@littlepress/dsh`
with the same version. Its npm package is the self-contained output of
[build-dsh-plugin.sh](../../integrations/scripts/build-dsh-plugin.sh), packed by
[pack-dsh-plugin.sh](pack-dsh-plugin.sh): the LP-MDX compiler and its assets
are bundled, the manifest declares no dependencies, and DSH supplies the
`@deepseek-ai/*` peers. Once a release has published it, users can install it
into a DSH profile with `dsh plugin --profile web add @littlepress/dsh`
(`web` is the DSH Web profile; `--profile` is required). Until the name exists on npm, publish
stops before uploading anything; see
[First publish of a new npm package](#first-publish-of-a-new-npm-package).

The release workflow reads [package-names.json](package-names.json) and checks
the prepared Maven POMs, npm manifests, Python distributions, and SwiftPM
manifest against it before uploading the rehearsal artifact.

## Configure GitHub environments

1. Restrict the `release` environment to the `main` branch and keep one
   required reviewer. Store `MAVEN_CENTRAL_USERNAME` and
   `MAVEN_CENTRAL_PASSWORD` there. Use a Central Portal user token with access
   to `ai.littlepress`. [Central Portal token setup](https://central.sonatype.org/publish/generate-portal-token/)
2. Create an `sdk-rehearsal` environment. Under deployment branches and tags,
   select only the `main` branch. Store the armored OpenPGP `SIGNING_KEY` and
   its `SIGNING_KEY_PASSWORD` there. Leave the required reviewers list empty.
   The rehearsal signs files in a local Maven repository.
3. Create an organization-owned GitHub App. Set repository **Contents** to
   **Read and write**, turn off webhooks, and install it on **LittlePress** only.
   From the App's settings, copy its client ID and generate a private key.
   In the `release` environment, set the variable `RELEASE_APP_CLIENT_ID`
   and add the key as the secret `RELEASE_APP_PRIVATE_KEY`.
   [GitHub App setup](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app)
4. In the repository's tag rulesets, add an active rule for version tags with
   **Restrict creations** selected. Use the existing version tag pattern and
   add the repository administrator role and the release App to the bypass list.
   Once that rule is active, keep **Restrict updates** and **Restrict deletions**
   in the existing rule and clear **Restrict creations** there. Before the
   first automated publish, confirm that only the creation rule lists the App.
   The workflow authenticates as the App before it uploads packages. GitHub
   applies the rules when the App creates a version tag.
   [Configure GitHub tag rules](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository)

## Configure registry access

- On each npm package, set up a Trusted Publisher using
  `BinaryTape/LittlePress`, `release.yml`, and the `release` environment.
  Allow `npm publish`. Complete the first successful automated publish within
  two days of setup. [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/)
- On both PyPI projects, use `BinaryTape/LittlePress`, `release.yml`, and the
  `release` environment as the Trusted Publisher.
  [PyPI Trusted Publishing](https://docs.pypi.org/trusted-publishers/adding-a-publisher/)

## First publish of a new npm package

npm sets up a Trusted Publisher only on a package that already exists, and a
new Trusted Publisher expires unless it publishes within two days.
[npm trust](https://docs.npmjs.com/cli/v12/commands/npm-trust),
[Trusted publishing](https://docs.npmjs.com/trusted-publishers/) The workflow
therefore never creates an npm name. When a package in
[package-names.json](package-names.json) has never been published,
`package-registry.py npm` fails before the first upload, so the release stops
with nothing published on any registry. `@littlepress/dsh` is such a package
until its first release. For it, a member of the npm `littlepress`
organization with publish rights and two-factor authentication does this, in
order:

1. Run the `rehearse` stage for the release as usual and review its artifact.
2. Download that artifact and check it with `shasum -a 256 --check SHA256SUMS`.
3. Sign in to npm on that machine with `npm login`.
4. Publish the reviewed tarball itself, not a local build, and enter the
   one-time password when npm asks for it:
   `npm publish npm/littlepress-dsh-<version>.tgz --access public`.
   [npm publish](https://docs.npmjs.com/cli/commands/npm-publish)
5. Dispatch `publish` with that artifact ID. The registry check finds the
   plugin already public with the same bytes, skips its upload, and publishes
   the SDK packages.
6. Set up the Trusted Publisher on `@littlepress/dsh` (see above) within two
   days before the next release's `publish` run, since that run is its first
   automated publish and an unused setup expires. Then, under the package's
   **Publishing access**, select **Require two-factor authentication and
   disallow tokens**.

## Rehearse on the release commit

1. Select the `main` branch, the version in [VERSION](../../VERSION), and stage
   `rehearse`. The workflow runs the full CI checks before it builds and signs
   the local Maven packages and packs the npm and Python distributions.
2. Review the successful run's source SHA, artifact ID, and checksums. Use that
   artifact ID for publication. The workflow verifies the artifact's source is
   in the history of `main` and checks each prepared file.

## Publish the reviewed files

Select `publish` on `main` with the version and reviewed artifact ID. Approve
the `release` environment once to authorize the entire release.

The job uploads missing npm and PyPI files, with the DSH plugin last on npm and
Contracts before Integrations on PyPI. Central Portal validates and publishes the signed Maven bundle
automatically. The job waits for the public files, compares them against the
rehearsal, and installs the npm and Python packages from their registries.

Once those checks pass, the workflow creates the version tag at the reviewed
commit. A fresh SwiftPM client resolves the public tag and builds the iOS 15
decoder and iOS 18 renderer. The last job verifies the GitHub Release assets
before it publishes the release with installation instructions.

Use the `verify` stage for a read-only check of all three registries and the
npm and Python installations.

## Resume an interrupted publish

Before dispatching another publish, check Central Portal for the deployment
named **LittlePress** followed by the version. If a deployment exists, copy its
ID from the original run summary or the Portal into `maven_deployment_id`.
The workflow waits for that deployment and compares its published files.
A new dispatch with an empty ID submits another bundle if Maven files are
still missing from the public registry.

- Reuse the artifact ID and version from the original publish. The workflow
  compares public files with the rehearsal and uploads missing files. A digest
  mismatch requires a new version.
- GitHub's **Re-run jobs** reuses the original inputs. If they do not include a
  deployment ID, it checks public Maven files and reports any that are missing.
- If the correct version tag already exists, the workflow resumes with
  registry verification and the SwiftPM build. The tag must resolve to
  `REVISION`.
- If a GitHub Release draft exists, the workflow keeps matching assets and
  uploads missing files. If a failed upload left an empty asset in the
  `starter` state, check the draft before removing that entry and retrying.
  [GitHub release assets](https://docs.github.com/en/rest/releases/assets#upload-a-release-asset)
