# Fablarr

Like Sonarr and Radarr, but for audiobooks and ebooks. You say which books you want. Fablarr finds them through Prowlarr or direct Torznab and Newznab indexers, sends them to your torrent or Usenet client and imports finished books into your library.

![The library](docs/images/library.png)

## What it does

- **Library:** browse by author, series, narrator or genre, with search and filters. See which books you're missing in a series. If Fablarr got a book wrong, [match it by hand](docs/using.md#match-a-book-by-hand). You can also [edit a book's details or merge two series](docs/using.md#edit-details-and-merge-series).
- **Adding books:** search by title, author or series, and add the audiobook, the ebook or the whole series.
- **Choosing a version:** the right book first, then the formats, words and sizes you prefer. It starts with M4B and EPUB. Anything unclear waits for you on one Review page, with the reasons.
- **Importing:** hard links by default, so a book takes up space once. You can copy instead, or move finished Usenet files. Box sets can be split into their books, and [zip files](docs/using.md#zip-and-rar-files) are unpacked.
- **Naming:** pick a folder style or write your own, for folders and files. A preview shows what would change in your existing library.
- **Requests:** with [Fablarr for Silo](https://github.com/Darhole/fablarr-silo), other people can ask for books from inside Silo, with a limit for each person. Requests can be posted to a Discord channel.
- **Your own downloads:** Fablarr also notices [torrents you add yourself](docs/using.md#torrents-you-add-yourself) and matches them to your wanted list.

These are there if you want them, and off until you turn them on: [automatic search](docs/using.md#settings), [seeding limits and cleanup](docs/setup.md#seeding-and-cleanup), [deleting books, with a recycle bin](docs/using.md#delete-and-restore-books), [upgrades to a better format](docs/using.md#format-upgrades), [book details for Silo and other apps](docs/setup.md#book-details-for-other-apps) and [trying another release after a download fails in the client](docs/using.md#failed-downloads).

It works on phones and computers, in light and dark.

## Install with Docker

Fablarr runs next to Sonarr and Radarr, from a ready-made image for Intel, AMD and ARM. Copy the [example Compose file](compose.example.yml), set your account and folders, and start it. The [setup guide](docs/setup.md#install) has each step.

It works with one torrent client, one Usenet client or both:

| Client | How Fablarr finds its downloads |
|---|---|
| qBittorrent | Category |
| Transmission 4 | Label |
| Deluge 2 | Its own folder for each book type |
| rTorrent | `custom1` label |
| SABnzbd or NZBGet | The jobs Fablarr sent |

The client can run on another computer, [Windows included](docs/setup.md#a-client-on-windows), if Fablarr can reach the finished files too.

Audiobooks and ebooks each have their own library and download folders, which can be on different disks or shares. See [the examples](docs/setup.md#folders).

<details>
<summary>See the setup screens</summary>

**First visit:** the one-time code is in the container's log.

![Setup code and new password fields](docs/images/first-run.png)

**Download client:** this example uses qBittorrent in Docker.

![Client selector, address, login options and media root](docs/images/download-client.png)

**Media Management:** these paths match the [two-disk example](docs/setup.md#media-management).

![Library and download folders, and naming, for audiobooks and ebooks](docs/images/media-management.png)

</details>

## Guides

- [Set it up](docs/setup.md): install, settings, updating, backups and unlocking
- [Use it](docs/using.md): each page, and what to do when it asks you something
- [How it works](docs/how-it-works.md): the rules it follows, its safety limits, and a map of the code
- [Frequently asked questions](FAQ.md)
- [Changes and upgrade notes](CHANGELOG.md)
- [Contributing](CONTRIBUTING.md)

## Try it first

With Node 24 or newer and a copy of the code, run `npm run demo`. Open http://127.0.0.1:8799. Sign in with any username and `test-owner`. The demo uses made-up books, a pretend Prowlarr and qBittorrent, and a temporary folder, so nothing is really downloaded. Looking up real books on the Add page does go online.

## It starts locked

A new install can look up books, but it can't search indexers or download anything until you set `TRACKER_ACCESS` to `on`. Then it only searches the indexers you tick in Settings. Automatic search is off at first. See [Unlock it](docs/setup.md#unlock-it).

## What to expect

- It was made for one home server: a Mac running Docker, Prowlarr, qBittorrent and Silo, with hard links. That's the only setup used for real. The other clients, clients on Windows, direct indexers, zip and rar imports and everything that's off at first have only been tested with pretend services and temporary folders. Back up before you rely on them.
- Most of the code was written by AI, with the owner deciding what it should do. AI models reviewed it too, and it has automatic tests. No professional has audited it.
- There's no promise of help, fixes or new features.
- You're responsible for what you download, and for following the law and the rules of every indexer you use it with, including any on automated tools.
- Keep it on your home network. [Security](SECURITY.md) has the precautions to take, and how to report a problem privately.

## License

Fablarr is free software under the [GNU AGPL](LICENSE), version 3 or later. You can use, change and share it. If you share a changed version, or let others use one over a network, you have to offer them its source code under the same license. It comes with no warranty.

Fablarr is an independent project. It has no affiliation with the apps or book catalogues mentioned here.
