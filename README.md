# Fablarr

Like Sonarr and Radarr, but for audiobooks and ebooks. You say which books you want. Fablarr finds them through Prowlarr, downloads them with qBittorrent and puts them in your library, while the downloads keep seeding.

![The library](docs/images/library.png)

## What it does

- **Library:** browse by author, series, narrator or genre, with search and filters. See which books you're missing in series Fablarr recognizes.
- **Adding books:** search by title, author or series, and add the audiobook, the ebook or the whole series.
- **Choosing a version:** the right book first, then M4B or EPUB, then the most seeders. Anything unclear waits for you on one Review page, with the reasons.
- **Importing:** hard links, so a book takes up space once and the download isn't touched. Box sets can be split into their books.
- **Requests:** with [Fablarr for Silo](https://github.com/Darhole/fablarr-silo), other people can ask for books from inside Silo, with a limit for each person.
- **By hand too:** torrents you add to qBittorrent yourself are matched to your list.

It works on phones and computers, in light and dark. It has no packages to install and no build step: only Node 24 or newer, or Docker.

## Guides

- [Set it up](docs/setup.md): install, settings, updating, backups and unlocking
- [Use it](docs/using.md): each page, and what to do when it asks you something
- [How it works](docs/how-it-works.md): the rules it follows, its safety limits, and a map of the code

## Try it first

```sh
npm run demo
```

Open http://127.0.0.1:8799. The demo uses made-up books, a pretend Prowlarr and qBittorrent, and a temporary folder, so nothing is really downloaded. Looking up real books on the Add page does go online.

## It starts locked

A new install can look up books, but it can't search torrent sites or download anything until you set `TRACKER_ACCESS` to `on`. Then it only searches the sites you tick in Settings. Automatic search is off at first. See [Unlock it](docs/setup.md#unlock-it).

You're responsible for following the rules of every site you use it with, including any on automated tools.
