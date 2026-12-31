# Use it

## Library

Everything you own. A pill on the cover shows a book's place in its series, such as "1 of 7". Browse all books, or by author, series, narrator or genre. Filters and searches are kept in the page address, so Back and bookmarks work.

Open a series and choose **Show missing books** to see which audiobooks or ebooks you don't have, and add them.

**Check folders** looks again for books you've added or removed yourself.

## Add a book

Search by title, author or series. Each result can be added as an audiobook, an ebook or both. **Whole series** lists every book so you can tick the ones you want.

Adding a book only puts it on the wanted list.

## Wanted

The books you don't have yet.

- **Get best match** searches and downloads the best clear match. If nothing is clear, it leaves the choice to you.
- **Choose version** shows every result with its format, size, seeders and anything doubtful about it. If a site doesn't say how many seeders there are, it shows "Seeders unknown".
- **Editions** lists the different recordings of an audiobook. Pick one, and only releases that name its narrator will match.
- **Details** has everything else: the required narrator, correcting the title, author or series, and removing the book from the list. Removing it never touches any files.

![Choosing a version](images/choose-a-version.png)

## Review

Everything waiting for you, in one place.

- **Requests:** a book someone asked for, if requests wait for you. Approve it, or decline it with a reason they'll see.
- **Choose a version:** there were results, but none was clearly right.
- **Match downloads:** a download that doesn't fit one book on your list. Say which book it is and which files belong to it. For a box set, do this once for each book. You can also tick single files.
- **Check books:** something else needs a look, such as a library folder that's gone.

**Ignore** stops Fablarr following a download. It stays in qBittorrent and keeps seeding, and Fablarr won't pick it by itself again. Ignored downloads are listed in Activity if you change your mind.

## Activity

What's downloading, what's been imported or ignored, and a history.

## Settings

- **Sites to search:** only the ones you tick are ever searched.
- **Automatic search:** looks for each wanted book once a day and downloads clear matches by itself. It's off at first.
- **Words to ignore in titles:** for labels a site adds to every title. If good releases keep landing in Review because of an "Extra words" label, add the word here.
- **Requests from other people:** whether new people may ask, whether requests wait for you, and how many books each person gets. Below that, everyone who has opened Library Card is listed. You can stop someone from asking or give them their own limit, which saves by itself.

## Requests from other people

People ask on the Library Card page in Silo. By default everyone may, for 10 books every 7 days, and the book goes straight onto the wanted list. Silo admins have no limit. With automatic search on, that can lead to a download without you seeing it first. To decide each time, turn on **Ask me before adding a book** in Settings.

![Requests waiting for a yes, in Review](images/requests.png)

- Asking for a book that's already wanted follows it, and doesn't count toward the limit.
- People can withdraw a request until its download starts. That takes the book off the list, unless someone else asked for it too or you added it.
- Taking a book off the list yourself shows them their request as declined. If you add it back, they can follow it again.
- Activity's history shows who asked for what.

## Torrents you add yourself

Put them in qBittorrent's `Audiobooks` or `Ebooks` category. If the name clearly matches a wanted book, Fablarr imports it when it finishes. Otherwise it appears in Review.
