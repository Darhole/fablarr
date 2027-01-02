import { state, openDialog, h, api, button, notice, line, refresh, toast, count, joined } from "./ui.js";

const labels = {
  PROWLARR_URL: "Address", PROWLARR_API_KEY: "API key",
  QBIT_CLIENT: "Client", QBIT_URL: "Address", QBIT_API_KEY: "API key (5.2 or newer)", QBIT_USERNAME: "Username",
  QBIT_PASSWORD: "Password", QBIT_MEDIA_DIR: "Media folder as the client sees it",
  USENET_CLIENT: "Client", USENET_URL: "Web address", USENET_API_KEY: "API key", USENET_USERNAME: "Username", USENET_PASSWORD: "Password",
  HARDCOVER_API_KEY: "API key (optional)",
};

function connection(service, title, fields, reload) {
  const inputs = {};
  const result = notice("");
  const controls = [];
  const saved = Object.entries(fields).some(([name, f]) => name.startsWith(service.toUpperCase() + "_") && /_(API_KEY|USERNAME|PASSWORD)$/.test(name) && f.saved);
  if (service !== "hardcover" && saved) controls.push(line("Leave a saved login blank to keep it. Enter it again if you change the address." +
    (service === "prowlarr" ? " A new address clears search results and turns off its indexers and automatic search." : "")));
  for (const [name, label] of Object.entries(labels)) {
    if (!name.startsWith(service.toUpperCase() + "_")) continue;
    const { fixed, value, saved } = fields[name];
    if (name.endsWith("_CLIENT")) {
      const clients = service === "usenet" ? ["SABnzbd", "NZBGet"] : ["qBittorrent", "Transmission", "Deluge", "rTorrent"];
      const select = h("select", { disabled: fixed }, clients.map(client =>
        h("option", { selected: client === value }, client)));
      controls.push(h("label", {}, label, fixed ? " · set in compose.yml" : "", select));
      if (!fixed) inputs[name] = select;
      continue;
    }
    const hidden = !name.endsWith("_URL") && name !== "QBIT_MEDIA_DIR";

    const input = h("input", { type: hidden ? "password" : "text", disabled: fixed, value,
      autocomplete: hidden ? "new-password" : "off", spellcheck: false, autocapitalize: "none" });
    controls.push(h("label", {}, label, fixed ? " · set in compose.yml" : hidden && saved ? " · saved" : "", input));
    if (!fixed) inputs[name] = input;
  }
  if (service === "usenet") {
    const update = () => {
      const sab = inputs.USENET_CLIENT.value === "SABnzbd";
      inputs.USENET_API_KEY.closest("label").hidden = !sab;
      for (const field of [inputs.USENET_USERNAME, inputs.USENET_PASSWORD]) field.closest("label").hidden = sab;
    };
    inputs.USENET_CLIENT.onchange = () => {
      for (const [name, input] of Object.entries(inputs)) if (name !== "USENET_CLIENT") input.value = "";
      update();
    };
    update();
    controls.push(line("Use the web address without /api or /jsonrpc. Set up both book categories and completed folders in the client."));
  }
  if (service === "qbit") {
    const hint = line(" ");
    const update = () => {
      const type = inputs.QBIT_CLIENT?.value ?? fields.QBIT_CLIENT.value;
      const hints = {
        qBittorrent: "Web UI address. Enter an API key or a username and password.",
        Transmission: "Full RPC address ending in /transmission/rpc. Use Transmission 4 with authentication.",
        Deluge: "Web UI address ending in /json. Connect the daemon first. Each type needs its own download folder.",
        rTorrent: "Authenticated XML-RPC address, usually ending in /RPC2. Use simple paths and labels without spaces.",
      };
      hint.textContent = hints[type];
      for (const [name, input] of Object.entries(inputs)) {
        if (name === "QBIT_API_KEY") input.closest("label").hidden = type !== "qBittorrent";
        if (name === "QBIT_USERNAME") input.closest("label").hidden = type === "Deluge";
      }
    };
    controls.push(line("The media folder is the one that holds Downloads, such as /data, or D:\\Media for a client on Windows. If a book type's downloads are somewhere else, set that under Media Management > Remote Path Mappings."));
    controls.splice(controls.findIndex(c => c.querySelector("select")) + 1, 0, hint);
    if (inputs.QBIT_CLIENT) inputs.QBIT_CLIENT.onchange = () => {
      for (const [name, input] of Object.entries(inputs)) {
        if (!["QBIT_CLIENT", "QBIT_MEDIA_DIR"].includes(name)) input.value = "";
      }
      update();
    };
    update();
  }
  async function submit(test) {
    const data = { service };
    for (const [name, input] of Object.entries(inputs)) data[name] = input.value;
    result.textContent = test ? "Testing…" : "Saving…";
    try {
      await api("POST", test ? "/connections/test" : "/connections", data);
      if (test) result.textContent = "Connected to " + title;
      else {
        await reload();
        toast(title + " saved");
      }
    } catch (e) { result.textContent = e.message; }
  }
  return h("section", { class: "editor" }, h("h2", {}, title), controls,
    h("div", { class: "actions" }, button("Test", () => submit(true)),
      service === "usenet" && fields.USENET_URL.saved && button("Disconnect", async () => {
        if (!confirm("Disconnect the Usenet client? Active jobs will stop updating.")) return;
        await api("POST", "/connections", { service, remove: "yes" });
        await reload();
      }),
      service === "hardcover" && inputs.HARDCOVER_API_KEY && fields.HARDCOVER_API_KEY.saved && button("Remove key", async () => {
        if (!confirm("Remove the saved Hardcover key?")) return;
        await api("POST", "/connections", { service, remove: "yes" });
        await reload();
        toast("Hardcover key removed");
      }),
      Object.keys(inputs).length > 0 && button("Save " + title, () => submit(false), { class: "main" })), result);
}

function passwordForm() {
  const current = h("input", { type: "password", autocomplete: "current-password", required: true });
  const next = h("input", { type: "password", autocomplete: "new-password", minLength: 12, maxLength: 256, required: true });
  const result = notice("", "warn");
  return h("form", { class: "editor", onsubmit: async e => {
    e.preventDefault();
    try {
      await api("POST", "/password", { current: current.value, password: next.value });
      location.reload();
    } catch (e) { result.textContent = e.message; }
  } }, h("label", {}, "Current password", current), h("label", {}, "New password (at least 12 characters)", next),
  line("Sign in again after saving."), h("button", {}, "Change password"), result);
}

/** The parts of Settings about other programs. Saving one draws only that part again, so edits elsewhere stay. */
export function connections(prowlarrSaved) {
  const draw = {
    seeding: ({ rules, fields }) => seeding(rules, fields.QBIT_CLIENT.value, () => reload("seeding")),
    media: ({ layout, bin, formats }) => media(layout, bin, formats, () => reload("media")),
    prowlarr: ({ fields }) => connection("prowlarr", "Prowlarr", fields, async () => { await reload("prowlarr"); prowlarrSaved(); }),
    qbit: ({ fields }) => connection("qbit", "Torrent client", fields, () => reload("qbit")),
    usenet: ({ fields }) => connection("usenet", "Usenet client", fields, () => reload("usenet")),
    hardcover: ({ fields }) => connection("hardcover", "Hardcover", fields, () => reload("hardcover")),
    password: ({ passwordFixed, version }) => h("section", {}, h("h2", {}, "Fablarr password"), passwordFixed ? line("Password set in compose.yml") : passwordForm(),
      h("p", { class: "soft" }, "Fablarr " + version)),
  };
  const panels = Object.fromEntries(Object.keys(draw).map(name => [name, h("div", {}, line("Loading…"))]));
  async function load(...names) {
    const saved = await api("GET", "/connections");
    for (const name of names) panels[name].replaceChildren(...[draw[name](saved)].flat());
  }
  async function reload(name) {
    await refresh(false);
    await load(name);
    if (name === "qbit") panels.seeding.firstElementChild?.setClient?.(panels.qbit.querySelector("select").value);
  }
  load(...Object.keys(draw)).catch(e => Object.values(panels).forEach(p => p.replaceChildren(notice(e.message, "warn"))));
  return panels;
}

function media(layout, bin, formats, reload) {
  const entries = h("div");
  function showBin(limit = 20) {
    entries.replaceChildren(...bin.slice(0, limit).map(entry => h("div", { class: "actions" },
      line(entry.title, entry.kind, new Date(entry.at).toLocaleDateString()),
      entry.problem && notice(entry.problem, "warn"),
      button("Restore", async () => {
        await api("POST", "/restore", { id: entry.id });
        bin = bin.filter(b => b.id !== entry.id);
        showBin(limit);
        await refresh(false);
        toast("Restored " + entry.title);
      }))));
    if (bin.length > limit) entries.append(button("Show more", () => showBin(limit + 20)));
  }
  showBin();
  const saveDetails = h("input", { type: "checkbox", checked: layout.saveDetails });
  const deletion = h("input", { type: "checkbox", checked: layout.deleteBooks });
  const inputs = {};
  const methods = {};
  const importing = ["torrent", "usenet"].map(protocol => {
    const choices = [["link", "Hard link"], ["fallback", "Hard link, or copy if unsupported"], ["copy", "Copy"]];
    if (protocol === "usenet") choices.push(["move", "Move"]);
    methods[protocol] = h("select", {}, choices.map(([value, text]) => h("option", { value, selected: layout[protocol] === value }, text)));
    return h("label", {}, protocol === "torrent" ? "Finished torrents" : "Finished Usenet jobs", methods[protocol]);
  });
  importing.push(line("Hard link needs a shared filesystem and mount. Move removes only imported Usenet files after checking the copies."));
  const books = [], upgrades = [], bins = [], mappings = [];
  /** What only matters with an option on is hidden until then. Once shown it stays, so it can't vanish while someone types. */
  const shown = new Set();
  function showOptions() {
    for (const [kind, fields] of Object.entries(inputs)) {
      fields.cutoff.closest("label").hidden = !fields.upgrade.checked;
      if (deletion.checked || fields.upgrade.checked || fields.bin.value !== "" || bin.some(entry => entry.kind === kind)) shown.add(kind);
      for (const field of [fields.bin, fields.days]) field.closest("label").hidden = !shown.has(kind);
    }
    binHints.hidden = !shown.size;
    upgradeHint.hidden = !Object.values(inputs).some(fields => fields.upgrade.checked);
  }
  const upgradeHint = line("Needs a recycle bin, where the previous version goes. Upgrades need a format ticked under Quality and a clear English match with the same year and, for audiobooks, the same narrators. Automatic search checks weekly, after wanted books.");
  const binHints = h("div", {}, line("Create each bin on its library disk, outside libraries and Downloads. If a book's download is hard linked, deleting the book frees no space until the download is gone too."),
    line("Expired books are permanently removed. A changed book or a folder Fablarr cannot verify stays in place."));
  const result = notice("");
  for (const [kind, title] of [["audiobook", "Audiobooks"], ["ebook", "Ebooks"]]) {
    const values = layout[kind];
    const fields = inputs[kind] = {};
    const input = (name, label) => {
      fields[name] = h("input", { type: "text", value: values[name], spellcheck: false, autocapitalize: "none" });
      return h("label", {}, label, fields[name]);
    };
    fields.upgrade = h("input", { type: "checkbox", checked: values.upgrade });
    fields.cutoff = h("select", {}, formats[kind].map(value => h("option", { value, selected: value === values.cutoff }, value.toUpperCase())));
    fields.days = h("input", { type: "number", min: 0, step: 1, value: values.days });
    fields.naming = h("select", {}, [["series", "Author / Series / 02 - Title"], ["title", "Author / Title"],
      ["author-title", "Author / Author - Title"], ["custom", "Custom"]].map(([value, text]) => h("option", { value, selected: values.naming === value }, text)));
    const pattern = input("pattern", "Folder pattern · include {Author} and end with a folder containing {Title}");
    const file = input("filePattern", "File pattern · include {Title}");
    fields.rename = h("input", { type: "checkbox", checked: values.rename });
    const sample = h("div", { role: "status" });
    const names = line("Use {Author}, {Title}, {Subtitle}, {Series}, {SeriesNo}, {Year}, {Narrator}, {Publisher}, {Language}, {Format} and, in files, {Part}.");
    let timer, revision = 0;
    function preview() {
      pattern.hidden = fields.naming.value !== "custom";
      file.hidden = !fields.rename.checked;
      names.hidden = pattern.hidden && file.hidden;
      const current = ++revision;
      clearTimeout(timer);
      timer = setTimeout(async () => {
        try {
          const examples = await api("POST", "/names", { kind, ...readFields(fields) });
          if (current === revision) sample.replaceChildren(...examples.map(name => line(name)));
        } catch (e) { if (current === revision) sample.textContent = e.message; }
      }, 180);
    }
    preview();
    books.push(h("section", { class: "editor", oninput: preview }, h("h2", {}, title), input("library", "Library folder"),
      input("downloads", "Download folder"), input("category", "Category or label (unused by Deluge)"),
      h("label", {}, "New book folders", fields.naming), pattern,
      h("label", { class: "check" }, fields.rename, "Rename files"), file,
      names, sample));
    upgrades.push(h("label", { class: "check" }, fields.upgrade, "Upgrade " + title.toLowerCase() + " when a better format turns up"),
      h("label", {}, "Stop upgrading " + title.toLowerCase() + " at", fields.cutoff));
    bins.push(input("bin", title + " recycle bin folder"), h("label", {}, "Days to keep deleted " + title.toLowerCase() + " (0 keeps them forever)", fields.days));
    mappings.push(input("remote", title + " download folder on the client"));
  }
  showOptions();
  return [...books,
    h("section", { class: "editor" }, h("h2", {}, "Importing"), importing),
    h("section", { class: "editor" }, h("h2", {}, "Book details"),
      h("label", { class: "check" }, saveDetails, "Save book details for Silo and other apps"),
      line("Adds a metadata.opf file to each book's folder after an import, upgrade, match or details lookup. Files from other apps and ones you've changed are left alone. Use Match book on any wrong books first, so other apps don't get the wrong details."),
      saveAll(layout.saveDetails)),
    h("section", { class: "editor", oninput: showOptions }, h("h2", {}, "Deleting and upgrades"),
      h("label", { class: "check" }, deletion, "Let Fablarr delete book files"), upgrades, upgradeHint, bins, binHints, entries),
    h("section", { class: "editor" }, h("h2", {}, "Remote Path Mappings"), line("For a folder inside the media folder, leave this blank if it matches the one in Download Clients. For a folder anywhere else, leave it blank if the client uses the same path as Fablarr. Otherwise enter the path the client sees, such as /data/Downloads/Audiobooks or D:\\Media\\Downloads\\Audiobooks."),
    mappings),
    h("section", { class: "editor" }, line("Use full paths as Fablarr's container sees them. They can be in any folder you've mounted. Saving scans the folders. New names are for books imported from now on."), result, h("div", { class: "actions" },
      button("Rename existing books", chooseBooks), button("Save Media Management", async () => {
      const data = { deleteBooks: deletion.checked, saveDetails: saveDetails.checked, torrent: methods.torrent.value, usenet: methods.usenet.value };
      for (const [kind, fields] of Object.entries(inputs))
        data[kind] = readFields(fields);
      try {
        await api("POST", "/media", data);
        await reload();
        toast("Media Management saved");
      } catch (e) { result.textContent = e.message; }
    }, { class: "main" })))];
}

/** The button for books already in the library. It keeps going if someone leaves the page, and shows where it is when they return. */
function saveAll(on) {
  const bar = h("progress", { hidden: true, "aria-label": "Saving book details" });
  const where = line("For books already in your library, turn this on and save first.");
  where.hidden = on;
  const result = notice("");
  const left = h("div", { hidden: true });
  const start = button("Save details for all books", async () => {
    await api("POST", "/save-details");
    result.textContent = "";
    await follow();
  }, { disabled: !on });
  async function follow() {
    for (;;) {
      const now = await api("GET", "/save-details");
      if (!now) return;
      bar.hidden = !now.running;
      bar.max = now.total || 1;
      bar.value = now.done;
      where.hidden = on && !now.running;
      if (on) where.textContent = `${now.done} of ${count(now.total)} checked`;
      if (!now.running) return show(now);
      await new Promise(r => setTimeout(r, 1000));
      if (!bar.isConnected) return;
    }
  }
  function show({ total, done, saved, failed, alone, left: some }) {
    result.textContent = joined(done < total && `Stopped after ${done} of ${count(total)}`, `Saved ${saved}`,
      `Already up to date ${done - saved - failed - alone}`, alone && `Left alone ${alone}`, failed && `Couldn't save ${failed}`);
    left.hidden = !some.length;
    left.replaceChildren(...(some.length ? [h("details", {}, h("summary", {}, "Books left alone"),
      some.map(b => line(b.title, b.reason)), alone > some.length && line(`And ${alone - some.length} more`))] : []));
  }
  follow().catch(e => { result.textContent = e.message; });
  return [h("div", { class: "actions" }, start), bar, where, result, left];
}

function readFields(fields) {
  return Object.fromEntries(Object.entries(fields).map(([name, input]) => [name, input.type === "checkbox" ? input.checked : input.type === "number" ? input.valueAsNumber : input.value]));
}

function chooseBooks() {
  const chosen = new Set();
  const list = h("div");
  const find = h("input", { type: "search", placeholder: "Title or author", "aria-label": "Find library books", oninput: show });
  const preview = button("Preview", async () => {
    const books = await api("POST", "/rename", { books: [...chosen].map(id => ({ id })) });
    const ready = books.filter(b => b.token);
    const apply = button("Rename " + ready.length, async () => {
      const results = await api("POST", "/rename", { books: ready.map(({ id, token }) => ({ id, token })) });
      await refresh(false);
      openDialog("Rename results", ...results.map((r, i) => notice(ready[i].old + " · " + (r?.error || "Renamed"))));
    }, { class: "main" });
    openDialog("Preview saved names", line("Only names in the library change. Downloads keep theirs."),
      ...books.map(b => b.error ? notice(state.items.find(i => i.id === b.id)?.title + " · " + b.error, "warn")
        : h("section", {}, h("strong", {}, b.old + " → " + b.target), b.files.filter(f => f.from !== f.to).map(f => line(f.from + " → " + f.to)))),
      ready.length ? apply : h("p", {}, "No books ready to rename"));
  });
  function count() {
    preview.disabled = !chosen.size || chosen.size > 100;
    preview.textContent = "Preview (" + chosen.size + " of 100)";
  }
  function show() {
    const matches = state.items.filter(i => i.status === "have" && [i.title, ...i.authors].join(" ").toLowerCase().includes(find.value.toLowerCase()));
    list.replaceChildren(...matches.slice(0, 100).map(i => h("label", { class: "check" }, h("input", {
      type: "checkbox", checked: chosen.has(i.id), onchange(e) {
        if (e.target.checked) chosen.add(i.id);
        else chosen.delete(i.id);
        count();
      },
    }), [i.title, i.authors[0], i.kind].join(" · "))));
    if (matches.length > 100) list.append(line("Showing the first 100. Narrow your search to see others."));
  }
  count();
  show();
  openDialog("Rename existing books", line("Uses saved Media Management settings. Hard-linked downloads are unaffected."), find, preview, list);
}

function seeding(saved, client, reload) {
  const mode = h("select", {}, [["forever", "Forever"], ["client", "The client’s own rules"], ["limits", "Ratio or days"]]
    .map(([value, label]) => h("option", { value, selected: saved.mode === value }, label)));
  const ratio = h("input", { type: "number", min: 0, step: "any", value: saved.ratio });
  const days = h("input", { type: "number", min: 0, step: 1, value: saved.days });
  const time = h("label", {}, "Days seeding", days);
  const limits = h("div", {}, h("label", {}, "Ratio", ratio), time,
    line("Zero skips a limit. The first limit reached counts."));
  const checks = {};
  function removal(key, filesKey, label) {
    const client = checks[key] = h("input", { type: "checkbox", checked: saved[key] });
    const files = checks[filesKey] = h("input", { type: "checkbox", checked: saved[filesKey] });
    client.onchange = () => { files.disabled = !client.checked; };
    client.onchange();
    return h("div", {}, h("label", { class: "check" }, client, "Remove finished " + label + " from the client"),
      h("label", { class: "check" }, files, "Also delete the imported files from Downloads"));
  }
  const torrents = removal("torrents", "torrentFiles", "torrents");
  const selection = h("label", {}, "Seeding for new torrents", mode);
  const cleanup = () => ["qBittorrent", "Transmission"].includes(client);
  mode.onchange = () => {
    selection.hidden = client === "rTorrent";
    time.hidden = client !== "qBittorrent";
    mode.options[2].textContent = time.hidden ? "Ratio" : "Ratio or days";
    limits.hidden = selection.hidden || mode.value !== "limits";
    torrents.hidden = !cleanup() || mode.value === "forever";
  };
  const section = h("section", { class: "editor" }, h("h2", {}, "Seeding and cleanup"),
    selection, limits,
    line("Set all rTorrent limits in the client. Only qBittorrent and Transmission support torrent cleanup. Set the client to stop torrents at their limit, not remove them."),
    line("Only downloads that Fablarr sent and imported completely are removed, including earlier ones. If you block failed Usenet jobs, SABnzbd's failed ones go from its history too. Deleting files is permanent."),
    torrents, removal("usenet", "usenetFiles", "Usenet jobs"),
    h("div", { class: "actions" }, button("Save seeding and cleanup", async () => {
      const data = { mode: selection.hidden ? "client" : mode.value, ratio: Number(ratio.value), days: time.hidden ? 0 : Number(days.value) };
      for (const [key, input] of Object.entries(checks)) data[key] = input.checked;
      if (!cleanup()) data.torrents = data.torrentFiles = false;
      await api("POST", "/seeding", data);
      await reload();
      toast("Seeding and cleanup saved");
    }, { class: "main" })));
  section.setClient = value => {
    client = value;
    mode.onchange();
  };
  mode.onchange();
  return section;
}
