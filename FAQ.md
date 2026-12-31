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

Yes. Each library needs to share a filesystem and Docker mount with its own downloads. Fablarr only makes hard links. If the client and Fablarr see the same files under different paths, set [Remote Path Mappings](docs/setup.md#remote-path-mappings).

## Will editing a library book affect seeding?

An in-place edit changes the same file the client is seeding. Make a separate copy for edits and keep [independent backups](SECURITY.md#run-it-safely).

## Why can I see books while downloads are locked?

The lock stops new indexer searches and downloads. Catalogue lookups, library scans and imports of completed jobs still work. Automatic search starts off. [Unlocking](docs/setup.md#unlock-it) still leaves you in control of which indexers Fablarr can search.

## Why did Test pass but my book never appeared?

See the [SABnzbd and NZBGet folder examples](docs/setup.md#usenet-folder-examples). For torrents, check [how your client identifies book downloads](docs/using.md#torrents-you-add-yourself), the final save path and the library permissions. See [troubleshooting](docs/setup.md#if-somethings-wrong).
