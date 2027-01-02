# Fablarr FAQ

## Where do I find the setup code?

Run `docker compose logs fablarr` in the install folder. Use the latest code. A restart replaces an unused code. If the browser already asks for a username and password, use any username and the existing password. See [password recovery](docs/setup.md#change-or-reset-the-password) if you forgot it.

## Do I need Prowlarr?

No. In [Settings > Indexers](docs/setup.md#indexers), add a Torznab or Newznab indexer directly. You can use Prowlarr alongside it. A new address starts off, and Test works once Fablarr is unlocked.

## Why did Fablarr pick a torrent with fewer seeders?

Check your [indexer priorities](docs/setup.md#indexers). If the matches are otherwise equal, a torrent with 5 seeders at priority 25 beats one with 50 at priority 30. Give both indexers the same priority to let seeders decide. See [the full order](docs/how-it-works.md#how-a-release-is-judged).

## Why does one of my indexers never show up in the results?

Open **Settings > Indexers** and check that it's ticked and shows no problem. Fablarr asks Prowlarr for the audiobook category (`3030`), or Books and EBook (`7000` and `7020`) for ebooks. An indexer that files its books anywhere else won't be searched. Versions before 1.3.0 also left out indexers that only use the general Books category for ebooks.

## Why is there no Download button?

The matching client may be missing, or a Usenet post may fall outside your age limits. The reason appears beside the result.

## Can I use two download clients at once?

Yes. Choose one torrent client and one Usenet client. Both clients need to see the same completed folders under the same paths. Only qBittorrent has been used for real. The others were tested with pretend services. Finish active jobs before [switching clients](docs/setup.md#download-client).

## Can my download client run on Windows?

Yes. Enter its folders the Windows way, such as `D:\Media`. Fablarr also needs to reach the same files itself, through a folder you mount in its container. See [a client on Windows](docs/setup.md#a-client-on-windows).

## Why is a setting greyed out?

Compose values and their `_FILE` forms take priority. A qBittorrent address or login in Compose also fixes the client choice. To manage it in the page, remove the corresponding settings from Compose, recreate the container and enter the login in Settings.

## Can I keep my existing folder names?

Yes. Set one library and one download folder for each book type. Choose a naming style for new imports. Saving scans the folders and leaves existing files in place. See [Media Management](docs/setup.md#media-management).

## Why is a book I own listed as missing, or shown as the wrong book?

Fablarr works out what a scanned book is from its folder names, and that can go wrong. Open the book in **Library** and choose **Match book** to pick the right one. See [matching a book by hand](docs/using.md#match-a-book-by-hand). If it's the right book with a wrong title, series or number, choose **Edit details** instead.

## Why does one series show up twice?

Catalogues don't always use the same name for it. Open the one you don't want in **Library > Series** and choose **Merge series**. See [merging series](docs/using.md#edit-details-and-merge-series).

## Can audiobooks and ebooks live on different disks?

Yes, and so can your downloads. Mount each folder in Fablarr's container and enter it in Settings. Only hard links need a shared disk and Docker mount. **Copy** works across disks. See [the examples](docs/setup.md#folders). You can also let Fablarr try linking first. If the client and Fablarr see the same files under different paths, set [Remote Path Mappings](docs/setup.md#remote-path-mappings).

## Why does Silo show different details from Fablarr?

Silo reads a book's own tags and folder names. To give it Fablarr's details, turn on [Save book details](docs/setup.md#book-details-for-other-apps), press **Save details for all books**, then scan the library in Silo. [Match any wrong books](docs/using.md#match-a-book-by-hand) first, or Silo gets the wrong details too. Once Silo has matched a book to a catalogue, it keeps most of that catalogue's details.

## Will editing a library book affect seeding?

Renaming a hard link inside the library leaves the download alone. An in-place edit to a hard link changes the same file the client is seeding. Make a separate copy for edits and keep [independent backups](SECURITY.md#run-it-safely).

## Can Fablarr import a zip or rar?

Fablarr opens a zip when the download has no loose book files of the requested type. For a box set, choose **Review > Match files** to pick a book inside the zip.

For a rar, let your download client or a tool such as Unpackerr extract the book first. See [where to extract it](docs/using.md#zip-and-rar-files).

## Why is my finished torrent still in the client?

Cleanup starts off. Forever always keeps the torrent. With a goal, the client must report both a stop and evidence the goal was met. Pausing early won't do it. Jobs added by hand, older downloads, partial imports, shared files and downloads that hold a zip or rar stay. See [client limits](docs/setup.md#seeding-and-cleanup).

## What do I do with an unfinished copy?

Restart Fablarr first. If it stopped during an import, it removes the unfinished folder when it starts, then imports the download again. If you had picked the files yourself, you may need to choose **Match files** in Review again.

It leaves the whole folder alone if anything in it was added or changed, or if the download is missing or changed. It may also leave one that came from a zip, if the library's disk can't hard link. **Activity > History** then says which folder to check. Folders left by versions before 1.3.0 stay too, as Fablarr has no record of what it put in them.

To clear one by hand, stop Fablarr and check that the full download is safe. Move the unfinished folder out of the library, start Fablarr and choose **Match files** in Review. Scans skip any folder containing `.fablarr-incomplete`.

## Why did deleting a book free no space?

The folder moves to the recycle bin. A hard-linked download still uses the space, even after the bin entry expires. It's freed once the download is gone too. See [deleting and restoring](docs/using.md#delete-and-restore-books).

## Why did Fablarr skip an upgrade?

It only upgrades when it's sure which edition you have and that the new one is the same. Books it found in a scan, instead of importing them itself, have no record of that. Neither do books you [matched by hand](docs/using.md#match-a-book-by-hand). Both download names must say English, the same year and, for audiobooks, the same narrators. See [Format upgrades](docs/using.md#format-upgrades).

## Can I undo a block?

Yes. Open **Settings > Searching > Blocked downloads** and press **Unblock**. This makes the release eligible again. The 24-hour limit still applies and nothing downloads just because you unblocked it.

## What still works while Fablarr is locked?

Looking up books, scanning and managing your library, importing finished downloads and Discord posts. The recycle bin still expires, and a Usenet **Move** still deletes the originals. New searches, downloads and client cleanup stop. [Unlocking](docs/setup.md#unlock-it) still leaves you to choose which indexers Fablarr may search.

## Why did Test pass but my book never appeared?

See the [SABnzbd and NZBGet folder examples](docs/setup.md#usenet-folder-examples). For torrents, check [how your client identifies book downloads](docs/using.md#torrents-you-add-yourself), the final save path and the library permissions. See [troubleshooting](docs/setup.md#if-somethings-wrong).
