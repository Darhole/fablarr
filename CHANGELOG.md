# Fablarr changes

## Unreleased

- Fablarr can save each book's details in a `metadata.opf` file for Silo, Audiobookshelf and Calibre. Turn it on under **Settings > Media Management**. A button there does the books you already have. It leaves the book files and anyone else's metadata files alone. [How it works](docs/setup.md#book-details-for-other-apps).
- A book's size now counts only its book files, so adding a cover to a matched book and then renaming its folder no longer loses the match. This applies to books added from this version on, and to others once their details are saved.
- If Fablarr stops during an import, it clears up the unfinished copy when it starts again and imports the book afresh. It removes only files it made, and only while the whole download is still there. Otherwise it leaves the folder alone and **History** says which one to check. Folders left by earlier versions still need [clearing by hand](FAQ.md#what-do-i-do-with-an-unfinished-copy).
- Open a library book and choose **Match book** to correct its catalogue entry or pick another edition. Fablarr remembers the match across scans and leaves your files alone.
- Fablarr can import books from zip files and find books extracted beside a rar in a torrent’s own folder. It leaves the archives in place.
- **Show missing books** and **Whole series** now recognize books you own when the catalogue adds part of the series name to the title. Adding or requesting one of these books no longer puts it on your list twice. Automatic search skips existing duplicates on **Wanted** and shows the title you already own.
- Ebook searches through Prowlarr now find books on indexers that only use the general Books category.
- Fablarr now accepts Windows drive letters and network paths for torrent and Usenet clients.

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
