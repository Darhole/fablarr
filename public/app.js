import { connections } from "./connections.js";
import { discord } from "./discord.js";
import { directIndexers } from "./indexers.js";
import { $, notice, h, button, api, toast, refresh, state, icon, line, rows, kindName, kindSwitch, cover, openDialog, closeDialog } from "./ui.js";
import { library } from "./library.js";
import { add, historyList, wantedRow } from "./books.js";
import { assign } from "./choose.js";

const pages = { library, add, wanted, review, activity, settings };
const names = { library: "Library", add: "Add a book", wanted: "Wanted", review: "Review", activity: "Activity", settings: "Settings" };
const page = () => {
  const name = location.hash.slice(1).split(/[?/]/)[0];
  return Object.hasOwn(pages, name) ? name : "library";
};
const wantedBooks = () => state.items.filter(i => i.status !== "have");
function decisions() {
  const downloads = state.downloads.filter(d => ["attention", "unmatched"].includes(d.status));
  const books = wantedBooks().filter(i => i.choices || (i.status === "attention" && !downloads.some(d => d.itemId === i.id)));
  return { asks: state.asks, books, downloads };
}

const empty = (symbol, title, detail) => h("div", { class: "empty" }, icon(symbol), h("h2", {}, title), detail);
const section = (title, items, row) => items.length ? [h("h2", {}, title), rows(items, row)] : [];
const heading = name => h("div", { class: "bar" }, h("h1", {}, name));

let wantedKind = "";
function wanted() {
  const items = wantedBooks();
  if (!items.length) return [heading("Wanted"), empty("wanted", "Your list is empty", h("a", { href: "#add" }, "Add a book"))];
  const list = h("div", {});
  const fill = () => {
    const shown = items.filter(i => !wantedKind || i.kind === wantedKind);
    list.replaceChildren(shown.length ? rows(shown, wantedRow) : line("No " + kindName(wantedKind).toLowerCase() + "s on your list."));
  };
  fill();
  return [heading("Wanted"), kindSwitch(wantedKind, value => { wantedKind = value; fill(); }), list];
}

const downloadStatus = {
  imported: "Imported", ignored: "Ignored", unmatched: "Choose a book for this download", attention: "Check the files",
};
function downloadRow(d) {
  const live = d.status === "downloading";
  const imported = d.status === "imported";
  const undecided = d.status === "attention" || d.status === "unmatched";
  return h("li", {}, icon("download"), h("div", { class: "grow" }, h("strong", {}, d.name),
    line(kindName(d.kind), live ? Math.floor(d.progress * 100) + "%" : downloadStatus[d.status]),
    d.note && h("div", { class: "warn" }, d.note),
    live && h("progress", { value: d.progress, "aria-label": "Progress" })),
  h("div", { class: "actions" },
    !live && button(imported ? "Import another book" : "Match files", () => assign(d), { class: undecided ? "main" : "" }),
    (live || undecided) && d.itemId && !state.locked &&
      (d.hash.startsWith("u") ? state.settings.retryUsenet : !!(state.settings.retryTorrent || state.settings.stalledHours)) &&
      button("Block and try another", async () => {
        if (!confirm("Block " + d.name + " and try another clear match? This can start a download.")) return;
        await api("POST", "/downloads/" + d.hash + "/block");
        await refresh();
      }),
    (live || undecided) && button("Ignore", async () => {
      await api("POST", "/downloads/" + d.hash + "/ignore");
      await refresh();
      toast("Ignored. The download stays in the download client.");
    })));
}

/** Someone's request for a book, when requests wait for a yes. */
function askRow(a) {
  const decide = async (answer, data) => {
    await api("POST", `/asks/${a.id}/${answer}`, data);
    closeDialog();
    await refresh();
  };
  const reason = h("input", { type: "text", maxLength: 300 });
  return h("li", {}, cover(a), h("div", { class: "grow" }, h("strong", {}, a.title),
    line(a.authors.join(", ")), line(kindName(a.kind), "Asked for by " + a.name, new Date(a.askedAt).toLocaleDateString())),
  h("div", { class: "actions" },
    button("Approve", () => decide("approve"), { class: "main" }),
    button("Decline", () => openDialog("Decline " + a.title, h("form", { class: "editor", onsubmit: e => {
      e.preventDefault();
      decide("decline", { reason: reason.value }).catch(x => toast(x.message));
    } }, h("label", {}, "Reason, if you like. " + a.name + " will see it.", reason), h("button", { class: "main" }, "Decline"))))));
}

function review() {
  const { asks, books, downloads } = decisions();
  if (!asks.length && !books.length && !downloads.length)
    return [heading("Review"), empty("check", "Nothing needs a decision", "Books and downloads that need your help will appear here.")];
  return [heading("Review"),
    ...section("Requests", asks, askRow),
    ...section("Choose a version", books.filter(i => i.choices), wantedRow),
    ...section("Match downloads", downloads, downloadRow),
    ...section("Check books", books.filter(i => !i.choices), wantedRow)];
}

function activity() {
  const finished = (title, status) => {
    const items = state.downloads.filter(d => d.status === status);
    return items.length ? [h("details", { class: "imports" }, h("summary", {}, title + " (" + items.length + ")"), rows(items, downloadRow))] : [];
  };
  const active = state.downloads.filter(d => !["imported", "ignored"].includes(d.status));
  return [heading("Activity"), active.length ? rows(active, downloadRow) : line("No active downloads"),
    ...finished("Imported downloads", "imported"), ...finished("Ignored downloads", "ignored"),
    h("h2", {}, "History"), historyList(state.history)];
}

/** Saves by itself, as people can turn up while the page is open. */
function personRow(p) {
  if (p.admin) return h("div", { class: "person" }, h("strong", {}, p.name), line("Admin"));
  const allowed = h("input", { type: "checkbox", checked: p.allowed });
  const max = h("input", { type: "number", min: 0, value: p.max ?? "", placeholder: "Usual", ariaLabel: "Limit for " + p.name });
  const row = h("div", { class: "person" }, h("strong", {}, p.name), h("label", { class: "check" }, allowed, "May ask"), h("label", { class: "limit" }, "Limit", max));
  allowed.onchange = max.onchange = async () => {
    const change = { allowed: allowed.checked, max: max.value === "" ? null : max.valueAsNumber };
    try {
      await api("POST", "/people", { id: p.id, ...change });
      Object.assign(p, change);
      toast("Saved for " + p.name);
    } catch (e) {
      row.replaceWith(personRow(p)); // back to what's saved
      toast(e.message);
    }
  };
  return row;
}

/** The key another app needs. Changing it cuts off whatever uses the old one, so that asks first. */
function keyRow(key) {
  const box = h("div", { class: "key" });
  const change = (method, done) => async () => {
    const answer = await api(method, "/request-key");
    if ($("dialog").open) closeDialog();
    box.replaceWith(keyRow(answer?.key));
    toast(done);
  };
  if (!key) {
    box.append(h("h2", {}, "Request key"), line("To let people ask for books in Silo, make a key and enter it in the Fablarr for Silo plugin."),
      button("Make a key", change("POST", "Key made")));
    return box;
  }
  // Dots, so it isn't seen over a shoulder or in a screenshot. Copying gives the key either way.
  const dots = "•".repeat(32);
  const field = h("input", { type: "text", value: dots, readOnly: true, id: "request-key", onfocus: () => field.select(), oncopy: (e) => {
    e.preventDefault();
    e.clipboardData.setData("text/plain", key);
  } });
  const show = button("Show", () => {
    const hidden = field.value === dots;
    field.value = hidden ? key : dots;
    show.textContent = hidden ? "Hide" : "Show";
    show.classList.toggle("revealed", hidden);
  });
  const sure = (title, text, method, done) => () => openDialog(title, h("p", {}, text),
    h("div", { class: "actions" }, button("Cancel", closeDialog), button(title, change(method, done), { class: "main" })));
  box.append(h("h2", {}, h("label", { htmlFor: "request-key" }, "Request key")), field, h("div", { class: "actions" },
    button("Copy", () => {
      field.select();
      // The newer way to copy only works on encrypted pages.
      toast(document.execCommand("copy") ? "Key copied" : "Press Command or Ctrl and C to copy it");
    }),
    show,
    button("Make a new key", sure("Make a new key", "The old key stops working at once. Enter the new one in the Fablarr for Silo plugin.", "POST", "New key made")),
    button("Turn off", sure("Turn off", "Nobody can ask for books until you make a new key. Requests so far are kept.", "DELETE", "Requests from other apps are off"))),
  line("Enter this in the Fablarr for Silo plugin. Keep it private."));
  return box;
}

/** Saves only what's given, so edits on other tabs wait for their own Save. Returns what's now saved. */
async function saveSettings(change) {
  const saved = await api("POST", "/settings", change);
  toast("Settings saved");
  await refresh(false);
  return saved;
}

function prowlarrIndexers() {
  const list = h("div", {});
  let boxes, sitesVersion, loads = 0;
  const load = async () => {
    const mine = ++loads; // an earlier try can fail after this one works
    ({ sitesVersion } = state);
    boxes = null;
    list.replaceChildren(line("Checking Prowlarr…"));
    try {
      const sites = await api("GET", "/sites");
      if (mine !== loads) return;
      boxes = sites.map(x => ({ ...x, input: h("input", { type: "checkbox", disabled: !x.enabled, checked: x.selected }) }));
      list.replaceChildren(...boxes.map(x => h("div", {},
        h("label", { class: "check" }, x.input, x.name, x.protocol === "usenet" ? " · Usenet" : " · torrent",
          " · Priority " + x.priority, x.enabled ? "" : " (off in Prowlarr)"),
        state.indexerProblems[x.id] && notice(state.indexerProblems[x.id], "warn"))));
      if (!boxes.length) list.append(line("No indexers in Prowlarr yet"));
    } catch (e) {
      if (mine === loads) list.replaceChildren(notice(e.message, "warn"));
    }
  };
  const save = button("Save indexers", () => {
    if (!boxes) throw new Error("The list from Prowlarr hasn’t loaded");
    return saveSettings({ sitesVersion, identities: Object.fromEntries(boxes.map(b => [b.id, b.identity])),
      siteIds: boxes.filter(b => b.input.checked).map(b => b.id) });
  }, { class: "main" });
  load();
  /** Ticks that aren't saved yet stay, unless they were for another address. */
  const prowlarrSaved = () => { if (!boxes || state.sitesVersion !== sitesVersion) load(); };
  return { prowlarrSaved, section: h("section", {}, h("h2", {}, "Indexers from Prowlarr"), line("Fablarr searches every one you select. Between equal matches, the lowest priority number wins, even with fewer seeders."), list, save) };
}

const commas = (input) => input.value.split(",").map(w => w.trim()).filter(Boolean);
function searching() {
  const s = state.settings;
  const torrents = h("input", { type: "checkbox", checked: !!s.retryTorrent });
  const news = h("input", { type: "checkbox", checked: !!s.retryUsenet });
  const stalled = h("input", { type: "checkbox", checked: !!s.stalledHours });
  const hours = h("input", { type: "number", min: 1, step: 1, value: s.stalledHours || 24 });
  const blocked = h("div");
  async function list() {
    const entries = await api("GET", "/blocked");
    blocked.replaceChildren(...entries.map(b => h("div", {}, line(b.title, b.site), button("Unblock", async () => {
      await api("POST", "/unblock", { key: b.key });
      await list();
    }))));
    if (!entries.length) blocked.replaceChildren(line("No blocked downloads"));
  }
  list().catch(e => blocked.replaceChildren(notice(e.message, "warn")));
  const auto = h("input", { type: "checkbox", disabled: state.locked });
  const words = h("input", { type: "text", value: s.ignoreWords.join(", "), id: "ignore" });
  const preference = h("select", {}, [["torrent", "Prefer torrents"], ["usenet", "Prefer Usenet"], ["none", "No preference"]]
    .map(([value, title]) => h("option", { value, selected: s.preference === value }, title)));
  const retention = h("input", { type: "number", min: 0, value: s.retention });
  const minimumAge = h("input", { type: "number", min: 0, value: s.minimumAge });
  // The box is only sent if someone changed it, as it can be switched off elsewhere meanwhile.
  let drawn;
  const drawAuto = ({ autoSearch }) => {
    drawn = { autoSearch, sitesVersion: state.sitesVersion };
    auto.checked = autoSearch;
  };
  drawAuto(s);
  const content = [
    h("section", {}, h("h2", {}, "Automatic search"),
      h("label", { class: "check" }, auto, "Search once a day for each wanted book"),
      line("Clear matches download automatically. Choose formats, sizes and words under Quality.")),
    h("section", { class: "editor" }, h("h2", {}, "Release preferences"),
      h("label", {}, "After format and preferred words", preference),
      line("With no preference and equal indexer priority, Usenet follows torrents with 10 or more seeders. Zero turns off an age limit."),
      h("label", {}, "Usenet retention in days", retention), h("label", {}, "Minimum age in minutes", minimumAge)),
    h("section", {}, h("h2", {}, h("label", { htmlFor: "ignore" }, "Words to ignore in titles")), line("Separate words with commas."), words),
    h("section", { class: "editor" }, h("h2", {}, "Block failed downloads and try the next one"),
      h("label", { class: "check" }, torrents, "Torrents the client reports as errored"),
      h("label", { class: "check" }, news, "Failed or encrypted Usenet jobs"),
      h("label", { class: "check" }, stalled, "Also block torrents with no progress"),
      h("label", {}, "Hours without progress", hours),
      line("Automatic retries require automatic search. Fablarr tries saved clear matches first, up to three downloads per book in 24 hours."),
      h("h3", {}, "Blocked downloads"), blocked),
    button("Save changes", async () => {
      drawAuto(await saveSettings({ ...(auto.checked !== drawn.autoSearch && { autoSearch: auto.checked, sitesVersion: drawn.sitesVersion }),
        retryTorrent: torrents.checked, retryUsenet: news.checked, stalledHours: stalled.checked ? hours.valueAsNumber : 0,
        preference: preference.value, retention: retention.valueAsNumber, minimumAge: minimumAge.valueAsNumber,
        ignoreWords: commas(words) }));
    }, { class: "main" })];
  return { content, prowlarrSaved: () => { if (state.sitesVersion !== drawn.sitesVersion) drawAuto(state.settings); } };
}

const formatName = (f) => (f === "unknown" ? "Format not stated" : f.toUpperCase());
/** Ticked formats come first, in the order someone chose. */
function formatList(all, chosen, title) {
  const list = h("div", { class: "formats", role: "group", ariaLabel: title + " formats" });
  function draw(focus) {
    list.replaceChildren(...[...chosen, ...all.filter(f => !chosen.includes(f))].map(f => {
      const at = chosen.indexOf(f);
      const box = h("input", { type: "checkbox", checked: at >= 0, onchange: () => {
        if (at >= 0) chosen.splice(at, 1); else chosen.push(f);
        draw(f);
      } });
      const row = h("div", { class: "bar" }, h("label", { class: "check grow" }, box, formatName(f)),
        at > 0 && button("Move up", () => { chosen.splice(at, 1); chosen.splice(at - 1, 0, f); draw(f + " up"); }, { ariaLabel: "Move " + formatName(f) + " up" }));
      queueMicrotask(() => { if (focus === f) box.focus(); else if (focus === f + " up") (row.querySelector("button") ?? box).focus(); });
      return row;
    }));
  }
  draw();
  return list;
}

function quality() {
  const s = state.settings;
  const kinds = [["audiobook", "Audiobooks", "MB per hour", "At 64 kbps an hour is about 29 MB, and at 128 kbps about 58 MB."], ["ebook", "Ebooks", "MB", "Most ebooks are under 10 MB. Scanned or illustrated ones can be far bigger."]];
  const chosen = {}, sizes = {};
  const words = {};
  const wordList = (key, label) => h("label", {}, label, words[key] = h("input", { type: "text", value: s[key].join(", ") }));
  const sections = kinds.map(([kind, title, unit, hint]) => {
    const now = s.quality[kind];
    chosen[kind] = [...now.formats];
    sizes[kind] = {};
    const field = (key, label) => h("label", {}, `${label} (${unit})`, sizes[kind][key] = h("input", { type: "number", min: 0, step: 1, value: now[key] }));
    return h("section", { class: "editor" }, h("h2", {}, title),
      line("Ticked formats can download by themselves. The top one is best."), formatList(state.formats[kind], chosen[kind], title),
      field("smallest", "Smallest size"), field("ideal", "Ideal size"), field("largest", "Largest size"), line("Zero turns a size off. " + hint));
  });
  return [...sections,
    h("section", { class: "editor" }, h("h2", {}, "Words in titles"),
      wordList("preferWords", "Prefer releases with"), wordList("avoidWords", "Avoid releases with"),
      line("Separate words or phrases with commas, such as “dolby atmos”. Avoided releases stay in the list but never download by themselves.")),
    button("Save changes", () => {
      for (const input of Object.values(sizes).flatMap(Object.values)) if (input.value === "") input.value = 0;
      return saveSettings({ preferWords: commas(words.preferWords), avoidWords: commas(words.avoidWords),
      quality: Object.fromEntries(kinds.map(([kind]) => [kind, { formats: chosen[kind],
        ...Object.fromEntries(Object.entries(sizes[kind]).map(([key, input]) => [key, input.valueAsNumber])) }])) });
    }, { class: "main" })];
}

function requests() {
  const panel = h("div", {}, line("Loading…"));
  api("GET", "/people").then(({ key, settings: a, people }) => {
    const newPeople = h("input", { type: "checkbox", checked: a.newPeople });
    const askFirst = h("input", { type: "checkbox", checked: a.askFirst });
    const maxAsks = h("input", { type: "number", min: 0, value: a.maxAsks, ariaLabel: "Books per person" });
    const askDays = h("input", { type: "number", min: 1, value: a.askDays, ariaLabel: "Days" });
    panel.replaceChildren(
      h("section", {}, keyRow(key)),
      h("section", {}, h("h2", {}, "Rules"),
        h("label", { class: "check" }, newPeople, "New people may ask for books"),
        h("label", { class: "check" }, askFirst, "Ask me before adding a book"),
        h("div", { class: "limit" }, "Up to", maxAsks, "books per person every", askDays, "days"),
        line("Audiobooks and ebooks count together. Admins have no limit."),
        button("Save rules", async () => {
          await api("POST", "/ask-settings", { newPeople: newPeople.checked, askFirst: askFirst.checked,
            maxAsks: maxAsks.valueAsNumber, askDays: askDays.valueAsNumber });
          toast("Rules saved");
        }, { class: "main" })),
      h("section", {}, h("h2", {}, "People"), line("Everyone who has opened Library Card. Changes here save by themselves."), people.map(personRow)));
  }).catch(e => panel.replaceChildren(notice(e.message, "warn")));
  return panel;
}

const tabs = { media: "Media Management", indexers: "Indexers", clients: "Download Clients", quality: "Quality", searching: "Searching", requests: "Requests", discord: "Discord", general: "General" };
/** Every tab is drawn at once and one is shown, so changing tabs keeps unsaved edits. */
function settings() {
  const sites = prowlarrIndexers();
  const search = searching();
  const services = connections(() => {
    search.prowlarrSaved();
    sites.prowlarrSaved();
  });
  const panels = {
    media: services.media, indexers: [services.prowlarr, sites.section, directIndexers()], clients: [services.qbit, services.usenet, services.seeding],
    quality: quality(), searching: search.content, requests: requests(), discord: discord(), general: [services.hardcover, services.password],
  };
  return [heading("Settings"),
    h("nav", { class: "tabs", "aria-label": "Settings" }, Object.entries(tabs).map(([key, name]) => h("a", { href: "#settings/" + key }, name))),
    ...Object.entries(panels).map(([key, content]) => h("div", { class: "preferences", id: "settings-" + key }, content))];
}
function showTab() {
  const asked = location.hash.split("/")[1];
  const tab = Object.hasOwn(tabs, asked ?? "") ? asked : "media";
  for (const a of document.querySelectorAll(".tabs a")) {
    if (a.hash === "#settings/" + tab) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  document.querySelector(".revealed")?.click(); // the request key doesn't stay in view
  for (const panel of document.querySelectorAll(".preferences")) panel.hidden = panel.id !== "settings-" + tab;
}

const nav = document.querySelector("nav");
for (const [key, label] of Object.entries(names)) {
  nav.append(h("a", { href: "#" + key, class: "nav-" + key },
    icon(key === "add" ? "plus" : key), h("span", {}, label), h("span", { id: key + "-count", class: "count" })));
}
const modes = { system: "System", sun: "Light", moon: "Dark" };
function theme(mode) {
  document.documentElement.style.colorScheme = mode === "system" ? "light dark" : modes[mode].toLowerCase();
  for (const b of $("appearance").children) b.setAttribute("aria-pressed", String(b.value === mode));
  try { localStorage.setItem("theme", mode); } catch {}
}
for (const [mode, label] of Object.entries(modes)) {
  $("appearance").append(button(icon(mode), () => theme(mode), { title: label, "aria-label": label + " theme", value: mode }));
}
let mode;
try { mode = localStorage.getItem("theme"); } catch {}
theme(Object.hasOwn(modes, mode) ? mode : "system");

// Compare only data visible on the auto-updating pages. Keep the last drawn
// snapshot until it is safe to replace the controls someone is using.
let lastDrawn;
function visibleData() {
  switch (page()) {
    case "wanted": return JSON.stringify([state.locked, wantedBooks()]);
    case "review": return JSON.stringify([state.locked, decisions()]);
    case "activity": return JSON.stringify([state.downloads, state.history]);
  }
}

function draw() {
  lastDrawn = visibleData();
  for (const a of nav.children) {
    if (a.hash === "#" + page()) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  document.title = names[page()] + " · Fablarr";
  $("page").replaceChildren(...pages[page()]());
  showTab();
}
const serviceNames = { bin: "Recycle bin", details: "Book details", cleanup: "Download cleanup", folders: "Media folders", categories: "qBittorrent", prowlarr: "Prowlarr", usenet: "Usenet client", qbittorrent: "Torrent client", hardcover: "Hardcover", discord: "Discord" };
document.addEventListener("snapshot", ({ detail }) => {
  const { asks, books, downloads } = decisions();
  $("wanted-count").textContent = wantedBooks().length || "";
  $("review-count").textContent = asks.length + books.length + downloads.length || "";
  $("activity-count").textContent = state.downloads.filter(d => d.status === "downloading").length || "";
  const problems = Object.entries(state.problems).filter(([, p]) => p);
  $("problems").replaceChildren(...(state.locked ? [h("p", {}, icon("lock"), "To unlock searching and downloading, set TRACKER_ACCESS to “on” in compose.yml and run docker compose up -d.")] : []),
    ...problems.map(([key, p]) => h("p", {}, serviceNames[key] + " · " + p)));
  if (detail === true || (detail === "poll" && visibleData() !== lastDrawn
    && !$("dialog").open && !$("page").contains(document.activeElement) && !$("page").querySelector("details[open]"))) draw();
});
document.querySelector(".skip").onclick = e => { e.preventDefault(); $("main").focus(); };
addEventListener("hashchange", () => {
  if (!state) return;
  closeDialog();
  if (page() === "settings" && $("settings-media")) return showTab();
  draw();
  $("main").focus({ preventScroll: true });
  window.scrollTo(0, 0);
});
async function start() {
  try { await refresh(); }
  catch (e) {
    $("page").replaceChildren(empty("refresh", "Couldn’t load your library", line(e.message)), button("Try again", start));
    return;
  }
  setInterval(() => {
    if (!document.hidden) refresh("poll").catch(() => $("problems").replaceChildren(h("p", {}, "Connection lost. Trying again…")));
  }, 5000);
}
start();
