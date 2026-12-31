# How it works

## From wanted to library

1. A book goes on the wanted list.
2. Fablarr searches enabled Prowlarr and direct indexers in parallel, first for title and author, then for the title alone if nothing came back.
3. Each result is judged as a match, unsure or no.
4. The best clear match goes to the matching client as a torrent, magnet or NZB file. New torrents use the saved [seeding rules](setup.md#seeding-and-cleanup) where supported.
5. Every 20 seconds Fablarr checks the configured categories, labels or save folders. It also [matches downloads you added yourself](using.md#torrents-you-add-yourself).
6. For a finished download, Fablarr translates the client’s path to the local download folder for that book type and imports the selected files into a new library folder.

## How a release is judged

`src/match.ts` reads the release title and takes away everything it can explain: the title, author, series and number, narrator, format, year and quality.

- **No:** a different title or series number, abridged, in another language, or the wrong kind of book.
- **Unsure:** words left over, a box set, part of a book, no author or format named, a format other than M4B or EPUB, or your chosen narrator isn't named.
- **Match:** nothing left to question.

All indexers get the same search terms. Fablarr removes an edition label such as “(Full-Cast Edition)” and tries both names of books it knows under two titles. An upload from a year before the chosen recording came out cannot match, even if the title says “Full Cast”.

Results with the same protocol, title ignoring case and byte count appear once. Lower indexer priority wins that choice. Ranking puts the right book first, then M4B or EPUB, then the protocol preference and most seeders. Priority breaks remaining ties. With no preference, Usenet ranks between 10 and 9 seeders. Automatic choices need a configured client, a known seeder count meeting the minimum for torrents, or a post within any Usenet age limits.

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

**Downloads.** By default it leaves downloads alone. For copies it records the source and library file identities, including size and modification time. Usenet Move checks every copy before removing any imported originals. A hard link is the same file under a second name, so if you edit a book in the library yourself, the download changes too.

**The library.** It never overwrites a book. If the folder exists, it stops and tells you. Copies run asynchronously. A marker keeps unfinished folders out of scans, even after a crash. On failure Fablarr removes only files it made and can still identify. Renames save a recovery plan before the first change. A failed rename rolls back that book. Restarting also checks for an interrupted rename before scanning.

**Cleanup.** Only new jobs sent by Fablarr have ownership records. For eligible torrents a random tag or label must still match. Usenet uses the client, address, job ID and random name prefix. Fablarr requires a complete automatic import and checks the files again. It checks other jobs, including torrents outside the book categories. The client removal call keeps data. If you chose file deletion, Fablarr checks again before removing individual originals. It never deletes whole download folders.

**Recycling.** Before a move, Fablarr records the original and destination paths and a fingerprint of the folder and files. A delete or restore is a folder rename. An upgrade first builds a checked copy or hard link in a hidden sibling folder, then uses two renames. The database commits the new state and clears the recovery plan together. After an interruption Fablarr reverses uncommitted moves before scanning. If paths or files changed, restore the original mounts and files before restarting. Check any hidden staging folders by hand. Expiry checks the saved entry and each file before removing it. It never clears an entire directory tree blindly.

**Retries.** The torrent block key is its info hash. A fingerprint of the download link also identifies a saved result when the indexer omits the hash. An unfamiliar link may only reveal the blocked hash when Fablarr reads the torrent, before it sends anything to the client. For Usenet the key comes from indexer number, title and size. A rolling 24-hour download count survives restarts.

**Indexers.** Prowlarr results must come back through Prowlarr. Direct download links and redirects stay on the indexer’s own origin. Torrents can also use magnets. Fablarr checks NZB structure and sends the file contents to the client. It checks both the job ID and a random prefix in the job name. If finished files are shared by several jobs or may be older than the job, you choose the files in Review.

**What it keeps.** Covers aren't stored; your browser loads them from the book catalogues. A book's search results go once it's in the library or off the list, or after 30 days, and only the latest 5,000 lines of history stay. A library of 5,000 books takes about 11 MB on disk. Direct XML replies are limited to 4 MB. Prowlarr results, client lists, NZBs and torrent files are refused past 20 MB, and Node, which runs it, may keep 512 MB in its main memory area. In all it can use somewhat more.

**Privacy.** Download and tracker links are kept out of the page. Unexpected errors are shown without their details.

**The page.** When Compose supplies no password and none is saved, the first visit requires the latest setup code from the server log. Other APIs and background tasks wait until setup finishes. The page checks a password on every request. Fablarr saves a salted scrypt hash and remembers a verified sign-in with a temporary key in memory. Wrong guesses are slowed down. Text from other services is never treated as code.

**Requests.** Another app needs the request key, which opens only the request API. Wrong keys are slowed down too. Each profile can run two catalogue lookups at once and 30 a minute. Up to six profiles can look up books at once, with 120 lookups a minute in all. Asking only adds a book to the wanted list, and what the app gets back never names releases, protocols, indexers or files. The calls are described in [Fablarr for Silo's API.md](https://github.com/Darhole/fablarr-silo/blob/main/API.md).

**Discord.** Off until you save a webhook. A declined request's reason stays private. Only the webhook's number and token are kept, so posts can only go to Discord, and the page never gets them back. Posts can't ping anyone.

## What it talks to

| Service | For | What it's sent |
|---|---|---|
| Prowlarr or selected direct indexers | Searching and fetching releases | Title and author |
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
| `src/importer.ts` | Chooses the book files and scans the library |
| `src/transfer.ts`, `src/naming.ts`, `src/rename.ts` | Imports, naming patterns and library renames |
| `src/recycle.ts`, `src/upgrades.ts` | Recycle bin, restore, expiry, upgrade checks and move recovery |
| `src/failures.ts` | Identifying blocked releases |
| `src/seeding.ts`, `src/cleanup.ts` | Seeding limits and checks before removing finished downloads |
| `src/lookup.ts`, `src/hardcover.ts` | Book details |
| `src/indexers.ts`, `src/xml.ts`, `src/usenet.ts` | Direct connections, XML limits and Usenet clients |
| `src/prowlarr.ts`, `src/torrent.ts` | Prowlarr and torrent files |
| `src/clients.ts`, `src/download.ts`, `src/qbit.ts`, `src/rtorrent.ts` | Client selection, download details and client calls |
| `src/media.ts` | Paths, categories and folder checks |
| `src/store.ts` | Its records, in one SQLite file |
| `src/requests.ts` | What other people ask for, and their limits |
| `src/discord.ts` | Posts about requests, sent through a Discord webhook |
| `src/server.ts` | The page's API, the request API, the password, and checks on what comes in |
| `src/http.ts`, `src/errors.ts` | Limits on what's read, and which errors people may see |
| `public/setup.html`, `public/setup.js` | First visit, setup code and password |
| `public/connections.js`, `public/indexers.js` | Service tests, logins, media folders, remote paths and password changes |
| `public/library.js` | The library, categories and filters |
| `public/books.js` | Adding, book details and the wanted list |
| `public/choose.js` | Choosing a version, an edition or files |
| `public/app.js`, `public/ui.js` | The other pages, and shared buttons and dialogs |

## Tests

```sh
npm test
```

They use pretend services and temporary folders, and never go online. `test/setup.ts` and `test/fakes.ts` hold the shared parts. The rest are grouped by topic.
