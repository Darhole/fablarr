# How it works

## From wanted to library

1. A book goes on the wanted list.
2. Fablarr asks Prowlarr to search the ticked sites, first for title and author, then for the title alone if nothing came back.
3. Each result is judged as a match, unsure or no.
4. The best match goes through Prowlarr to the chosen client. Fablarr requests unlimited seeding in qBittorrent. Check the seeding rules in other clients.
5. Every 20 seconds Fablarr checks the configured categories, labels or save folders. It also [matches downloads you added yourself](using.md#torrents-you-add-yourself).
6. For a finished download, Fablarr translates the client’s path to the local download folder for that book type and hard-links the selected files into its library.

## How a release is judged

`src/match.ts` reads the release title and takes away everything it can explain: the title, author, series and number, narrator, format, year and quality.

- **No:** a different title or series number, abridged, in another language, or the wrong kind of book.
- **Unsure:** words left over, a box set, part of a book, no author or format named, a format other than M4B or EPUB, or your chosen narrator isn't named.
- **Match:** nothing left to question.

Among matches, the most seeders wins. A release with no seeders, or whose site doesn't say how many it has, is never chosen automatically.

## Where books go

Each book type has its own [library folder and naming style](setup.md#media-management). With the default series layout, an audiobook goes here.

```
Audiobooks/Author/Series/02 - Title/
Audiobooks/Author/Title/              (no series)
```

Ebooks default to the same layout in `Ebooks/`. The other naming styles skip the series folder and use either the title alone or the author and title together. An existing folder is reused when only the spelling differs, such as "J.K." and "J. K.". Discs become `Disc 1`, `Disc 2` and so on.

If a download could be more than one book, Fablarr asks rather than guesses.

## Safety limits

**The lock.** Unless `TRACKER_ACCESS` is exactly `on`, Fablarr can't search torrent sites, fetch a torrent or add one to a client. This is checked separately in the app, in the Prowlarr code and in each client adapter, and the page can't change it. While locked it still reads the client's list and imports finished books.

**Downloads.** It can only list and add torrents. There is no code to pause, move, rename or delete one. A hard link is the same file under a second name, so if you edit a book in the library yourself, the download changes too.

**The library.** It never overwrites a book. If the folder exists, it stops and tells you. If an import fails, it removes only the links it just made.

**Sites.** It never contacts one directly. Searches and torrent files go through Prowlarr, and links or redirects to other websites are refused. If a site gives a magnet link, the client gets that.

**What it keeps.** Covers aren't stored; your browser loads them from the book sites. A book's search results go once it's in the library or off the list, or after 30 days, and only the latest 5,000 lines of history stay. A library of 5,000 books takes about 11 MB on disk. Search results, lists and torrent files are refused past 20 MB, and Node, which runs it, may keep 512 MB in its main memory area. In all it can use somewhat more.

**Privacy.** Download and tracker links are kept out of the page. Unexpected errors are shown without their details.

**The page.** When Compose supplies no password and none is saved, the first visit requires the latest setup code from the server log. Other APIs and background tasks wait until setup finishes. The page checks a password on every request. Fablarr saves a salted scrypt hash and remembers a verified sign-in with a temporary key in memory. Wrong guesses are slowed down. Text from other services is never treated as code.

**Requests.** Another app needs the request key, which opens only the request API. Wrong keys are slowed down too. Each profile can run two catalogue lookups at once and 30 a minute. Up to six profiles can look up books at once, with 120 lookups a minute in all. Asking only adds a book to the wanted list, and what the app gets back never names releases, sites or files. The calls are described in [Fablarr for Silo's API.md](https://github.com/Darhole/fablarr-silo/blob/main/API.md).

## What it talks to

| Service | For | What it's sent |
|---|---|---|
| Prowlarr | Searching and fetching torrents | Title and author |
| Selected download client | Adding and following downloads | The torrent |
| Audible | Book details, series and recordings | Your search, a title and author, or a book or series ID |
| Hardcover | Missing series and more books, if you gave it a key | Your search or a series ID |
| Open Library | More books | Your search |
| Apple Books | Missing covers and descriptions, and searches that find little | Your search, or a title and author |

Covers load in your browser straight from the last four.

## The code

| File | What it does |
|---|---|
| `src/main.ts`, `src/config.ts` | Starting up, and settings |
| `src/password.ts`, `src/connections.ts` | First setup, sign-in and service settings |
| `src/app.ts` | Ties it together: adding, searching, downloading, following and importing |
| `src/match.ts` | Judges releases and puts them in order |
| `src/importer.ts` | Works out which files are the book, and links them |
| `src/lookup.ts`, `src/hardcover.ts` | Book details |
| `src/prowlarr.ts`, `src/torrent.ts` | Prowlarr and torrent files |
| `src/clients.ts`, `src/download.ts`, `src/qbit.ts`, `src/rtorrent.ts` | Client selection, download details and client calls |
| `src/media.ts` | Paths, categories and folder checks |
| `src/store.ts` | Its records, in one SQLite file |
| `src/requests.ts` | What other people ask for, and their limits |
| `src/server.ts` | The page's API, the request API, the password, and checks on what comes in |
| `src/http.ts`, `src/errors.ts` | Limits on what's read, and which errors people may see |
| `public/setup.html`, `public/setup.js` | First visit, setup code and password |
| `public/connections.js` | Service tests, logins, media folders, remote paths and password changes |
| `public/library.js` | The library, categories and filters |
| `public/books.js` | Adding, book details and the wanted list |
| `public/choose.js` | Choosing a version, an edition or files |
| `public/app.js`, `public/ui.js` | The other pages, and shared buttons and dialogs |

## Tests

```sh
npm test
```

They use pretend services and temporary folders, and never go online. `test/setup.ts` and `test/fakes.ts` hold the shared parts. The rest are grouped by topic.
