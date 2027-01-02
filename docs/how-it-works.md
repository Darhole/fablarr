# How it works

## From wanted to library

1. A book goes on the wanted list.
2. Fablarr searches enabled Prowlarr and direct indexers in parallel, first for title and author, then for the title alone if nothing came back.
3. Each result is judged as a match, unsure or no.
4. The best clear match goes to the matching client as a torrent, magnet or NZB file. New torrents use the saved [seeding rules](setup.md#seeding-and-cleanup) where supported.
5. Every 20 seconds Fablarr checks the configured categories, labels or save folders. It also [matches downloads you added yourself](using.md#torrents-you-add-yourself).
6. For a finished download, Fablarr translates the client’s path to the local download folder for that book type and imports the selected files into a new library folder.

## Automatic search queue

Between books, Fablarr rechecks search settings and asks SQLite for the next due wanted book. It picks the oldest search first, treating books with no search history as oldest and breaking ties by item ID. Books paused until a manual search and books already attempted in the current run are skipped. A recorded problem on an enabled indexer limits the run to one wanted book. If a wanted search throws an error while the book is still listed and automatic search is still on, automatic search pauses for an hour.

## How a release is judged

`src/match.ts` reads the release title and takes away everything it can explain: the title, author, series and number, narrator, format, year and quality.

- **No:** a different title or series number, abridged, in another language, or the wrong kind of book.
- **Unsure:** words left over, a box set, part of a book, no author named, no format named (unless you allow that), a format you haven't ticked, a size outside your limits, a word you avoid, or your chosen narrator isn't named.
- **Match:** nothing left to question.

Usenet titles often look like `Mira.West.Low.Tide.2019.EPUB-NAME`, where the last word is whoever posted it. Fablarr ignores that word for Usenet only, unless it looks like an ordinary word, a language or a part number.

All indexers get the same search terms. Fablarr removes an edition label such as “(Full-Cast Edition)” and tries both names of books it knows under two titles. An upload from a year before the chosen recording came out cannot match, even if the title says “Full Cast”.

Results from one indexer with the same protocol, title ignoring case and byte count appear once. Blocked results are kept separate. If two indexers have the same release, both copies are listed and each can count as a possible match.

Ranking goes down this list until something separates two releases:

1. How well it matches the book.
2. Your format order. Formats you haven't ticked count as equal.
3. How many of your preferred words it has.
4. Your torrent or Usenet preference.
5. How close it is to your ideal size, in steps, so being within about a fifth counts as exact.
6. [Indexer priority](setup.md#indexers). Lower numbers win.
7. Most seeders. With no torrent or Usenet preference, Usenet ranks between 10 and 9 seeders at the same priority.
8. For Usenet only: most grabs, then newest, then largest. A grab is one download through the indexer. Grabs and age go in steps (1 to 9, 10 to 99 and so on), so small differences don't decide.

Automatic choices need a configured client. Torrents need a known seeder count that meets the indexer's minimum. Usenet posts must be within any age limits. Fablarr skips posts marked as password-protected and rejects NZBs that contain a password.

Automatic search, **Get best match** and format upgrades try up to three clear matches. If an indexer can't supply a torrent or NZB, or sends something else such as a login page, Fablarr skips that indexer's other results for this search and tries the next match. If none works, it reports the first fetch error. During an automatic run it also pauses searching for an hour. A download client error stops the attempt straight away.

Each indexer has a separate timeout. Direct calls to one origin start at least two seconds apart. After repeated failures or a rate limit, the delay grows up to an hour, longer if Retry-After requires it. These pauses last until their time runs out or Fablarr restarts. There is no RSS polling.

## Where books go

Each book type has its own [library folder and naming style](setup.md#media-management). With the default series layout, an audiobook goes here.

```
Audiobooks/Author/Series/02 - Title/
Audiobooks/Author/Title/              (no series)
```

Ebooks default to the same layout in `Ebooks/`. The other presets skip the series folder. Custom folders follow your pattern and scans remember the book by its saved path. A scan without that database may misread or miss custom folders. An existing folder is reused when only the spelling differs, such as "J.K." and "J. K.". Discs become `Disc 1`, `Disc 2` and so on.

If a download could be more than one book, Fablarr asks rather than guesses.

## Safety limits

**The lock.** Unless `TRACKER_ACCESS` is exactly `on`, Fablarr can't test a direct indexer, search indexers, fetch a torrent or NZB or add a job to a client. This is checked separately in the app, in the Prowlarr code and in each client adapter, and the page can't change it. While locked it still reads the client's list and imports finished books.

**Imports and cleanup.** A marker hides incomplete copies from scans. Fablarr waits until a copy is safely on the disk before it records the import. It recognizes files by name, size and times, and by file number too while it works on them. Before cleaning up finished downloads, it checks that the job is its own, that the library has the book and that no other job uses the files. See [client limits](setup.md#seeding-and-cleanup).

**Interrupted imports.** Fablarr saves a list of the files it's about to make, and updates it as each one is finished. If it stops before the import is recorded, it removes those files the next time it starts and imports the download again. It does this only if the folder is the one it made, each finished file still matches, nothing else is inside and every original is still in Downloads, unchanged. A copy that was cut off has no final size or time to compare. Fablarr knows it by its exact name in that folder, by being next on the list and by holding nothing but the start of the original. If anything doesn't fit, it leaves the whole folder alone and History says which to check. If a disk is away or the folders in Settings have changed, it keeps the list for next time.

**Archives.** Fablarr [unpacks a zip](using.md#zip-and-rar-files) to hidden temporary files with random names in the library, never into Downloads, and checks each file's size and checksum before it goes in the book's folder. It refuses links, passwords, zips inside zips, and files that expand to more than 200 times their packed size. Downloads that hold a zip or rar are never moved or cleaned up. Temporary files left by a restart are removed at the next start.

**Books you own.** Two titles count as the same book if the author and title match once case, accents and punctuation are ignored. They also do if the format, author, series and number match, and one title only adds words from the start of the series name. An edition named in one title or subtitle and not the other keeps them apart in that second case. After you edit a library book or merge its series, its earlier title and series count too, until you match it again. Library Card, adding a book and automatic search all use this check.

**Client paths.** Windows paths are compared without regard to case or slash direction. Linux and Mac ones have to match exactly. Two drive letters or shares can lead to the same folder, so before Move or cleanup removes a file, Fablarr looks for the same file name in downloads on other drives. If it can't tell, cleanup keeps the original, and a Move import stops and asks you to choose **Copy**.

**Folders.** Before it reads, moves or deletes anything, Fablarr checks that it's inside a library, download or recycle bin folder from Settings, with no symbolic link on the way. Inside the media folder it checks from there, and anywhere else from the top. The one exception is a hard link import, where a link that stays inside the same download or library folder is allowed. It refuses its own data folder and system folders. If `MEDIA_DIR` changes and any of your folders are inside the old or new one, it pauses until you've checked them. If a library is missing or completely empty, Fablarr takes its disk to be away and keeps its books on the list. So if you delete your last book by hand, take it off the list yourself.

**Library changes.** Fablarr saves a recovery plan before a [rename](using.md#rename-existing-books), [recycle or restore](using.md#delete-and-restore-books) or [upgrade](using.md#format-upgrades). If it's interrupted, it puts things back the next time it starts. If emptying the bin is interrupted, it checks what's left before carrying on.

**Book details.** Fablarr writes [metadata.opf](setup.md#book-details-for-other-apps) to a temporary file in the book's folder, waits until it's on the disk, checks the folder again and then swaps it in. It never opens an existing `metadata.opf` for writing, because that could be a hard link to a download. It replaces one only if it wrote that file itself and the file's size and times haven't changed. It saves the temporary file's name first, so a restart can clear it up. Its own file doesn't stop an upgrade or a deletion, and a book's size counts only the book files.

**[Failed downloads](using.md#failed-downloads).** A blocked torrent is known by its info hash, which Fablarr checks again before sending anything to the client. A blocked Usenet post is known by its indexer, title and size.

**Indexers.** Prowlarr results must link to Prowlarr. If Prowlarr redirects a download, Fablarr follows it to the indexer without Prowlarr's API key, and refuses to go back to Prowlarr or on to a private address, unless that's an indexer's own address in Prowlarr. It looks up a name before each hop, which can't catch a name that changes straight afterwards. Direct download links and redirects stay on the indexer’s own origin. Torrents can also use magnets. Fablarr checks NZB structure and sends the file contents to the client. It checks both the job ID and a random prefix in the job name. If finished files are shared by several jobs or may be older than the job, you choose the files in Review.

**What it keeps.** Covers aren't stored; your browser loads them from the book catalogues. A book's search results go once it's in the library or off the list, or after 30 days, and only the latest 5,000 lines of history stay. A library of 5,000 books takes about 11 MB on disk. Direct XML replies are limited to 4 MB. Prowlarr results, client lists, NZBs and torrent files are refused past 20 MB, and Node, which runs Fablarr, may keep 512 MB in its main memory area. In all, Fablarr can use somewhat more.

**Privacy.** Download and tracker links are kept out of the page. Once you've signed in, a message can name a file, folder or service address, without any login or key in it. Library Card, the setup page and the container's log get a shorter version without those. Any other unexpected error is shown without its details.

**The page.** When Compose supplies no password and none is saved, the first visit requires the latest setup code from the server log. Other APIs and background tasks wait until setup finishes. The page checks a password on every request. Fablarr saves a salted scrypt hash and remembers a verified sign-in with a temporary key in memory. Wrong guesses are slowed down. Text from other services is never treated as code.

**Requests.** Another app needs the request key, which opens only the request API. Wrong keys are slowed down too. Each profile can run two catalogue lookups at once and 30 a minute. Up to six profiles can look up books at once, with 120 lookups a minute in all. Asking only adds a book to the wanted list, and what the app gets back never names releases, protocols, indexers or files. The calls are described in [Fablarr for Silo's API.md](https://github.com/Darhole/fablarr-silo/blob/main/API.md).

**Discord.** Off until you save a webhook. A declined request's reason stays private. Only the webhook's number and token are kept, so posts can only go to Discord, and the page never gets them back. Posts can't ping anyone.

## What it talks to

| Service | For | What it's sent |
|---|---|---|
| Prowlarr or selected direct indexers | Searching and fetching releases | Title and author |
| Indexers Prowlarr redirects to | Fetching a torrent or NZB | The download link, which can include your key for that indexer |
| Selected download client | Adding and following downloads | Torrent, magnet or NZB contents |
| Audible | Book details, series and recordings | Your search, a title and author, or a book or series ID |
| Hardcover | Missing series and more books, if you gave it a key | Your search or a series ID |
| Open Library | More books | Your search |
| Apple Books | Missing covers and descriptions, and searches that find little | Your search, or a title and author |
| Discord | Posts about requests, if you gave it a webhook | The book's title, author, year, type and cover address, and who asked |

Covers load in your browser straight from Audible, Hardcover, Open Library and Apple Books. Discord fetches the covers in its posts itself.

## The code

| File | What it does |
|---|---|
| `src/main.ts`, `src/config.ts` | Starting up, and settings |
| `src/password.ts`, `src/connections.ts` | First setup, sign-in and service settings |
| `src/app.ts` | Ties it together: adding, searching, downloading, following and importing |
| `src/match.ts` | Judges releases and puts them in order |
| `src/archives.ts`, `src/zip.ts` | Finds extracted books beside rar files and streams selected zip entries to temporary files in the library |
| `src/importer.ts` | Chooses the book files and scans the library |
| `src/unfinished.ts` | Clearing up imports that a restart cut off |
| `src/transfer.ts`, `src/naming.ts`, `src/rename.ts` | Imports, naming patterns and library renames |
| `src/recycle.ts`, `src/upgrades.ts` | Recycle bin, restore, expiry, upgrade checks and move recovery |
| `src/opf.ts` | Saves book details in metadata.opf for other apps |
| `src/failures.ts` | Identifying blocked releases |
| `src/seeding.ts`, `src/cleanup.ts` | Seeding limits and checks before removing finished downloads |
| `src/lookup.ts`, `src/hardcover.ts` | Book details |
| `src/indexers.ts`, `src/xml.ts`, `src/usenet.ts` | Direct connections, XML limits and Usenet clients |
| `src/prowlarr.ts`, `src/torrent.ts` | Prowlarr and torrent files |
| `src/clients.ts`, `src/download.ts`, `src/qbit.ts`, `src/rtorrent.ts` | Client selection, download details and client calls |
| `src/media.ts`, `src/client-path.ts` | Paths, categories and folder checks, and Windows client paths |
| `src/store.ts` | Its records, in one SQLite file |
| `src/requests.ts` | What other people ask for, and their limits |
| `src/discord.ts` | Posts about requests, sent through a Discord webhook |
| `src/server.ts` | The page's API, the request API, the password, and checks on what comes in |
| `src/http.ts`, `src/errors.ts` | Limits on what's read, and which errors people may see |
| `public/setup.html`, `public/setup.js` | First visit, setup code and password |
| `public/connections.js`, `public/indexers.js` | Service tests, logins, media folders, remote paths and password changes |
| `public/library.js` | The library, categories and filters |
| `public/ownership.js` | Deciding whether two titles are the same book, for the page and the server |
| `public/books.js` | Adding, book details and the wanted list |
| `public/choose.js` | Choosing a version, an edition or files, and matching a book by hand |
| `public/app.js`, `public/ui.js` | The other pages, and shared buttons and dialogs |

## Tests

```sh
npm test
```

They use pretend services and temporary folders, and never go online. `test/setup.ts` and `test/fakes.ts` hold the shared parts. The rest are grouped by topic. GitHub runs them on every change to `main`, along with checks for types, leaked secrets and whether the container starts.
