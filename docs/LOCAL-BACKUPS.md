# Local backups

Obsidian keeps these copies on the same PC, in its application data directory. It does not upload them or require a store account.

- **Settings and library.** Game details, notes, ratings, favourites, shelves, manual entries, artwork references and settings are saved in `obsidian.json`. A second file, `obsidian.json.bak`, tracks the latest completed save. Obsidian retains up to seven dated checkpoints from the first successful save on each day and up to three copies made just before restoring the library. A missing or damaged primary is recovered from the most recent valid mirror, then from a readable dated checkpoint. A valid primary always takes precedence.
- **Play history.** The history has its own latest copy and up to seven dated checkpoints. Like the library, it can recover at startup without a network connection.
- **Artwork.** Obsidian mirrors managed covers, banners and logos in `backups/artwork`. Existing snapshots can recover missing copies referenced by the library. The same picture is shared by all checkpoints that need it; maintenance removes old unreferenced images, not files elsewhere on the PC.
- **Achievements.** The latest successfully saved progress for a game has a local mirror. Surviving mirrors are included when exporting a library.
- **Downloads.** The unfinished job queue has a latest mirror. Jobs recovered from that copy are paused for review, including interrupted automatic updates. Nothing is started from the mirror on its own.

A locked file is not treated as a deleted one. If a write fails, Obsidian leaves previously written copies intact and retries where it can. A full or disconnected drive can delay or prevent new backups. Local copies on the same disk are not protection against losing that disk or uninstalling with data removal: use **Export library** and copy its output to another drive for a separate copy.

These files do not back up store sign-in tokens, installed games, mods or arbitrary folders. Game saves use the separate save-backup feature with the save folder and local backup destination you choose; the launcher cannot infer and protect every game's files.
