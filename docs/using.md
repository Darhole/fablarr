# Use it

## Library

Everything you own. A label on the cover shows a book's place in its series, such as "1 of 7". Browse all books, or by author, series, narrator or genre. Filters and searches are kept in the page address, so Back and bookmarks work.

When Fablarr recognizes a series, **Show missing books** lists the audiobooks and ebooks you can add.

**Check folders** looks again for books you've added or removed yourself.

## Add a book

Search by title, author or series, then choose **Add audiobook**, **Add ebook** or both.

**Whole series** starts with every book you don't have ticked. Untick the ones you don't want, then press **Add selected**.

Added books go on the wanted list. If automatic search is on, Fablarr can download them without asking you first.

## Wanted

- **Get best match** searches and downloads the best clear match. If nothing is clear, it leaves the choice to you.
- **Find versions** searches and shows every result with its format, size, seeders and anything doubtful about it. After that the button says **Choose version** and opens the saved results. **Search again** refreshes them. "Seeders unknown" means the site didn't give a count.
- **Editions** lists the different recordings of an audiobook. Pick one, and only releases that name its first narrator will match.
- **Details** has everything else: the required narrator, correcting the title, author or series, and removing the book from the list. Removing it never touches any files.

![Choosing a version](images/choose-a-version.png)

## Review

- **Choose a version:** books with search results to pick from.
- **Match downloads:** a download that doesn't fit one book on your list. Press **Match files**, choose the book and its files, then **Import book**. For the other books in a box set, use **Import another book** under Imported downloads in Activity.
- **Check books:** something else needs a look, such as a library folder that's gone.

**Ignore** stops Fablarr following a download. It stays in qBittorrent and keeps seeding, and Fablarr won't pick it by itself again. Ignored downloads are listed in Activity if you change your mind.

## Activity

What's downloading, what's been imported or ignored, and a history.

## Settings

- **Sites to search:** only the ones you tick are ever searched.
- **Automatic search:** looks for each wanted book once a day and downloads clear matches by itself. It's off at first.
- **Words to ignore in titles:** for labels a site adds to every title. If good releases keep landing in Review because of an "Extra words" label, add the word here.

## Torrents you add yourself

Put them in qBittorrent's `Audiobooks` or `Ebooks` category. If the name clearly matches a wanted book, Fablarr imports it when it finishes. Otherwise it appears in Review.
