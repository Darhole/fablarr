# Use it

## Library

Everything you own. A label on the cover shows a book's place in its series, such as "1 of 7". Browse all books, or by author, series, narrator or genre. **All**, **Audiobooks** and **Ebooks** switch between the two kinds, here and in Wanted and Add a book. Filters and searches are kept in the page address, so Back and bookmarks work.

**Check folders** looks again for books you've added or removed yourself. If you change a library folder, books left outside the new folder appear under **Check books**. Fablarr leaves the files where they are.

### Missing books

When you're looking at one series, **Show missing books** lists the ones you can add. For this, Fablarr has to find the book you have in a catalogue that knows its series. If the button isn't there, [match the book by hand](#match-a-book-by-hand), or [put it in a series](#edit-details-and-merge-series) that has the button.

Catalogues don't always agree on a title. If you have *The Titan's Curse*, Fablarr knows that *Percy Jackson and the Titan's Curse* is the same book, as long as the format, author, series and number all match. A different edition, such as a full-cast one, still counts as another book.

If the other title is already on **Wanted**, automatic search skips it and its note says which book you have. You can still search for it by hand, or remove it. In Silo, Library Card shows the book as in the library.

### Match a book by hand

If Fablarr got a book wrong or found no details for it:

1. Open the book in **Library** and choose **Match book**.
2. Search by title, author or series.
3. Compare the subtitles, narrators and years, and press **Match** beside the right one.

Your files and folders stay as they are. If you [save details for other apps](setup.md#book-details-for-other-apps), that file is updated. **Rename existing books** uses the new details if you run it later.

Fablarr keeps your choice when it checks folders, and when you rename or move the folder on the same disk. It won't match a book that's still downloading, or one to a book that's already on your list. If the right book is on **Wanted**, remove it there first.

After a match, Fablarr stops looking for [format upgrades](#format-upgrades) for that copy, as the original download no longer shows which edition it is.

### Edit details and merge series

To correct a library book yourself, open it and choose **Edit details**. You can change the title, author, series and book number. Numbers such as `3.1` work, for a story between two books. The series box suggests names you already have.

If one series shows up twice, such as *Heroes Of Olympus* and *The Heroes of Olympus*, open the one you don't want and choose **Merge series**. Pick the other one and press **Merge**. Its audiobooks and ebooks all move and keep their numbers, including those on **Wanted** or still downloading. To rename a series, type a new name instead.

If Fablarr has the wrong book, use [Match book](#match-a-book-by-hand) instead. After an edit or a merge, Fablarr remembers the book's old title and series, so it isn't added and downloaded again under that name. If you edited one book into another, Fablarr would say you own both. **Match book** clears the old name.

There's no undo for a merge. To take a book back out, edit it.

Your files and folders stay as they are, and scans keep your changes. If you [save details for other apps](setup.md#book-details-for-other-apps), those files are updated. **Rename existing books** uses the new details if you run it later. A library book that's being downloaded again can't be edited until that finishes.

A new book uses the catalogue's name for its series. If that's the old name, merge again. The same goes for a book you restore from the recycle bin.

A changed title, number or series name can stop [format upgrades](#format-upgrades) for a book, as its original download no longer matches.

## Delete and restore books

[Set up a recycle bin](setup.md#recycle-bins-and-format-upgrades) and enable deletion first. Open a library book and press **Delete files**. Check the title, folder, file count and size. Choose **Recycle and return to Wanted** to pause automatic search for this book until you search by hand, or **Recycle and leave the list**. A hard-linked download keeps seeding and using space.

Fablarr can delete a book it found in a scan only if the folder is named after the book (the original title if you matched or edited it by hand) and holds one book file. Delete others yourself, then press **Check folders**.

Deleted books are listed in **Settings > Media Management > Deleting and upgrades**. Press **Restore** to return one to its original folder. That isn't possible if something else is in the folder now, or if the book is downloading or back in the library. The same goes if you took it off the list and then added it again. If a book in the bin has a problem, a warning shows beside it. The others still expire as usual. To go back to the version from before an upgrade, tick **Let Fablarr delete book files** and save. Use **Delete files** on the new version, then **Restore** the old one. If Fablarr finds something in a folder that it doesn't recognize, it leaves the folder alone and says so.

## Format upgrades

[Turn it on](setup.md#recycle-bins-and-format-upgrades) for audiobooks, ebooks or both, and choose where to stop. With the usual order, stopping at MP3 leaves books in MP3 or M4B alone. “Better” follows your format order under [Quality](#quality), and only formats ticked there are fetched. Only the format counts, not the bitrate.

With automatic search on, each book is eligible for an upgrade check about once a week. Fablarr checks at most one upgrade per run, and only when that run has no due wanted books. **Look for an upgrade**, on a book, looks right away and can start a download.

Fablarr only upgrades when it's sure it's the same edition. The new release has to name a better format, English, the same year and, for audiobooks, the same narrators. So does the download your book came from. Books it found in a scan have no record of that, so they stay as they are.

Your book stays where it is until the new one has been checked. Then the old folder goes to the recycle bin and the new version takes its place. The old download stays in the client.

## Rename existing books

Save your patterns in **Settings > Media Management**. Press **Rename existing books**, find books by title or author and tick up to 100. **Preview** shows each old and new folder and any changed filenames. Check the list, then press **Rename**. A book with a conflict stays where it is. Other books can go ahead.

This changes names inside the library only. A hard-linked download keeps seeding under its original name. Back up the database with your library. Scans use the saved paths to recognize custom names even after a pattern changes.

## Add a book

Search by title, author or series, then choose **Add audiobook**, **Add ebook** or both.

**Whole series** starts with every book you don't have ticked. Untick the ones you don't want, then press **Add selected**.

Added books go on the wanted list. If automatic search is on, Fablarr can download them without asking you first.

## Wanted

- **Get best match** searches and downloads the best clear match. If nothing is clear, it leaves the choice to you.
- **Find versions** searches and shows every result with its format, size, torrent seeders or Usenet age and grabs, and anything doubtful about it. After that the button says **Choose version** and opens the saved results. **Search again** refreshes them. "Seeders unknown" means the indexer didn't give a count. Grabs are how many times a Usenet post was downloaded through that indexer, if it says.
- **Editions** lists the different recordings of an audiobook. Pick one, and only releases that name its first narrator will match.
- **Details** has everything else: the required narrator, correcting the title, author or series, and removing the book from the list. Removing it never touches any files.

If an indexer can't supply a usable torrent or NZB, **Get best match**, automatic search and format upgrades try the next clear match from another indexer. This includes an invalid NZB or one that contains a password. If none can supply the file, the book stays in Wanted or, for an upgrade, in your library. When you press **Download** on a particular release, Fablarr tries only that one.

Searches leave out edition labels such as “(Full-Cast Edition)”, and use both titles of a book that Fablarr knows by two. A release uploaded before your edition's year is ruled out, even if it says “Full Cast”. One that doesn't name your edition is left for you to decide.

A result without a matching client tells you which client to set up. Usenet posts outside your age limits also show why they cannot download.

![Choosing a version](images/choose-a-version.png)

## Review

- **Requests:** a book someone asked for, if requests wait for you. Approve it, or decline it with a reason they'll see.
- **Choose a version:** books with search results to pick from.
- **Match downloads:** a download that doesn't fit one book on your list, or a [rar](#zip-and-rar-files) that has to be extracted first. Press **Match files**, choose the book and its files, then **Import book**. The book has to be on your wanted list first. For the other books in a box set, add each to the list, then use **Import another book** under Imported downloads in Activity.
- **Check books:** something else needs a look, such as a library folder that's gone.

**Ignore** stops Fablarr following a download. It stays in the client with its seeding rules, and Fablarr won't pick it by itself again. Ignored downloads are listed in Activity if you change your mind.

## Failed downloads

These settings apply once a job reaches the download client. By default, a failed download waits for you in Review. Under **Settings > Searching** you can have Fablarr block that release and try the next one. Choose any of these:

- **Torrents the client reports as errored.** rTorrent doesn't report this reliably, so for rTorrent use the one below.
- **Also block torrents with no progress,** after the hours you set. Only time spent downloading counts, and it starts over when Fablarr restarts.
- **Failed or encrypted Usenet jobs.**

With [automatic search](#settings) on, Fablarr blocks the failed release and tries another one for a wanted book. With it off, or if an upgrade fails, Fablarr blocks the release and waits for you. **Block and try another**, on a download Fablarr sent, does it right away. It needs the matching option above to be on.

- Fablarr tries up to three clear matches in all, starting with saved results and searching again if needed. If an indexer can't supply the file, Fablarr skips its other matches for this retry.
- A book gets three downloads in 24 hours. After that it waits in Review.
- If several torrents show errors at once, or the download folder is gone, no torrents are blocked. Check the disk first.
- The failed download and its files stay in the client. The one exception is SABnzbd: if you also remove finished Usenet jobs, its failed entry goes from the history, but not the files.

Blocked results remain visible under results that don't match. Use **Settings > Searching > Blocked downloads > Unblock** to allow one again.

## Activity

What's downloading, what's been imported or ignored, and a history.

Fablarr follows Usenet jobs it sent itself. If one fails or needs a password, check the client. Unless you turned on [trying another release](#failed-downloads), the book waits in Review. If you finish the job yourself, use **Match files**.

## Settings

Each part has its own **Save** button. What you've typed on one stays while you look at another, but only until you leave Settings.

- **[Media Management](setup.md#media-management):** folders, naming, categories or labels and client paths for each book type, how finished downloads are imported, [book details for other apps](setup.md#book-details-for-other-apps), and [deleting and upgrades](setup.md#recycle-bins-and-format-upgrades).
- **[Indexers](setup.md#indexers):** Prowlarr's address, which of its indexers to search, and Torznab or Newznab indexers you add directly. If one fails, check its name here for the problem and any pause.
- **[Download Clients](setup.md#download-client):** one torrent client and one Usenet client, with separate [seeding and cleanup](setup.md#seeding-and-cleanup) controls.
- **[Quality](#quality):** which formats, sizes and words you prefer.
- **Searching:**
  - **Automatic search:** starts a run about once a minute when idle and works through due wanted books one at a time. It rechecks the queue after each search, puts books that have never been searched ahead of retries and downloads clear matches. Each book is due again after a day. If an enabled indexer has a recorded problem, Fablarr limits the run to one wanted book. It's off at first.
  - **Release preferences** starts on Prefer torrents. With No preference, [indexer priority](setup.md#indexers) comes before seeders. At the same priority, a torrent with 10 or more seeders beats Usenet, and Usenet beats a torrent with fewer. Retention is the oldest a post may be, in days. Minimum age is the youngest, in minutes. Zero turns a limit off. With a limit on, posts without a date are ruled out.
  - **[Block failed downloads and try the next one](#failed-downloads)**, and the list of blocked releases.
  - **Words to ignore in titles:** for labels an indexer adds to every title. If good releases keep landing in Review because of an "Extra words" label, add the word here.
- **Requests:** the key that lets Fablarr for Silo pass on requests, whether new people may ask, whether requests wait for you, and how many books each person gets. Everyone who has opened Library Card is listed. You can stop someone from asking or give them their own limit.
- **Discord:** posts new, approved, declined and ready requests to a channel. You choose which. Approved and declined are posted when you press the button, and name the person whose request it was. If Discord can't be reached, Fablarr keeps trying for a day. [How to set it up](setup.md#post-requests-to-discord).
- **General:** the optional Hardcover key, Fablarr's password and its version. [Forgot it?](setup.md#change-or-reset-the-password)

### Quality

![Formats and sizes for audiobooks](images/quality.png)

Out of the box, only M4B audiobooks and EPUB ebooks download by themselves. Anything else waits for you. You can change that for audiobooks and ebooks separately:

- **Formats:** tick what may download without asking, and use **Move up** to put your favorite at the top. If a download holds the same book in several formats, the highest on your list is imported. Tick **Format not stated** if your indexers often leave it out, but you may then get a format you didn't want.
- **Smallest and largest size:** a release outside these waits for you. So does one whose size can't be checked, because the indexer didn't give it or the audiobook's length isn't known.
- **Ideal size:** the closest release goes first, ahead of one with more seeders.
- **Words:** releases with a word you prefer, such as “dolby atmos”, go first. That word or phrase also stops counting as a doubt, so more of them can download by themselves. Releases with a word you avoid wait for you.

Audiobook sizes are in MB per hour, so the same setting suits short and long books. Zero turns a size off.

For Usenet posts at the same indexer priority, Fablarr goes by how often a post was grabbed, then how new it is and then its size. [The full order](how-it-works.md#how-a-release-is-judged) covers both.

## Requests from other people

People ask on the Library Card page in Silo. By default everyone may, for 10 books every 7 days, and the book goes straight onto the wanted list. Silo admins have no limit and never need approval. With automatic search on, that can lead to a download without you seeing it first. To decide each time, turn on **Ask me before adding a book** in Settings > Requests.

![Requests waiting for a yes, in Review](images/requests.png)

- Asking for a book that's already wanted follows it, and doesn't count toward the limit.
- People can withdraw a request until its download starts. That takes the book off the list, unless someone else asked for it too or you added it.
- Taking a book off the list yourself shows them their request as declined. If you add it back, they can follow it again.
- Activity's history shows who asked for what.

## Zip and rar files

**Zip:** Fablarr unpacks it for you, if the download has no loose book of the type you want. It takes only your book and extras such as a cover. If the zip holds several books, the download waits in Review, where **Match files** lets you pick one at a time.

**Rar:** Fablarr can't open these. SABnzbd and NZBGet normally unpack them before Fablarr sees the job. If one didn't, extract the book into that job's folder and choose **Match files** in Review. For a torrent:

1. Extract the book into the torrent's own folder, by hand or with a tool such as Unpackerr.
2. Wait a minute after it finishes, so Fablarr knows the files are complete.
3. The download is usually waiting in Review by then. Choose **Match files** there.

**If you use Unpackerr,** add your download folder to it as a watched folder and set these two options:

- `move_back = true`, or it puts the book in a separate `_unpackerred` folder, where Fablarr doesn't look.
- `delete_after = "0s"`, so it never deletes the rar you're seeding or the book before it's imported.

A rar that isn't in a folder of its own stays in Review, so Fablarr can't mix it up with another download.

Fablarr never changes the zip or rar, so the torrent keeps seeding. It also leaves these downloads out of cleanup and Usenet **Move**.

It refuses a zip that needs a password, holds another archive, has links, or has unsafe or duplicate file names. It also refuses one with more than 5,000 files, one that unpacks to more than 20 GB or more than 200 times its packed size, and the rare zip that isn't stored or packed with Deflate. Extract those yourself and add the book to your library by hand. EPUB and CBZ files are zips inside too, but they're kept whole.

## Torrents you add yourself

Use the download folder you chose for audiobooks or ebooks in **Settings > Media Management**. Then check how your client identifies the book type.

- **qBittorrent:** assign the matching category.
- **Transmission:** apply the matching label.
- **Deluge:** set the job’s save path to the exact download folder for that type. Fablarr follows every job there, so keep unrelated downloads elsewhere.
- **rTorrent:** use the matching `custom1` label.

Fablarr checks the client every 20 seconds, even while searching is locked. If the torrent name clearly matches one wanted book, Fablarr imports it when it finishes. For an unclear match, open **Review > Match files**. If the job never appears, check the [client settings and folder mappings](setup.md#if-somethings-wrong).
