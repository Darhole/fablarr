import { $, h, button, api, toast, refresh, state, icon, line, kindName, closeDialog } from "./ui.js";
import { library } from "./library.js";
import { add, historyList, wantedRow } from "./books.js";
import { assign } from "./choose.js";

const pages = { library, add, wanted, review, activity, settings };
const names = { library: "Library", add: "Add a book", wanted: "Wanted", review: "Review", activity: "Activity", settings: "Settings" };
const page = () => {
  const name = location.hash.slice(1).split("?")[0];
  return Object.hasOwn(pages, name) ? name : "library";
};
const wantedBooks = () => state.items.filter(i => i.status !== "have");
const waiting = () => state.downloads.filter(d => ["attention", "unmatched"].includes(d.status));
function decisions() {
  const downloads = waiting();
  const books = wantedBooks().filter(i => i.choices || (i.status === "attention" && !downloads.some(d => d.itemId === i.id)));
  return { books, downloads };
}

const rows = (items, row) => h("ul", { class: "rows" }, items.map(row));
const empty = (symbol, title, detail) => h("div", { class: "empty" }, icon(symbol), h("h2", {}, title), detail);
const heading = name => h("div", { class: "bar" }, h("h1", {}, name));

function wanted() {
  const items = wantedBooks();
  return [heading("Wanted"), items.length ? rows(items, wantedRow)
    : empty("wanted", "Your list is empty", h("a", { href: "#add" }, "Add a book"))];
}

function downloadRow(d) {
  const live = d.status === "downloading";
  const imported = d.status === "imported";
  const ignored = d.status === "ignored";
  return h("li", {}, icon("download"), h("div", { class: "grow" }, h("strong", {}, d.name),
    line(kindName(d.kind), live ? Math.floor(d.progress * 100) + "%" : imported ? "Imported" : ignored ? "Ignored"
      : d.status === "unmatched" ? "Choose a book for this download" : "Check the files"),
    d.note && h("div", { class: "warn" }, d.note),
    live && h("progress", { value: d.progress, "aria-label": "Progress" })),
  h("div", { class: "actions" },
    !live && button(imported ? "Import another book" : "Match files", () => assign(d), { class: imported || ignored ? "" : "main" }),
    !imported && !ignored && button("Ignore", async () => {
      await api("POST", "/downloads/" + d.hash + "/ignore");
      await refresh();
      toast("Ignored. The download stays in qBittorrent.");
    })));
}

function review() {
  const { books, downloads } = decisions();
  const versions = books.filter(i => i.choices);
  const others = books.filter(i => !i.choices);
  return [heading("Review"),
    ...(!books.length && !downloads.length ? [empty("check", "Nothing needs a decision", "Books and downloads that need your help will appear here.")] : []),
    ...(versions.length ? [h("h2", {}, "Choose a version"), rows(versions, wantedRow)] : []),
    ...(downloads.length ? [h("h2", {}, "Match downloads"), rows(downloads, downloadRow)] : []),
    ...(others.length ? [h("h2", {}, "Check books"), rows(others, wantedRow)] : [])];
}

function activity() {
  const active = state.downloads.filter(d => ["downloading", "attention", "unmatched"].includes(d.status));
  const imported = state.downloads.filter(d => d.status === "imported");
  const ignored = state.downloads.filter(d => d.status === "ignored");
  return [heading("Activity"), active.length ? rows(active, downloadRow) : line("No active downloads"),
    ...(imported.length ? [h("details", { class: "imports" }, h("summary", {}, "Imported downloads (" + imported.length + ")"),
      rows(imported, downloadRow))] : []),
    ...(ignored.length ? [h("details", { class: "imports" }, h("summary", {}, "Ignored downloads (" + ignored.length + ")"),
      rows(ignored, downloadRow))] : []), h("h2", {}, "History"), historyList(state.history)];
}

function settings() {
  const s = state.settings;
  const sites = h("div", {}, line("Checking Prowlarr…"));
  const auto = h("input", { type: "checkbox", checked: s.autoSearch, disabled: state.locked });
  const words = h("input", { type: "text", value: s.ignoreWords.join(", "), id: "ignore" });
  let boxes;
  api("GET", "/sites").then(list => {
    boxes = list.map(x => ({ ...x, input: h("input", { type: "checkbox", checked: s.siteIds.includes(x.id) }) }));
    sites.replaceChildren(...boxes.map(x => h("label", { class: "check" }, x.input, x.name + (x.enabled ? "" : " (off in Prowlarr)"))));
    if (!boxes.length) sites.append(line("No sites in Prowlarr yet"));
  }).catch(e => sites.replaceChildren(h("p", { class: "warn" }, e.message)));
  return [heading("Settings"), h("div", { class: "preferences" },
    h("section", {}, h("h2", {}, "Sites to search"), line("Fablarr only searches the sites you select."), sites),
    h("section", {}, h("h2", {}, "Automatic search"),
      h("label", { class: "check" }, auto, "Search once a day for each wanted book"),
      line("Clear matches download automatically. Fablarr prefers M4B or EPUB, then the most seeders.")),
    h("section", {}, h("h2", {}, h("label", { htmlFor: "ignore" }, "Words to ignore in titles")),
      line("Separate words with commas."), words),
    button("Save changes", async () => {
      await api("POST", "/settings", { autoSearch: auto.checked,
        siteIds: boxes ? boxes.filter(b => b.input.checked).map(b => b.id) : s.siteIds,
        ignoreWords: words.value.split(",").map(w => w.trim()).filter(Boolean) });
      await refresh(false);
      toast("Settings saved");
    }, { class: "main" }))];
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
}
document.addEventListener("snapshot", ({ detail }) => {
  const { books, downloads } = decisions();
  $("wanted-count").textContent = wantedBooks().length || "";
  $("review-count").textContent = books.length + downloads.length || "";
  $("activity-count").textContent = state.downloads.filter(d => d.status === "downloading").length || "";
  const problems = Object.entries(state.problems ?? {}).filter(([, p]) => p);
  $("problems").replaceChildren(...(state.locked ? [h("p", {}, icon("lock"), "Download searches and downloads are locked.")] : []),
    ...problems.map(([key, p]) => h("p", {}, ({ prowlarr: "Prowlarr", qbittorrent: "qBittorrent", hardcover: "Hardcover" }[key] ?? key) + " · " + p)));
  if (detail === true || (detail === "poll" && visibleData() !== lastDrawn
    && !$("dialog").open && !$("page").contains(document.activeElement) && !$("page").querySelector("details[open]"))) draw();
});
document.querySelector(".skip").onclick = e => { e.preventDefault(); $("main").focus(); };
addEventListener("hashchange", () => {
  if (!state) return;
  closeDialog();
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
