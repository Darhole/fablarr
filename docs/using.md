# Use it

## Library

Everything you own. A label on the cover shows a book's place in its series, such as "1 of 7". Browse all books, or by author, series, narrator or genre. **All**, **Audiobooks** and **Ebooks** switch between the two kinds, here and in Wanted and Add a book. Filters and searches are kept in the page address, so Back and bookmarks work.

When Fablarr recognizes a series, **Show missing books** lists the audiobooks and ebooks you can add.

**Check folders** looks again for books you've added or removed yourself. If you change a library folder, books left outside the new folder appear under **Check books**. Fablarr leaves the files where they are.

## Delete and restore books

[Set up a recycle bin](setup.md#recycle-bins-and-format-upgrades) and enable deletion first. Open a library book and press **Delete files**. Check the title, folder, file count and size. Choose **Recycle and return to Wanted** to pause automatic search for this book until you search by hand, or **Recycle and leave the list**. A hard-linked download keeps seeding and using space.

In **Settings > Media Management > Recycle bin**, press **Restore** to return a book to its original folder. An occupied folder or another copy on the list stops the restore. A warning beside a bin entry identifies a problem with that book. Other entries can still expire. To go back to a version from before an upgrade, recycle the replacement first. Check retention before doing this. If Fablarr cannot verify the contents or finds another book, a link or an unexpected subfolder, check the files by hand.

## Format upgrades

Enable upgrades separately for each type in **Media Management**. The order in **Stop upgrading at** runs from best to last. For example, choosing MP3 means an MP3 or M4B needs no upgrade. A different bitrate alone never qualifies.

On an eligible book, **Look for an upgrade** can start a download. Automatic search checks eligible books about once a week, after wanted books. With automatic search off, checks are manual. The release must clearly name a better format, English, the matching year and all known narrators for audio. The original download name must also identify the edition, format, year, English language and narrators. Books found by a scan or imported before Fablarr saved this information stay as they are.

The current book stays available throughout. Fablarr checks the new files first, moves the old folder to the recycle bin and puts the new version at the original path. The old download stays in the client. A successful upgrade leaves requests and ready notifications unchanged.

## Rename existing books

Save your patterns in **Settings > Media Management**. Press **Rename existing books**, find books by title or author and tick up to 100. **Preview** shows each old and new folder and any changed filenames. Check the list, then press **Rename**. A book with a conflict stays where it is. Other books can go ahead.

This changes names inside the library only. A hard-linked download keeps seeding under its original name. Back up the database with your library. Scans use the saved paths to recognize custom names even after a pattern changes.

## Add a book

Search by title, author or series, then choose **Add audiobook**, **Add ebook** or both.

**Whole series** starts with every book you don't have ticked. Untick the ones you don't want, then press **Add selected**.

Added books go on the wanted list. If automatic search is on, Fablarr can download them without asking you first.

## Wanted

- **Get best match** searches and downloads the best clear match. If nothing is clear, it leaves the choice to you.
- **Find versions** searches and shows every result with its format, size, torrent seeders or Usenet age, and anything doubtful about it. After that the button says **Choose version** and opens the saved results. **Search again** refreshes them. "Seeders unknown" means the indexer didn't give a count.
- **Editions** lists the different recordings of an audiobook. Pick one, and only releases that name its first narrator will match.
- **Details** has everything else: the required narrator, correcting the title, author or series, and removing the book from the list. Removing it never touches any files.

Search leaves out edition labels such as “(Full-Cast Edition)” and tries both titles when it knows a book by two names. Fablarr rules out releases uploaded before the chosen edition’s year, even if the title says “Full Cast”. A missing edition alone otherwise leaves the choice to you.

A result without a matching client tells you which client to set up. Usenet posts outside your age limits also show why they cannot download.

![Choosing a version](images/choose-a-version.png)

## Review

- **Requests:** a book someone asked for, if requests wait for you. Approve it, or decline it with a reason they'll see.
- **Choose a version:** books with search results to pick from.
- **Match downloads:** a download that doesn't fit one book on your list. Press **Match files**, choose the book and its files, then **Import book**. For the other books in a box set, use **Import another book** under Imported downloads in Activity.
- **Check books:** something else needs a look, such as a library folder that's gone.

**Ignore** stops Fablarr following a download. It stays in the client with its seeding rules, and Fablarr won't pick it by itself again. Ignored downloads are listed in Activity if you change your mind.

## Failed downloads

Under **Settings > Searching**, enable failed torrents, failed or encrypted Usenet jobs, or a separate number of hours without torrent progress. These start off. Only active downloading counts toward the timer. It starts over when Fablarr restarts. If the download disk disappears or several active torrents report errors at once, check the disk before retrying. rTorrent does not supply a reliable failure flag here. You can use the no-progress option or choose **Block and try another** on a job Fablarr sent.

With automatic search on, Fablarr tries saved clear matches first, then searches if needed. With it off, a block waits for you. **Block and try another** explicitly allows a new search and download. The usual lock, enabled indexers, minimum seeders and Usenet limits still apply. After three downloads for one book in 24 hours, check Review. Failed jobs stay in the client by default. An automatic retry of an upgrade waits for the regular schedule behind Wanted. With Usenet removal enabled, Fablarr can remove an unshared failed SABnzbd history entry. Failed NZBGet jobs stay in history. It keeps failed files, queued jobs and failed torrents. A failed torrent has no verified seeding goal.

Blocked results remain visible under results that don't match. Use **Settings > Searching > Blocked downloads > Unblock** to allow one again.

## Activity

What's downloading, what's been imported or ignored, and a history.

Fablarr follows Usenet jobs it sent itself. If a job fails or needs a password, check the client. Fablarr leaves the book in Review and never retries that job on its own. After resolving the problem, use **Match files** for a completed job.

## Settings

Each part has its own **Save** button. What you've typed on one stays while you look at another, but only until you leave Settings.

- **[Media Management](setup.md#media-management):** folders, naming styles, categories or labels, and client paths for each book type.
- **[Indexers](setup.md#indexers):** Prowlarr's address, which of its indexers to search, and Torznab or Newznab indexers you add directly. If one fails, check its name here for the problem and any pause.
- **[Download Clients](setup.md#download-client):** one torrent client and one Usenet client, with separate [seeding and cleanup](setup.md#seeding-and-cleanup) controls.
- **Searching:**
  - **Automatic search:** looks for each wanted book once a day and downloads clear matches by itself. It's off at first.
  - **Release preferences** starts on Prefer torrents. Choose Prefer Usenet or No preference if you like. With no preference, Usenet comes after torrents with at least 10 seeders and before those with fewer. Retention is the oldest post in days and minimum age is the youngest in minutes. Zero disables each limit. An unknown date cannot pass an active limit. Fablarr uses the original Usenet post date when available.
  - **Words to ignore in titles:** for labels an indexer adds to every title. If good releases keep landing in Review because of an "Extra words" label, add the word here.
- **Requests:** the key that lets Fablarr for Silo pass on requests, whether new people may ask, whether requests wait for you, and how many books each person gets. Everyone who has opened Library Card is listed. You can stop someone from asking or give them their own limit.
- **Discord:** posts new, approved, declined and ready requests to a channel. You choose which. Approved and declined are posted when you press the button, and name the person whose request it was. If Discord can't be reached, Fablarr keeps trying for a day. [How to set it up](setup.md#post-requests-to-discord).
- **General:** the optional Hardcover key and Fablarr's password. [Forgot it?](setup.md#change-or-reset-the-password)

## Requests from other people

People ask on the Library Card page in Silo. By default everyone may, for 10 books every 7 days, and the book goes straight onto the wanted list. Silo admins have no limit and never need approval. With automatic search on, that can lead to a download without you seeing it first. To decide each time, turn on **Ask me before adding a book** in Settings > Requests.

![Requests waiting for a yes, in Review](images/requests.png)

- Asking for a book that's already wanted follows it, and doesn't count toward the limit.
- People can withdraw a request until its download starts. That takes the book off the list, unless someone else asked for it too or you added it.
- Taking a book off the list yourself shows them their request as declined. If you add it back, they can follow it again.
- Activity's history shows who asked for what.

## Torrents you add yourself

Use the download folder you chose for audiobooks or ebooks in **Settings > Media Management**. Then check how your client identifies the book type.

- **qBittorrent** — Assign the matching category.
- **Transmission** — Apply the matching label.
- **Deluge** — Set the job’s save path to the exact download folder for that type. Fablarr follows every job there, so keep unrelated downloads elsewhere.
- **rTorrent** — Use the matching `custom1` label.

Fablarr checks the client every 20 seconds, even while searching is locked. If the torrent name clearly matches one wanted book, Fablarr imports it when it finishes. For an unclear match, open **Review > Match files**. If the job never appears, check the [client settings and folder mappings](setup.md#if-somethings-wrong).
