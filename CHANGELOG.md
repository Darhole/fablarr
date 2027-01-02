# Fablarr changes

## 1.5.0

Nothing needs changing when you update.

**New**

- **Edit library books:** change a book's title, author, series or number yourself with **Edit details**. Before, that only worked while a book was on **Wanted**. [How to](docs/using.md#edit-details-and-merge-series).
- **Merge series:** if a series shows up twice under slightly different names, open one and choose **Merge series** to move its books into the other. It renames a series too. There's no undo.
- **No second copies:** after an edit or a merge, Fablarr still knows the book by its old title and series, so adding or requesting it under that name doesn't download it again.

None of this changes your book files or folders. If you save book details for other apps, those files are updated.

## 1.4.0

Nothing needs changing when you update. If a library and its downloads are in different Docker mounts and set to **Hard link**, you'll see a new warning. Hard links never worked between those, so choose **Copy** or **Hard link, or copy if unsupported**.

**New**

- **Folders anywhere:** library, download and recycle bin folders can be anywhere you've mounted in Fablarr's container, not only inside `/mnt/media`. Downloads can have their own disk or share, and you no longer need to mount everything above them. [Examples](docs/setup.md#folders).
- **Hard link warning:** if hard links can't work between a library and its downloads, Fablarr says so in the page before an import fails.
- **Clearer error messages:** they say what went wrong and what to check. If Fablarr can't find a download, it shows where it looked and where your download client saved it, instead of "Something went wrong (ENOENT)". Connection problems show the address that didn't answer, and failed downloads name the indexer. Paths and addresses show only on Fablarr's own page, never in Library Card, Discord or the log. [Troubleshooting](docs/setup.md#if-somethings-wrong).

**Fixed**

- If a library is missing or completely empty, Fablarr takes its disk to be away and keeps its books on the list. Before, they could all be marked as gone. If you delete your last book by hand, take it off the list yourself.
- Clearing up an interrupted details save checks the book's folder first, and can't block later saves.

## 1.3.0

Nothing needs changing when you update. Ebook searches may find more than before, as they now cover more indexers.

**New**

- **Match a book by hand:** if Fablarr got a library book wrong, open it and choose **Match book** to pick the right book or edition. It keeps your choice and leaves your files alone. [How to](docs/using.md#match-a-book-by-hand).
- **Book details for Silo and other apps:** Fablarr can save what it knows in a `metadata.opf` file in each book's folder, for Silo 0.24.0 or newer, Audiobookshelf and Calibre. It's off until you turn it on in **Settings > Media Management**. [How it works](docs/setup.md#book-details-for-other-apps).
- **Zip and rar:** books that arrive in a zip are unpacked and imported. If the zip holds several books, you choose in Review. For a rar, Fablarr can import the book once another tool has extracted it. [What to do](docs/using.md#zip-and-rar-files).
- **Download clients on Windows:** paths such as `D:\Media` and `\\server\share` now work. [Set it up](docs/setup.md#a-client-on-windows).

**Fixed**

- Ebook searches through Prowlarr skipped indexers that only use the general Books category.
- **Show missing books** and **Whole series** listed books you already had when the catalogue put part of the series name in the title. Adding or requesting one could download it twice. Automatic search now skips a **Wanted** book you already own, and its note says which one you have.
- An import cut off by a restart left an unfinished folder that blocked the next try. Fablarr now clears it up when it starts and imports the book again. If the download or the folder has changed, it leaves the folder alone and **History** says which one to check. Folders left by earlier versions still need [clearing by hand](FAQ.md#what-do-i-do-with-an-unfinished-copy).
- A book's size now counts only its book files, not covers and other extras. Books already in your library keep their old size until their details are saved for other apps.

## 1.2.1

- **Usenet through Prowlarr:** downloads work again with current versions of Prowlarr, which redirect every Usenet download to the indexer. Fablarr used to refuse. Torrent indexers with **Redirect** on work too. The indexer sees Fablarr's connection for these downloads, so check your setup if only Prowlarr uses a VPN.

## 1.2.0

- **If you're updating**, indexer priority now comes before seeders. If your indexers have different priorities, Fablarr may pick different releases. Lower numbers win. Give them the same priority if you want seeders to decide.
- If an indexer can't supply a torrent or NZB, automatic search, **Get best match** and format upgrades try the next clear match from another indexer. Picking a release yourself still tries only that one.
- The same release on two indexers is now listed once for each, so the second can be used if the first has no seeders or fails.

## 1.1.1

- Automatic search now works through due wanted books in one run, rechecking the queue after each book. If an enabled indexer has a recorded problem, it limits the run to one wanted book.

## 1.1.0

- **Quality settings:** choose which formats download by themselves and in what order, set size limits and an ideal size, and list words to prefer or avoid. They start out as M4B and EPUB only, with no size limits or words.
- **Better Usenet choices:** Usenet has no seeders, so equal releases are now ranked by how often they were grabbed, then by age and size. The results show the grabs.
- **Usenet titles:** the poster's name at the end of a title no longer stops a clear match, so more Usenet books can download by themselves.
- **Format upgrades** only fetch formats ticked under Quality. Before, an OGG book could be replaced by an MP3 on the way to an M4B.

## 1.0.0

The first release.

- **Library:** browse your audiobooks and ebooks by author, series, narrator or genre, and see what's missing from a series.
- **Finding books:** through Prowlarr, or Torznab and Newznab indexers you add yourself. Fablarr picks clear matches and asks you about the rest.
- **Download clients:** qBittorrent, Transmission 4, Deluge 2 or rTorrent for torrents, and SABnzbd or NZBGet for Usenet.
- **Importing:** by hard link, copy or, for Usenet, move. Choose your own folder and file names, and preview them for books you already have.
- **Requests:** from Silo, with [Fablarr for Silo](https://github.com/Darhole/fablarr-silo). They can be posted to Discord.
- **Off until you turn them on:** searching and downloading, automatic search, seeding limits and cleanup, deleting books, format upgrades, and trying another release after a failure.

Only qBittorrent, Prowlarr and hard links have been used on a real server so far. The rest has been tested with pretend services. Please [back up](docs/setup.md#update-and-back-up) before you rely on it.
