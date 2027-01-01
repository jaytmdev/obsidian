# Releasing Obsidian

Releases go on GitHub Releases. Installed copies look there for updates, download them, and install when the
user chooses to.

The project's repository is <https://github.com/jaytmdev/obsidian>, set in `build.publish` in `package.json`. Keep it
**public**: Obsidian carries no GitHub sign-in, so it can't read releases in a private repository. The release workflow
uses whichever repository it runs in, so a fork's releases point at the fork.

## Automatic releases

Every push to `main` triggers `.github/workflows/auto-release.yml`. It bumps the patch version in `package.json`,
moves the notes in `CHANGELOG.md` under the new version (see [Release notes](#release-notes)), commits both, tags
the commit, builds the installer, and publishes the release. The app's built-in auto-updater picks it up, so pushing
code is all it takes for users to get the update.

The version-bump commit is made by `github-actions[bot]`. The workflow skips that commit on the next push to avoid
an infinite loop.

To skip a release for a particular push, add `[skip ci]` to the commit message.

## Manual releases

For a specific version (for example a major or minor bump), use the tag-based workflow instead:

1. Raise `version` in `package.json`, for example with `npm version 0.2.0 --no-git-tag-version`. Run
   `node scripts/release-notes.mjs cut 0.2.0` to move the notes in `CHANGELOG.md` under that version, read them
   through, and commit both files.
2. Tag that commit with the same version and push the tag:

   ```
   git tag v0.2.0
   git push origin v0.2.0
   ```

3. `.github/workflows/release.yml` checks, tests and builds the project. A separate job then uploads the files to a
   **draft** release.
4. Open the draft on GitHub. It should hold the installer, its `.blockmap` and `latest.yml`, and the notes from
   `CHANGELOG.md`. Install it on a PC, then choose **Publish release**. Updates are found only after you publish.
   Editing the notes on GitHub changes the release page only: Obsidian shows the ones that were built into `latest.yml`.

The auto-release workflow will still run on the push, but the manual tag-based release takes precedence for that
version since the auto-release bumps from whatever `package.json` says at the time.

Don't rename or replace files in a release. `latest.yml` holds the installer's name and checksum, and Obsidian refuses
a download that doesn't match.

To withdraw a bad release, publish a higher version with the fix. Obsidian never goes back to an older version.

Anyone who can publish a release here can send an update to every copy, so turn on two-factor sign-in for the GitHub
account and add a rule under **Settings > Rules** that protects tags starting with `v`.

## Release notes

Obsidian shows a release's notes under **What's new**: above the page when the update has been downloaded, and once
after it has been installed. They come from `CHANGELOG.md`.

With every change that someone using Obsidian would notice, add a line under `## Unreleased` in `CHANGELOG.md`, in
the same pull request. Write for that person, not for a developer. Obsidian draws headings, paragraphs, lists,
**bold**, *italic*, `code` and links to `https://` addresses; anything else shows as plain text, and HTML is taken out.
Keep a version's notes under 6,000 characters, as Obsidian cuts them off there.

At a release, `scripts/release-notes.mjs` does the rest:

- `cut <version>` moves what is under `## Unreleased` to a new `## <version>` heading and leaves `## Unreleased`
  empty. The automatic release runs it together with the version bump. It changes nothing when there is nothing to
  move, or when the version already has a heading.
- `notes <version>` prints that version's part. The build writes it to `release-notes.md` and hands it to
  electron-builder as `releaseInfo.releaseNotesFile`, which puts the text into `latest.yml`. That is where an
  installed copy reads it. The same file becomes the text of the GitHub release (`gh release create --notes-file`).

A version without a line in `CHANGELOG.md` still gets notes: the release is then made with `--generate-notes`,
GitHub's own list of what was merged, and `latest.yml` carries none. Obsidian falls back to what GitHub's release
feed says, as plain text. After the update it shows nothing, as the copy itself knows nothing new about that version.

`CHANGELOG.md` is built into Obsidian too. That is how a copy knows what is new in itself, and in the versions
someone skipped on the way to it, without asking GitHub.

The script needs Node 22.18 or newer, which runs the TypeScript it shares with the app (`src/shared/changelog.ts`)
as it is.

## Signing

Without a certificate the installer still works, but Windows SmartScreen warns about an unknown publisher.
Updates are still checked against the checksum in `latest.yml`.

To sign, get a code signing certificate as a `.pfx` file and add two repository secrets under
**Settings > Secrets and variables > Actions**:

| Secret | Value |
| --- | --- |
| `WIN_CSC_LINK` | The `.pfx` file as base64 |
| `WIN_CSC_KEY_PASSWORD` | Its password |

This puts the base64 text on the clipboard:

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("C:\path\to\certificate.pfx")) | Set-Clipboard
```

Never commit the certificate or its password. Certificates kept on a hardware key or in a cloud service can't be
exported to a `.pfx`; those need electron-builder's `win.signtoolOptions` or `win.azureSignOptions` instead.

Once a signed version is installed, it accepts only updates signed by the same publisher name. If that name
changes, people have to install the next version by hand.

## When updates are unavailable

The settings page says so, and Obsidian makes no update requests, when:

- it runs from source with `npm run dev`;
- it was built without `build.publish`;
- it runs from an unpacked folder rather than an installation.

If `build.publish` is missing but the project folder has a GitHub remote, electron-builder uses that remote. Set
`"publish": null` to build an installer that never looks for updates.
