# Set it up

## What you need

- **Prowlarr** and its API key (Prowlarr > Settings > General), or a [direct indexer](#indexers) and its key.
- **A torrent client, a Usenet client or both** with its web interface or RPC endpoint enabled. [Choose your client](#download-client).
- **A library and a download folder for each book type**. Create them first. These are the defaults. [Other layouts](#media-management) work too.

  ```
  media/
    Downloads/Audiobooks/
    Downloads/Ebooks/
    Audiobooks/
    Ebooks/
  ```

- Your [download client](#download-client) tells audiobooks and ebooks apart by category or label, named `Audiobooks` and `Ebooks` unless you change them. Deluge uses the two download folders instead.
- Optional: a free [Hardcover API key](https://hardcover.app/account/api/keys/new?scope=read:catalog). It fills in series, mostly for ebooks. It only needs the `read:catalog` permission.

## Install

You need Docker with Compose. Use Fablarr on a home network you trust. The connection isn't encrypted, so keep its port off the internet.

1. Make a folder for Fablarr, with a private one inside for its data, and get the example Compose file.

   ```sh
   mkdir fablarr && cd fablarr
   mkdir -m 700 data
   curl -fsSLo compose.yml https://raw.githubusercontent.com/Darhole/fablarr/main/compose.example.yml
   ```

   If Sonarr and Radarr already share a Compose file, you can copy the `fablarr` part into its `services` instead. They're then on the same network, so leave out the `networks` section at the bottom. The `data` folder goes beside that file.

2. Edit `compose.yml`.
   - Set `user` to the numbers from `id -u` and `id -g`, for the account that owns the folders.
   - Replace `/path/to/media` with the full path to your media folder.
   - Change `arr_default` to Prowlarr's Docker network. `docker network ls` lists yours. Without Prowlarr, or with it outside Docker, remove the `networks` section.
   - Leave `TRACKER_ACCESS: "off"` for now, so nothing can be searched or downloaded.
3. Start Fablarr and get the setup code.

   ```sh
   docker compose up -d
   docker compose logs fablarr
   ```

4. Open `http://<server address>:8787`. Enter the code, choose a password of at least 12 characters and press **Set password**. Then sign in with any username and that password. A restart makes a new code until a password is set.
5. In **Settings > Media Management**, check the library and download folders before you connect a client. Fablarr imports finished downloads even while it's locked.
6. Connect your services. Press **Test**, then **Save**, for each one. Use addresses as Fablarr's container sees them.
   - **Indexers > Prowlarr:** usually `http://prowlarr:9696`, with its API key. If it's on the same computer but outside Docker, use `http://host.docker.internal:9696`.
   - **Download Clients:** [your torrent client, Usenet client or both](#download-client).
   - **General > Hardcover:** its key, if you have one.

Books already in your library appear after a scan. Their covers and details fill in gradually. When you're ready to search, [unlock it](#unlock-it). Fablarr starts by picking only M4B audiobooks and EPUB ebooks by itself, which you can change under [Quality](using.md#quality).

A saved login is never shown again. Leave it blank to keep it. If you change a service's address, enter the login again. Changing Prowlarr's address also clears its search results and your choice of indexers, and turns automatic search off.

## Indexers

**From Prowlarr:** in **Settings > Indexers**, tick the ones Fablarr may search and press **Save indexers**. Their connections and priorities are set in Prowlarr. Prowlarr always redirects Usenet downloads, and torrents if you turn on **Redirect** for the indexer. Fablarr then fetches the file from the indexer itself, so it needs to reach the indexer, which sees Fablarr's connection and not Prowlarr's. That matters if only Prowlarr uses a VPN.

For ebooks, Fablarr searches both Books (`7000`) and EBook (`7020`) through Prowlarr. It skips results tagged with other Books subcategories, such as comics and magazines.

**Added directly:** press **Add indexer**. Choose Torznab for torrents or Newznab for Usenet, and enter the address, the API path (usually `/api`) and the key. Check the category numbers with your indexer. Fablarr starts with `3030` for audiobooks and `7000,7020` for ebooks.

A new indexer starts switched off, and so does one whose address, API path or type you change. Once Fablarr is [unlocked](#unlock-it), press **Test**, then **Edit** it and tick **Switched on**. Priority runs from 1 to 50. Editing or removing an indexer clears its saved results.

**To use a backup indexer**, switch both on and give the backup a higher number, say 25 for the main one and 30 for the backup. Fablarr still searches every indexer you tick. For otherwise equal matches, the lower number wins even with fewer seeders. A backup can still win on [format, preferred words, protocol or ideal size](how-it-works.md#how-a-release-is-judged).

## Download client

Choose one torrent client, one Usenet client or both in **Settings > Download Clients**. If you use both, they have to see your downloads under the same paths.

### Usenet clients

Use SABnzbd with its full API key, or NZBGet with its username and password. Enter the web address without `/api` or `/jsonrpc`. In the client:

- Make a category for audiobooks and one for ebooks. Point each at its download folder in [Media Management](#media-management).
- Give each job its own folder, and keep unfinished files somewhere else.
- Keep jobs in the history, with their names unchanged, until they're imported.

**Test** checks the address and login, not the folders. **Disconnect** stops Fablarr following jobs that are still running.

### Usenet folder examples

Suppose the client mounts your media at `/data` and Fablarr mounts the same files at `/mnt/media`. Enter the left path under Remote Path Mappings and the right path under Media Management for the book type shown.

| Example | Completed folder in the client | Download folder in Fablarr |
|---|---|---|
| SABnzbd audiobooks | `/data/Downloads/Audiobooks` | `/mnt/media/Downloads/Audiobooks` |
| NZBGet ebooks | `/data/Downloads/Ebooks` | `/mnt/media/Downloads/Ebooks` |

In SABnzbd, set the completed folder to `/data/Downloads`, and give the category `Audiobooks` the folder `Audiobooks`. In NZBGet, keep job subfolders on. Do the same for the other book type.

### Usenet troubleshooting

| Problem | What to do |
|---|---|
| Encrypted or failed job | Check the client’s history and password prompt. By default Fablarr waits for you. [Failed download handling](using.md#failed-downloads) can block the release instead. If you finish the job yourself, use **Review > Match files**. |
| Missing history or changed job name | Restore the original history entry and job name if possible, then choose **Match files**. Otherwise check the finished files yourself before ignoring the job. |
| Several jobs share a folder, or the folder existed already | In **Review > Match files**, select only this book’s files. Change sorting so future jobs finish in separate new folders. |
| Different disks or mounts | Choose **Copy**, **Hard link, or copy if unsupported** or **Move** in [Media Management](#media-management). |

### Torrent clients

The example addresses use Docker service names. For a client on the same computer but outside Docker, use `host.docker.internal` instead.

| Client | Example address | Login and matching |
|---|---|---|
| qBittorrent | `http://qbittorrent:8080` | Username and password or a 5.2+ API key. Create both categories first. |
| Transmission 4 | `http://transmission:9091/transmission/rpc` | RPC username and password. Category names become labels. |
| Deluge 2 | `http://deluge:8112/json` | Web UI password. Connect the Web UI to its daemon first. Fablarr follows everything saved directly in each dedicated download folder. Labels are ignored. |
| rTorrent | `https://books.home/RPC2` | HTTP Basic username and password on a private XML-RPC proxy. Use the `custom1` label. In labels and every folder of the download path, use only letters A–Z, digits, dots, underscores and hyphens. |

**Media folder as the client sees it** is the folder that holds `Downloads`, written the way the client knows it. It starts as `/mnt/media`, so change it if your client uses another path: `/data` if it saves to `/data/Downloads/Audiobooks`, or the full path on the computer, such as `/Users/you/media`, if it runs outside Docker. [A client on Windows](#a-client-on-windows) uses a path such as `D:\Media`. Turn off any rule in the client that moves these downloads when they finish.

**To switch clients,** let active downloads finish first, as they stay in the old client. If the new one can't do your [seeding rule](#seeding-and-cleanup), Fablarr asks you to change that first. If `compose.yml` sets qBittorrent's address or login, remove those lines and run `docker compose up -d`.

### Seeding and cleanup

The seeding rule in **Settings > Download Clients > Seeding and cleanup** is for torrents Fablarr sends from now on. Ones already in the client keep their limits.

- **Forever** is the default.
- **The client's own rules** leaves it to the client.
- **Ratio or days** stops at a share ratio, a number of days seeding, or whichever comes first. Zero skips that one. Only qBittorrent can count days.

Set the client to stop torrents at their limit, not remove them. It could remove one before Fablarr imports it.

**To clean up finished downloads,** tick **Remove finished torrents from the client** or **Remove finished Usenet jobs from the client**. Both start off, and torrents need a rule other than **Forever**. The downloaded files stay unless you also tick **Also delete the imported files from Downloads**, which is permanent.

**This includes earlier downloads.** Once you tick a box, Fablarr also removes finished downloads it sent and imported before, one at a time. If you tick the box for deleting files, theirs go too. Torrents sent while the rule was **Forever** stay.

| Client | Seeding rules | When it's removed |
|---|---|---|
| qBittorrent | All | It stopped, and reports that it met its goal |
| Transmission 4 | Forever, its own rules or a ratio | It stopped, and reports that it met its goal |
| Deluge 2 | Forever, its own rules or a ratio | Never |
| rTorrent | Set them in rTorrent | Never |
| SABnzbd | None to set | Finished. Failed ones too, if you [block failed downloads](using.md#failed-downloads) |
| NZBGet | None to set | Finished without problems. Failed ones stay, as NZBGet would delete their files |

Fablarr only removes downloads it sent itself and imported completely. It leaves torrents you added, ones that share files with another, ones that hold a [zip or rar](using.md#zip-and-rar-files), and anything it can't check. Keep the tags and job names it adds. This cleanup stops while Fablarr is locked.

## Media Management

### Folders

Set a library folder and a download folder for each book type, as Fablarr sees them. They can be anywhere you've mounted in its container. Keep them separate from each other, and use real folders without symbolic links on the way to them. Fablarr only works on files inside the folders you set here. Fablarr needs to write to the libraries and read the downloads. On Linux, hard links usually also need its account to own the downloaded files, or be able to write to them. Give the two types different categories or labels. Deluge doesn't use those, so it needs a download folder of its own for each type.

Hard links only work if a library and its downloads are on the same disk **and in the same Docker mount**. If they aren't, Fablarr says so at the top of the page. Choose **Copy** or **Hard link, or copy if unsupported** under [Importing](#importing).

**Two disks, with hard links.** Audiobooks and ebooks can be on different disks. For this example, first create `/srv/audio/Library`, `/srv/audio/Incoming`, `/srv/books/Library` and `/srv/books/Ready` on the server, owned by the account in `compose.yml`. Then put these two lines in `compose.yml` in place of the media one, and run `docker compose up -d`:

```yaml
      - /srv/audio:/mnt/media/audio
      - /srv/books:/mnt/media/books
```

For a client that isn't in Docker, the settings are:

| Type | Library | Downloads | Download folder on the client |
|---|---|---|---|
| Audiobooks | `/mnt/media/audio/Library` | `/mnt/media/audio/Incoming` | `/srv/audio/Incoming` |
| Ebooks | `/mnt/media/books/Library` | `/mnt/media/books/Ready` | `/srv/books/Ready` |

**Downloads on their own disk or share.** Mount both, and nothing else:

```yaml
      - /srv/media:/mnt/media
      - /srv/downloads:/downloads
```

Set the library folders to `/mnt/media/Audiobooks` and `/mnt/media/Ebooks`, and the download folders to `/downloads/Audiobooks` and `/downloads/Ebooks`. Choose **Hard link, or copy if unsupported**. If the client also sees them as `/downloads`, you don't need a [Remote Path Mapping](#remote-path-mappings).

### Unraid

In the container's settings, add each of these with **Add another Path, Port, Variable, Label or Device**. Change the shares to your own.

| Type | Container path or name | Host path or value |
|---|---|---|
| Path | `/config` | `/mnt/user/appdata/fablarr` |
| Path | `/mnt/media` | `/mnt/user/Media` |
| Path | `/downloads` | `/mnt/user/Downloads` |
| Port | `8787` | `8787` |
| Variable | `TRACKER_ACCESS` | `off`, until you [unlock it](#unlock-it) |

Turn on **Advanced View** and put `--user 99:100` in **Extra Parameters**, so files belong to Unraid's usual account. Then set the folders as in the example above.

Map only the shares Fablarr needs. Mapping all of `/mnt/user` would let it reach everything on the server.

### Names

**New book folders** offers these. The first is the default:

- `Author / Series / 02 - Title`, or `Author / Title` for a book without a series
- `Author / Title`
- `Author / Author - Title`

**Custom** lets you write your own, such as `{Author}/{Series}/{SeriesNo} - {Title} ({Year})`. It needs `{Author}`, and `{Title}` in the last folder. You can also use `{Subtitle}`, `{Narrator}`, `{Publisher}`, `{Language}` and `{Format}`. Anything a book doesn't have is left out, along with its brackets. The page shows an example as you type.

Files keep their own names unless you tick **Rename files**. That pattern needs `{Title}`. Books with several files get numbers, where you put `{Part}` or at the end.

This is for new books. Saving never renames your library. For that, see [renaming existing books](using.md#rename-existing-books).

### Importing

Choose what happens to a finished torrent and a finished Usenet job:

- **Hard link** is the default. The book is in both folders but takes up space once. If it can't link, the import stops and says so.
- **Hard link, or copy if unsupported** copies if the folders are on different disks, or on a disk that can't hard link.
- **Copy** always makes a second copy, so it needs the space.
- **Move** is for Usenet only. It copies the book, checks that each copy is the right size, then deletes the originals it imported. It does this even while Fablarr is locked. Fablarr needs to be able to write to Downloads. If jobs share files, use **Copy**.

### Book details for other apps

Turn on **Save book details for Silo and other apps** and Fablarr puts a `metadata.opf` file in a book's folder. It does this after an import, a format upgrade or **Match book**, and when it fills in missing details. It's off at first. For books already in your library, save first, then press **Save details for all books**. You can leave the page while it works. 5,000 books took about a minute on a Mac mini, and a slow disk takes longer.

**Check your library first.** If Fablarr has a book wrong, the other app gets the wrong details too. [Match it by hand](using.md#match-a-book-by-hand) before you turn this on. Matching it later updates the file.

The file holds the title, subtitle, authors, narrators, series and number, description, publisher, year, language, genres and catalogue IDs. Anything Fablarr doesn't know is left out. An ebook's file has no narrators or Audible ID, because those belong to the audiobook.

| App | What it does with the file |
|---|---|
| Silo 0.24.0 or newer | Reads it on the next library scan. It has no use for the subtitle |
| Audiobookshelf | Reads it on a scan, subtitle included, if `metadata.opf` is on in the library's scanner settings |
| Calibre | Uses the same format |

Fablarr doesn't touch the book files, so torrents keep seeding. It leaves these folders alone:

- One with a `metadata.opf` or `metadata.json` that Fablarr didn't write, such as one that came with the download.
- One where you or another app changed Fablarr's file. To have Fablarr write it again, delete the file and press the button.
- One that may hold more than one book.

The button lists what it left alone. If a file can't be saved, the book is still imported and a warning appears at the top of the page. Fix the problem, then press the button to try again. Turning the setting off leaves existing files where they are.

### Recycle bins and format upgrades

[Deleting books](using.md#delete-and-restore-books) and [upgrades](using.md#format-upgrades) both start off, and both need a recycle bin.

1. Back up your library and Fablarr's database.
2. On the server, make a bin folder for each book type, on the same disk and in the same Docker mount as its library, but outside the library and Downloads. With the default folders, make `Recycle/Audiobooks` and `Recycle/Ebooks` inside your media folder. In step 4, enter them as `/mnt/media/Recycle/Audiobooks` and `/mnt/media/Recycle/Ebooks`. In the two-disk example, make `/srv/audio/Recycle` and `/srv/books/Recycle`, and enter `/mnt/media/audio/Recycle` and `/mnt/media/books/Recycle`.
3. In **Settings > Media Management > Deleting and upgrades**, tick what you want. The bin settings then appear.
4. Enter the bin folders and how many days to keep books. It starts at 30, and 0 keeps them forever. For upgrades, also choose the format that's good enough to stop at.
5. Press **Save Media Management**.

Every hour, books past their days are deleted for good. That stops if you turn off both deleting and upgrades, or set the days to 0. If you turn them back on or shorten the days, older books can go right away. Before you change a bin's folder, restore what's in it or let it expire.

## Remote Path Mappings

These are in **Settings > Media Management**. You need them if a client sees a download folder under another path. For a folder inside `/mnt/media`, leave it blank if it matches **Media folder as the client sees it**. For one anywhere else, leave it blank if the client uses the same path as Fablarr. Enter the **full download folder as the client sees it**, as in the table above. Both paths have to lead to the same files.

### A client on Windows

Fablarr and the client have to reach the same files, each by its own path. Say the client saves audiobooks in `D:\Media\Downloads\Audiobooks`:

1. Share that media folder from the Windows computer, and mount the share on the computer that runs Fablarr. If both run on the same computer, skip this.
2. In `compose.yml`, mount the folder in Fablarr's container.
   - If your library is in that folder too, mount it as `/mnt/media`, as in [Install](#install).
   - **If your library is somewhere else, keep its line** and add another below it, such as `- /path/to/share:/windows`.
   - Run `docker compose up -d`, so Fablarr can see it.
3. In **Settings > Media Management**, set **Download folder** to the path inside Fablarr: `/mnt/media/Downloads/Audiobooks`, or `/windows/Downloads/Audiobooks` with the extra line.
4. On the same page, under **Remote Path Mappings**, enter the same folder as the client sees it: `D:\Media\Downloads\Audiobooks`. A network path such as `\\server\share\Audiobooks` works too.
5. Do steps 3 and 4 for ebooks, then press **Save Media Management**.

For a torrent client whose library and downloads share one folder, you can set **Media folder as the client sees it** to `D:\Media` under **Download Clients** instead of step 4. Use the same drive letter or share name that the client shows. Upper and lower case don't matter.

Hard links often don't work on a network share. Choose **Copy** or **Hard link, or copy if unsupported** under [Importing](#importing) if an import says so.

## Change or reset the password

Use **Settings > General** with your current password. If you forgot it, run these commands in the install folder on the server. The middle command removes only the saved page password.

```sh
docker compose stop fablarr
docker compose run --rm --no-deps fablarr node -e "new (require('node:sqlite').DatabaseSync)('/config/fablarr.db').exec(\"DELETE FROM settings WHERE key='passwordHash'\")"
docker compose up -d
docker compose logs fablarr
```

Use the new setup code to choose a password. If you use `APP_PASSWORD` or `APP_PASSWORD_FILE`, change that value instead and run `docker compose up -d --force-recreate`.

## Settings in compose.yml

You can set the password, service addresses, logins and `QBIT_MEDIA_DIR` in the page. The rest can only be set in `compose.yml`. Anything set there wins, and the page shows it but can't change it. After a change, run `docker compose up -d`.

These are environment variables. For a secret, add `_FILE` to the name and give the path of a file that holds it, such as `APP_PASSWORD_FILE`. `TRACKER_ACCESS` can't be set from a file.

| Name | Default | Meaning |
|---|---|---|
| `TRACKER_ACCESS` | locked | Exactly `on` allows searching and downloading. Anything else keeps it locked |
| `APP_PASSWORD` | | The password for the page. If omitted, use the setup code on first visit |
| `PROWLARR_URL` | `http://prowlarr:9696` | |
| `PROWLARR_API_KEY` | | |
| `QBIT_URL` | `http://host.docker.internal:8080` | |
| `QBIT_API_KEY` | | For qBittorrent 5.2 or newer |
| `QBIT_USERNAME`, `QBIT_PASSWORD` | | Used when there's no API key |
| `HARDCOVER_API_KEY` | | Optional |
| `MEDIA_DIR` | `/mnt/media` | The media folder as Fablarr sees it. Used for the default folders. If you change it, check the folders in Settings |
| `QBIT_MEDIA_DIR` | same as `MEDIA_DIR` | The media folder as the download client sees it. A Remote Path Mapping for a book type wins |
| `DATA_DIR` | `/config` | Where it keeps its records |
| `BIND`, `PORT` | `127.0.0.1`, `8787` | The container uses `0.0.0.0`, so other devices can open it |
| `ALLOWED_HOSTS` | | Extra names you open it with, separated by commas. IP addresses, `localhost` and `.local` names always work |

## Unlock it

1. Check the rules of each indexer you plan to use, including any on automated tools.
2. Set `TRACKER_ACCESS: "on"` in `compose.yml`. Keep the quotes.
3. Run `docker compose up -d`.
4. In **Settings > Indexers**, [select Prowlarr indexers or enable direct connections](#indexers). None start enabled on a fresh install.
5. Leave automatic search off until you've picked a few books yourself and like the results.

If an indexer you ticked is removed, switched off or changed in Prowlarr, Fablarr clears your ticks and turns automatic search off. Reload Settings, tick the ones you trust, and turn automatic search back on if you use it.

To lock it again, set `TRACKER_ACCESS` back to `"off"` and run the same command. Downloads in your client carry on, and so do imports (including **Move**, which deletes the originals), emptying the bin and Discord posts. Your choices are kept for when you unlock it, including automatic search.

## Let people ask for books in Silo

1. In `compose.yml`, put Fablarr on Silo's network. These are only the lines to add or change, so keep the rest:

   ```yaml
   services:
     fablarr:
       environment:
         ALLOWED_HOSTS: fablarr
       networks: [default, silo]

   networks:
     silo: { name: silo_default, external: true }
   ```

   `silo_default` is the usual name of Silo's network. `docker network ls` lists yours.

2. Run `docker compose up -d`.
3. In Fablarr, open Settings > Requests. Press **Make a key** if needed, then **Copy**. The key stays hidden unless you press **Show**.
4. Install [Fablarr for Silo](https://github.com/Darhole/fablarr-silo/blob/main/docs/setup.md), and give it `http://fablarr:8787` and the key.

Keep the request key private. Anyone with it can ask for books as a Silo admin, or see and withdraw other people's requests. It doesn't open Fablarr's own page.

### Post requests to Discord

1. In Discord, open the settings of the channel you want and go to Integrations > Webhooks. Make a webhook and copy its URL.
2. In Fablarr, go to Settings > Discord. Paste the URL and press **Test**. A short message appears in the channel.
3. Choose what to post and press **Save Discord**.

All four events start ticked. Leave the URL blank to keep a saved webhook. **Remove** stops posting and clears queued posts. Changing the webhook also drops posts queued for the old channel. Everyone who can read the channel sees who asked for what. Anyone with the webhook's URL can post there, so keep it private.

## Update and back up

Fablarr keeps its records in `data/fablarr.db`. Keep `data` and `backups` private, as they hold your [logins and keys](../SECURITY.md#passwords-and-keys).

**Settings > General** shows your version. The [changes](../CHANGELOG.md) say what's new, and whether an update needs anything from you. To back up and then update, run these in Fablarr's folder, as the account that owns `data`:

```sh
mkdir -p -m 700 backups
docker compose exec fablarr node -e "new (require('node:sqlite').DatabaseSync)('/config/fablarr.db').exec(\"VACUUM INTO '/config/backup.db'\")" &&
  mv data/backup.db "backups/fablarr-$(date +%Y%m%d-%H%M%S).db" &&
  docker compose pull && docker compose up -d
```

Fablarr can stay on while it makes the backup. Copying `fablarr.db` yourself while it's running can miss recent changes. This doesn't include your books, recycle bins, `compose.yml` or secret files, so back those up separately.

`latest` in `compose.yml` always gets the newest release. To choose when to move, put a version there instead, such as `ghcr.io/darhole/fablarr:1.0.0`.

**To go back,** stop Fablarr and move the whole `data` folder aside. Make a new one with `mkdir -m 700 data`, and copy your backup into it as `fablarr.db`. Put the older version in `compose.yml` and start Fablarr. This brings back its records. It doesn't undo changes to your files, such as books that were renamed, moved or deleted since.

## If something's wrong

Start with **Test** under the affected connection. A successful test checks the login and service. It does not check folder permissions, labels or hard links.

| What you see | What to check |
|---|---|
| "This address isn't allowed" | You opened it by a name it doesn't know. Add the name to `ALLOWED_HOSTS` |
| Another program needs to know if Fablarr is running | `http://<server address>:8787/ping` answers without a password, as in Sonarr. If you use a name such as `fablarr`, add it to `ALLOWED_HOSTS` |
| It stops as soon as it starts | Its log says why. Check the data folder permissions and any secret file paths |
| Fablarr cannot reach a service | Use an address reachable from the container. Docker service names need a shared network. Inside the container, `localhost` points to Fablarr itself. |
| qBittorrent refuses the login | Check that the Web UI is on. Use a Web UI username and password, or a 5.2+ API key. |
| Transmission refuses the connection | Check the RPC username and password, the full `/transmission/rpc` path and the server’s allowed hosts and addresses. Allow only the network or host that needs access. |
| Deluge refuses the password or reports no connection | Use the Web UI password and the `/json` path. Open the Web UI and connect it to the intended daemon. |
| rTorrent refuses the request | Check the proxy’s HTTP Basic login and XML-RPC path, usually `/RPC2`. Keep the raw SCGI socket private. |
| Test works but a job is missing from Activity | Check [how your client identifies manual downloads](using.md#torrents-you-add-yourself), then allow 20 seconds. For Deluge, the job’s save path must match the configured download folder exactly. |
| Media paths changed | Check the mount and `MEDIA_DIR`. In **Media Management**, correct all four paths and press **Save Media Management** to resume imports and automatic searches. |
| Transmission has both book labels | Remove the extra label from the job. Fablarr pauses client checks until each job has at most one book label. |
| rTorrent rejects a path or label | Use letters A–Z, digits, dots, underscores and hyphens in each path component and label. Avoid spaces. |
| "Fablarr can't find this download at…" | Look for the file at the path in the message, from inside Fablarr's container. If it isn't there, **Download folder**, [Remote Path Mappings](#remote-path-mappings) or the folders in `compose.yml` lead somewhere else than the client's save path, which the message also shows. |
| "The download isn't in the media folder" | The message shows where the client saved it and where Fablarr expected it. Correct [Remote Path Mappings](#remote-path-mappings), or the folder in the client. An automatic move after completion can change that path. |
| "Use a full client path such as…" | Enter the whole path, as the client shows it: `/data/Downloads`, `D:\Media\Downloads` or `\\server\share\Downloads`. It can't contain `..` |
| "This download is a rar" or "This rar needs its own torrent folder" | Fablarr can't open rar files. See [zip and rar files](using.md#zip-and-rar-files). |
| "Unfinished copy in the library" | An import was cut off. [Restart Fablarr](../FAQ.md#what-do-i-do-with-an-unfinished-copy) to clear it up. |
| "…are on different disks or Docker mounts" | Hard links can't work between those two. Choose **Copy** or **Hard link, or copy if unsupported** under [Importing](#importing), or mount one folder that holds both. |
| "Hard links need a shared disk and mount with hard link support" | Mount the folder that holds both the library and downloads once per disk. Separate Docker mounts can prevent hard links even on one disk. On Linux, also check who owns the downloaded files. |
| "Fablarr isn't allowed to use…" | Check that the account in `compose.yml` owns the folder in the message, or can read the downloads and write to the library. |
| "Nothing usable answered at…" | Use an address the container can reach. Inside it, `localhost` is Fablarr itself. |
| "Prowlarr couldn't get the file from…" | Prowlarr answered with the error in the message instead of the file. Look in Prowlarr's log first. If it blames the indexer, check that your account there works and has downloads left. If Prowlarr is behind a proxy, check that the proxy lets Fablarr through. |
| "Prowlarr's download links don't go through Prowlarr" | `PROWLARR_URL` has to be the address Prowlarr uses in its own links |
| "Prowlarr is set to redirect for this indexer" | Update Fablarr. Version 1.2.0 and earlier can't follow redirects, which Prowlarr always uses for Usenet. |
| "The download link leads to a private address that isn't an indexer in Prowlarr" | If the indexer runs at home, such as NZBHydra, make its download links use the same address and port you gave Prowlarr. |
| "Couldn't get the file from…" | Prowlarr [redirected the download](#indexers). Check that Fablarr's container can reach the indexer, and that your account there has downloads left. |
