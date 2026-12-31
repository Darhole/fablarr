# Set it up

## What you need

- **Prowlarr** and its API key (Prowlarr > Settings > General).
- **qBittorrent** with its web interface turned on. Version 5.2 or newer can use an API key. Otherwise use its username and password.
- **One media folder** that holds these folders, all on the same disk. Hard links can't cross disks.

  ```
  media/
    Downloads/Audiobooks/
    Downloads/Ebooks/
    Audiobooks/
    Ebooks/
  ```

- **Two qBittorrent categories**, `Audiobooks` and `Ebooks`, saving to the two `Downloads` folders above.
- Optional: a free [Hardcover API key](https://hardcover.app/account/api/keys/new?scope=read:catalog). It fills in series, mostly for ebooks. It only needs the `read:catalog` permission.

## Install

Use a trusted home network. The connection uses plain HTTP. Keep the port off the internet.

1. Open a terminal in the folder with Fablarr’s code. Make a private data folder and copy the example.

   ```sh
   mkdir -m 700 data
   cp compose.example.yml compose.yml
   ```

2. Edit `compose.yml`. Set `user` to the numbers from `id -u` and `id -g` for the account that owns the folders. Replace `/path/to/media` with the full path to your media folder. Change `arr_default` to Prowlarr’s Docker network. If Prowlarr runs outside Docker, remove the bottom `networks` section. Keep `TRACKER_ACCESS: "off"` to keep downloads locked.
3. Start Fablarr and get the latest setup code.

   ```sh
   docker compose up -d --build
   docker compose logs fablarr
   ```

4. Open `http://<server address>:8787`. Paste the code and choose a unique password of at least 12 characters. Sign in with any username and that password. Each restart replaces an unused code.
5. In **Settings > Connections**, enter each service’s address as seen from Docker. Use **Test**, then the service’s **Save** button before moving on.
   - **Prowlarr** usually uses `http://prowlarr:9696` on the same Docker network. Paste its API key.
   - **qBittorrent** on a Mac running Docker Desktop usually uses `http://host.docker.internal:8080`. Enter a key or its username and password. Enter the full media path **as qBittorrent sees it**, without `Downloads` at the end.
   - **Hardcover** is optional. Paste its catalogue key if you have one.

Test checks the connection without searching. Changes take effect when saved. Leave saved logins blank to keep them. Enter them again for a new address. Changing Prowlarr’s address clears earlier results, site selections and automatic search. Check any folder or category warnings. Fablarr checks qBittorrent every 20 seconds. Only qBittorrent itself can confirm it has permission to write downloads.

Existing books in `Author/Title/` or `Author/Series/02 - Title/` appear after the library scan. Covers and details fill in gradually.

## Change or reset the password

Use **Settings > Fablarr password** with your current password. If you forgot it, run these commands in the install folder on the server. The middle command removes only the saved page password.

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
| `QBIT_MEDIA_DIR` | same as `MEDIA_DIR` | The same folder as qBittorrent sees it |
| `DATA_DIR` | `/config` | Where it keeps its records |
| `BIND`, `PORT` | `127.0.0.1`, `8787` | The container uses `0.0.0.0`, so other devices can open it |
| `ALLOWED_HOSTS` | | Extra names you open it with, separated by commas. IP addresses, `localhost` and `.local` names always work |

## Unlock it

1. Check the rules of each site you plan to use, including any on automated tools.
2. Set `TRACKER_ACCESS: "on"` in `compose.yml`. Keep the quotes.
3. Run `docker compose up -d`.
4. In Fablarr, open Settings, tick the sites it may search and press **Save changes**. None are ticked at first.
5. Leave automatic search off until you've picked a few books yourself and like the results.

To lock it again, set `TRACKER_ACCESS` back to `"off"` and run the same command.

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
3. In Fablarr, open Settings > Requests from other people. Press **Make a key**, then **Copy**. The key stays hidden unless you press **Show**.
4. Install [Fablarr for Silo](https://github.com/Darhole/fablarr-silo/blob/main/docs/setup.md), and give it `http://fablarr:8787` and the key.

Keep the request key private. Anyone with it can ask for books as a Silo admin, or see and withdraw other people's requests. It doesn't open Fablarr's own page.

## Update and back up

Fablarr keeps its records in `data/fablarr.db`. Keep `data` and `backups` private, because they hold saved connection logins, the password hash, the request key, and saved search results can include your Prowlarr key. Back up `compose.yml` and `secrets` separately.

```sh
mkdir -p backups
sqlite3 data/fablarr.db ".backup backups/fablarr.db"
git pull
docker compose up -d --build
```

Fablarr updates its records when it starts. To go back, stop it, move the whole `data` folder aside and make a new one. Copy the backup into it as `fablarr.db`, then build the older code.

## If something's wrong

| What you see | What to check |
|---|---|
| "This address isn't allowed" | You opened it by a name it doesn't know. Add the name to `ALLOWED_HOSTS` |
| It stops as soon as it starts | Its log says why. Check the data folder permissions and any secret file paths |
| "Couldn't reach Prowlarr" or "qBittorrent" | The address, and that the container is on the same network as Prowlarr |
| "The download isn't in the media folder" | `QBIT_MEDIA_DIR` doesn't match the path qBittorrent uses |
| "Prowlarr's download links don't go through Prowlarr" | `PROWLARR_URL` has to be the address Prowlarr uses in its own links |
| "Prowlarr is set to redirect for this site" | Turn off Redirect for that site in Prowlarr |
