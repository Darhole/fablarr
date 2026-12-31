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

- Choose how your [download client](#download-client) will distinguish audiobooks from ebooks. The default category or label names are `Audiobooks` and `Ebooks`. Deluge uses the two save folders instead.
- Optional: a free [Hardcover API key](https://hardcover.app/account/api/keys/new?scope=read:catalog). It fills in series, mostly for ebooks. It only needs the `read:catalog` permission.

## Install

Use a trusted home network. The connection uses plain HTTP. Keep the port off the internet.

1. Open a terminal in the folder with Fablarr’s code. Make a private data folder and copy the example.

   ```sh
   mkdir -m 700 data
   cp compose.example.yml compose.yml
   ```

2. Edit `compose.yml`. Set `user` to the numbers from `id -u` and `id -g` for the account that owns the folders. Replace `/path/to/media` with the full path to your media folder. Change `arr_default` to Prowlarr’s Docker network. If you skip Prowlarr or run it outside Docker, remove the bottom `networks` section. Keep `TRACKER_ACCESS: "off"` to keep downloads locked.
3. Start Fablarr and get the latest setup code.

   ```sh
   docker compose up -d --build
   docker compose logs fablarr
   ```

4. Open `http://<server address>:8787`. Paste the code and choose a unique password of 12 to 256 characters. Press **Set password**. Sign in with any username and that password. Each restart replaces an unused code.
5. Open **Settings > Media Management** first. Check the four paths and save any changes before connecting a client. Even while locked, Fablarr can import finished jobs. Then enter the following addresses as seen from Docker. Test and save each connection.
   - **Indexers > Prowlarr** usually uses `http://prowlarr:9696` on the same Docker network. Paste its API key.
   - **Download Clients** lets you [choose your clients](#download-client). Check the client’s paths against [Media Management](#media-management).
   - **General > Hardcover** is optional. Paste its catalogue key if you have one. Use **Remove key** to clear a key saved here.

You can test these services while locked. [Direct indexers](#indexers) require a separate step after unlocking. Changes take effect when saved. Leave saved logins blank to keep them. Enter them again for a new address. Changing Prowlarr’s address clears Prowlarr results, Prowlarr selections and automatic search. Check any folder or category warnings. Fablarr checks the client every 20 seconds. Only the client can confirm it has permission to write downloads.

Existing books in `Author/Title/` or `Author/Series/02 - Title/` appear after the library scan. Covers and details fill in gradually.

## Indexers

Use **Settings > Indexers**. Prowlarr lists both torrents and Usenet. Tick the indexers to use and press **Save indexers**. Manage their connections and priorities in Prowlarr.

For a direct connection, press **Add indexer**. Choose Torznab for torrents or Newznab for Usenet. Give it a name and enter the base address, API path (usually `/api`) and API key separately. Leave the key out of the address. Check the category numbers with your indexer. Audiobooks default to `3030` and ebooks to `7000,7020`. Separate numbers with commas.

Priority runs from 1 to 50 and starts at 25. Lower wins. The minimum for automatic torrent downloads starts at one seeder. Press **Save indexer**. Once [unlocked](#unlock-it), **Test** asks for capabilities even while the indexer is off. To allow searches, **Edit** it, tick **Switched on** and save again. Untick it to stop searches or press **Remove** to forget the connection. A changed address, API path or type needs the key again and starts off. Editing or removing an indexer clears its saved results.

## Download client

For Usenet, open **Settings > Download Clients**. Choose SABnzbd with its full API key or NZBGet with its username and password. Enter the web address including any base path, leaving off `/api` or `/jsonrpc`. Press **Test**, then **Save Usenet client**. **Disconnect** stops updates for active jobs, so finish them first. Configure your Usenet provider in that client.

Create both book categories there. Point them at the matching completed folders under [Media Management](#media-management). Each job needs a separate folder or a single finished file. Keep history until import. If you also use torrents, both clients must see the same download paths. Keep incomplete files elsewhere.

### Usenet folder examples

**Test** checks the connection and login. It cannot check folders or permissions. Keep each job in its own new folder, including after any client sorting. Keep the job name and history until import. Fablarr uses the random prefix in the job name to tell two jobs apart if the client reuses an ID.

Suppose the client mounts your media at `/data` and Fablarr mounts the same files at `/mnt/media`. Enter the left path under Remote Path Mappings and the right path under Media Management for the book type shown.

| Example | Completed folder in the client | Download folder in Fablarr |
|---|---|---|
| SABnzbd audiobooks | `/data/Downloads/Audiobooks` | `/mnt/media/Downloads/Audiobooks` |
| NZBGet ebooks | `/data/Downloads/Ebooks` | `/mnt/media/Downloads/Ebooks` |

- In SABnzbd, set the completed folder to `/data/Downloads`. Create category `Audiobooks` with folder `Audiobooks`. A job finishing in `/data/Downloads/Audiobooks/Job1` appears under `/mnt/media/Downloads/Audiobooks/Job1`. Use `/mnt/media/Audiobooks` for the library.
- In NZBGet, set the `Ebooks` category destination to `/data/Downloads/Ebooks` and keep job subfolders enabled. A job finishing in `/data/Downloads/Ebooks/Job2` appears under `/mnt/media/Downloads/Ebooks/Job2`. Use `/mnt/media/Ebooks` for the library.

Repeat for the other book type in your chosen client.

### Usenet troubleshooting

| Problem | What to do |
|---|---|
| Encrypted or failed job | Check the client’s history and password prompt. By default Fablarr waits for you. [Failed download handling](using.md#failed-downloads) can block the release instead. If you finish the job yourself, use **Review > Match files**. |
| Missing history or changed job name | Restore the original history entry and job name if possible, then choose **Match files**. Otherwise check the finished files yourself before ignoring the job. |
| Several jobs share a folder, or the folder existed already | In **Review > Match files**, select only this book’s files. Change sorting so future jobs finish in separate new folders. |
| Different disks or mounts | Choose **Copy**, **Hard link, or copy if unsupported** or **Move** in [Media Management](#media-management). |

### Torrent clients

For torrents, choose one in **Settings > Download Clients**. Use the address reachable from the container. The examples use Docker service names. For a client on the Mac running Docker Desktop, replace the service name with `host.docker.internal`.

| Client | Example address | Login and matching |
|---|---|---|
| qBittorrent | `http://qbittorrent:8080` | Username and password or a 5.2+ API key. Create both categories first. |
| Transmission 4 | `http://transmission:9091/transmission/rpc` | RPC username and password. Category names become labels. Use a version with the Transmission 4 legacy RPC interface. |
| Deluge 2 | `http://deluge:8112/json` | Web UI password. Connect the Web UI to its daemon first. Fablarr follows everything saved directly in each dedicated download folder. Labels are ignored. |
| rTorrent | `https://books.home/RPC2` | HTTP Basic username and password on a private XML-RPC proxy. Use the `custom1` label. For downloads use only letters A–Z, digits, dots, underscores and hyphens in labels and path components. |

Enter the media folder as the client sees it, for example `/data` if the client uses `/data/Downloads/Audiobooks`. Use **Test**, then **Save Torrent client**. Test checks the connection without adding anything. Confirm the client's seeding and completed-folder rules separately. Disable automatic moves for these folders.

Finish active downloads before switching clients. Changing the client or address requires re-entering the login. Switching leaves existing jobs in the old client. Save compatible seeding and cleanup settings before switching. If Compose supplies a qBittorrent address or login, remove those settings and recreate the container before switching.

### Seeding and cleanup

In **Settings > Download Clients > Seeding and cleanup**, set rules for new torrents Fablarr sends. Existing torrents keep their limits. **Forever** is the default. **The client’s own rules** leaves limits to the client. Choose **Ratio** to stop at a share ratio such as 1.5. qBittorrent offers **Ratio or days** so you can also set whole days spent seeding. Zero skips that limit. The first goal reached counts. Set your client to stop torrents at their limit, not remove them, as it could remove one before Fablarr imports it.

| Client | Seeding | Remove from client |
|---|---|---|
| qBittorrent | Unlimited, client rules, ratio or days | After stopping with a reported ratio or time goal met. For inherited rules with an unknown combination, all reported goals must be verifiable and met. |
| Transmission 4 | Unlimited, client rules or ratio. Older installs keep previous client limits until you save here. | After stopping with the ratio met or the client reporting its goal finished |
| Deluge 2 | Unlimited, client rules or ratio | Leave in client. Fablarr cannot confirm a unique job tag. |
| rTorrent | Set all limits, including unlimited, in rTorrent | Leave in client. Fablarr cannot confirm why seeding stopped. |
| SABnzbd | No seeding | Completed history and, when blocking failures, failed history. Failed files stay. |
| NZBGet | No seeding | Successful history only. Failed checks, failed unpacking and deleted jobs stay, even if marked good. |

Both removal options start off. To remove jobs, tick **Remove finished torrents from the client** or **Remove finished Usenet jobs from the client**. The torrent option appears only for qBittorrent and Transmission with a rule other than **Forever**.

**Also delete the imported files from Downloads** permanently removes verified originals after client removal. This needs write access. If the final checks fail, files may remain even after the job disappears. [Usenet Move](#media-management) removes originals independently.

Press **Save seeding and cleanup**. To stop future removals, clear the removal boxes and save. Do this before switching to **Forever**, which hides and pauses torrent removal. The Compose lock pauses client cleanup.

Turning cleanup on can affect earlier jobs. Fablarr checks the seeding goal saved when it sent each torrent. Torrents sent under **Forever** lack the required tag. It skips hand additions, pre-upgrade jobs, manual file choices, partial imports and jobs that may share files. Keep the generated tags, labels and job names intact. Both clients must see the same paths. If another client is unreachable or its inventory is incomplete, files stay put.

## Media Management

In **Settings > Media Management**, set each library and download folder as Fablarr sees it. Use absolute paths under `/mnt/media` (or `MEDIA_DIR`). Keep all four folders separate. Use real directories without symbolic links. Give Fablarr read access to downloads and write access to libraries. Use different category or label names for the two book types. For Deluge, leave the names at their defaults and give each type a dedicated download folder.

Under **Importing**, choose a method for **Finished torrents** and **Finished Usenet jobs**. Both start on **Hard link**. Changes affect future imports, including jobs already in progress.

- **Hard link** uses one copy of the data and leaves the original name in Downloads. It stops if linking fails.
- **Hard link, or copy if unsupported** copies across mounts or when the filesystem reports no hard link support. This includes the “operation not permitted” response from some FAT and exFAT disks. Access denied still stops the import.
- **Copy** creates independent files. Leave enough free space for the whole book.
- **Move** is for Usenet only. It copies and checks the book before removing only the imported originals, even on one disk. It needs write access to Downloads and space for the copy. If jobs may share files, choose **Copy** instead. If removal fails partway, check both folders. Move works even while locked or with cleanup off. Changing the setting cannot bring back removed files.

Choose how to name **new book folders** for each type. The default uses `Author/Series/02 - Title` for numbered series and `Author/Title` for standalone books. Other presets use `Author/Title` or `Author/Author - Title`. **Custom** needs `{Author}` in the path and `{Title}` in the last folder. Try `{Author}/{Series}/{SeriesNo} - {Title} ({Year})`. A standalone book without a year becomes `Author/Title`. The page previews both cases. You can also use `{Subtitle}`, `{Narrator}`, `{Publisher}`, `{Language}` and `{Format}`.

Fablarr keeps downloaded filenames unless you tick **Rename files**. Include `{Title}` and optionally `{Part}` in the file pattern. For multiple tracks Fablarr adds padded numbers even if you leave out the part token. Extensions, covers and disc folders stay. Saving scans the libraries without reorganizing existing files. See [renaming existing books](using.md#rename-existing-books).

Each library and its downloads need to be on the same filesystem **and mounted together** for hard links. Audiobooks and ebooks can live on different disks. For example, replace the media volume in Compose with these two lines, keeping the data volume.

```yaml
      - /srv/audio:/mnt/media/audio
      - /srv/books:/mnt/media/books
```

If you changed the mounts, run `docker compose up -d`. Here is one way to fill in Settings for those mounts.

| Type | Library | Downloads | Remote download folder |
|---|---|---|---|
| Audiobooks | `/mnt/media/audio/Library` | `/mnt/media/audio/Incoming` | `/srv/audio/Incoming` |
| Ebooks | `/mnt/media/books/Library` | `/mnt/media/books/Ready` | `/srv/books/Ready` |

### Recycle bins and format upgrades

1. Back up your library and database. Create a dedicated writable folder for each type you want to manage. Use the same disk and mount as its library, inside the media root and outside all libraries and download folders. For the example above, use `/mnt/media/audio/Recycle` and `/mnt/media/books/Recycle`.
2. In **Settings > Media Management > Deleting and upgrades**, tick **Let Fablarr delete book files** or the upgrade option for audiobooks or ebooks. These start off. Ticking a box reveals the bin fields. Deletion applies to both types, but you need a bin for each type you delete. Upgrades need their own type’s bin even with deletion off.
3. Enter the bin paths. Choose **0** days to disable permanent expiry or **1–36,500** days to keep books for a limited time (default **30**). For upgrades, choose the format to stop at (default M4B or EPUB).
4. Press **Save Media Management**. See [delete and restore](using.md#delete-and-restore-books) and [format upgrades](using.md#format-upgrades).

Fablarr checks hourly. It can permanently delete expired entries for a type while deletion or that type’s upgrades are on. Age counts from the move into the bin. Shortening retention or turning a feature back on can put old entries past their deadline. Set days to **0** and save to stop expiry. Restore entries or let them expire before changing a bin path.

## Remote Path Mappings

Leave each field empty when replacing the media root with the client's media root gives the correct path. Otherwise enter the **full download folder as the client sees it**, as in the last column above. Use absolute Unix paths. Both sides must see the same files. Mapping a name does not transfer files or mount a remote disk.

**Save Media Management** saves everything on this tab. Check warnings before unlocking. If linking fails, check the mounts or choose a copy option.

## Change or reset the password

Use **Settings > General** with your current password. If you forgot it, run these commands in the install folder on the server. The middle command removes only the saved page password.

```sh
docker compose stop fablarr
docker compose run --rm --no-deps fablarr node -e "new (require('node:sqlite').DatabaseSync)('/config/fablarr.db').exec(\"DELETE FROM settings WHERE key='passwordHash'\")"
docker compose up -d
docker compose logs fablarr
```

Use the new setup code to choose a password. If you use `APP_PASSWORD` or `APP_PASSWORD_FILE`, change that value instead and run `docker compose up -d --force-recreate`.

## Settings

Existing installations keep their Compose settings. Values in Compose take priority and appear read-only. A login set there also fixes the address so the page can’t send it elsewhere. To change it, edit Compose and recreate the container.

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
| `MEDIA_DIR` | `/mnt/media` | The media folder as Fablarr sees it |
| `QBIT_MEDIA_DIR` | same as `MEDIA_DIR` | Media root as the download client sees it. A remote path for a book type takes precedence |
| `DATA_DIR` | `/config` | Where it keeps its records |
| `BIND`, `PORT` | `127.0.0.1`, `8787` | The container uses `0.0.0.0`, so other devices can open it |
| `ALLOWED_HOSTS` | | Extra names you open it with, separated by commas. IP addresses, `localhost` and `.local` names always work |

## Unlock it

1. Check the rules of each indexer you plan to use, including any on automated tools.
2. Set `TRACKER_ACCESS: "on"` in `compose.yml`. Keep the quotes.
3. Run `docker compose up -d`.
4. In **Settings > Indexers**, [select Prowlarr indexers or enable direct connections](#indexers). None start enabled on a fresh install.
5. Leave automatic search off until you've picked a few books yourself and like the results.

If a selected indexer disappears, is disabled or its identity changes in Prowlarr, Fablarr clears the selection and turns automatic search off when it detects the change. Reload Settings, check the list and tick the indexers you trust again.

To lock it again, set `TRACKER_ACCESS` back to `"off"` and run the same command. Saved selections and automatic search can resume when you unlock. Locking leaves client activity, imports, bin expiry and Discord posts running.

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

Fablarr keeps its records in `data/fablarr.db`. Keep `data` and `backups` private, because they hold saved connection logins, the password hash, the request key, and saved search results can include indexer keys. Back up your libraries, recycle bins, `compose.yml` and any secret files separately. Record the current code version with `git rev-parse HEAD`. The database backup does not include your books.

```sh
umask 077
mkdir -p backups
chmod 700 data backups
backup="backups/fablarr-$(date +%Y%m%d-%H%M%S).db"
sqlite3 data/fablarr.db ".backup $backup"
chmod 600 "$backup"
git pull
docker compose up -d --build
```

Check older database and backup files too. Only the service account or backup owner should have access. Run the commands as the account that owns the data folder. Fablarr updates its records when it starts. To go back, stop it, move the whole `data` folder aside and make a new one. Copy the backup into it as `fablarr.db`, then build the older code. Restore matching files and mounts before restarting. Rolling back the database alone cannot undo changes on disk.

## If something's wrong

Start with **Test** under the affected connection. A successful test checks the login and service. It does not check folder permissions, labels or hard links.

| What you see | What to check |
|---|---|
| "This address isn't allowed" | You opened it by a name it doesn't know. Add the name to `ALLOWED_HOSTS` |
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
| "The download isn't in the media folder" | Compare the job’s actual save path with [Remote Path Mappings](#remote-path-mappings). An automatic move after completion can change that path. |
| Import fails with `EXDEV` | Mount the common parent of the library and downloads once per disk. Separate Docker mounts can prevent hard links even on one disk. |
| Import fails with `EACCES` or `EPERM` | Check the Compose account, source file ownership and library write access. Some systems restrict hard links to files owned by another account. |
| "Prowlarr's download links don't go through Prowlarr" | `PROWLARR_URL` has to be the address Prowlarr uses in its own links |
| "Prowlarr is set to redirect for this indexer" | Turn off Redirect for that indexer in Prowlarr |
