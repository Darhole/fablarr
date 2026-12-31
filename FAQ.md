# Fablarr FAQ

## Where do I find the setup code?

Run `docker compose logs fablarr` in the install folder. Use the latest code. A restart replaces an unused code. If the browser already asks for a username and password, use any username and the existing password. See [password recovery](docs/setup.md#change-or-reset-the-password) if you forgot it.

## Do I need Prowlarr?

No. In [Settings > Indexers](docs/setup.md#indexers), add a Torznab or Newznab indexer directly. You can use Prowlarr alongside it. A new address starts off, and Test works once Fablarr is unlocked.

## Why is there no Download button?

The matching client may be missing, or a Usenet post may fall outside your age limits. The reason appears beside the result. See [Usenet troubleshooting](docs/setup.md#usenet-troubleshooting) for encrypted jobs, missing history, shared folders and disk errors.

## Can I use two download clients at once?

Yes. Choose one torrent client and one Usenet client. Fablarr sends torrents to qBittorrent, Transmission 4, Deluge 2 or rTorrent and NZBs to SABnzbd or NZBGet. Both clients need to see the same completed folders under the same paths. Only qBittorrent has been tried with a real client. Finish active jobs before [switching clients](docs/setup.md#download-client).

## Why is a setting greyed out?

Compose values and their `_FILE` forms take priority. A qBittorrent address or login in Compose also fixes the client choice. To manage it in the page, remove the corresponding settings from Compose, recreate the container and enter the login in Settings.

## Can I keep my existing folder names?

Yes. Set one library and one download folder for each book type. Choose a naming style for new imports. Saving scans the folders and leaves existing files in place. See [Media Management](docs/setup.md#media-management).

## Can audiobooks and ebooks live on different disks?

Yes. Only hard links need a shared filesystem and Docker mount. **Copy** works across disks. You can also let Fablarr try linking first. If the client and Fablarr see the same files under different paths, set [Remote Path Mappings](docs/setup.md#remote-path-mappings).

## Will editing a library book affect seeding?

Renaming a hard link inside the library leaves the download alone. An in-place edit to a hard link changes the same file the client is seeding. Make a separate copy for edits and keep [independent backups](SECURITY.md#run-it-safely).

## Why is my finished torrent still in the client?

Cleanup starts off. Forever always keeps the torrent. With a goal, the client must report both a stop and evidence the goal was met. Pausing early won't do it. Jobs added by hand, older downloads, partial imports and shared files stay. See [client limits](docs/setup.md#seeding-and-cleanup).

## What do I do with an unfinished copy?

Stop Fablarr before inspecting it. A folder containing `.fablarr-incomplete` is skipped by scans. Check that the full download is safe, then move the unfinished folder out of the library and choose **Match files** in Review. Keep the marker with the unfinished copy.

## Why did deleting a book free no space?

The folder moves to the recycle bin. The original hard-linked download still seeds and takes up space even after the bin entry expires. The storage is released only when the last link goes away. See [deleting and restoring](docs/using.md#delete-and-restore-books).

## Why did Fablarr skip an upgrade?

Books found by a library scan have no saved edition evidence. For imported books, check the original download name, the stopping format and the recycle bin. Fablarr needs an unambiguous book folder, a clear match, an English language label, the same year and the same narrators for audio. It skips ambiguous results and keeps the old version if the finished format differs from the advertised one.

## Can I undo a block?

Yes. Open **Settings > Searching > Blocked downloads** and press **Unblock**. This makes the release eligible again. The 24-hour limit still applies and nothing downloads just because you unblocked it.

## Why can I see books while downloads are locked?

The lock stops new indexer searches and downloads. Catalogue lookups, library scans and imports of completed jobs still work. Automatic search starts off. [Unlocking](docs/setup.md#unlock-it) still leaves you in control of which indexers Fablarr can search.

## Why did Test pass but my book never appeared?

See the [SABnzbd and NZBGet folder examples](docs/setup.md#usenet-folder-examples). For torrents, check [how your client identifies book downloads](docs/using.md#torrents-you-add-yourself), the final save path and the library permissions. See [troubleshooting](docs/setup.md#if-somethings-wrong).
