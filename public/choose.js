import {
  h, button, api, toast, refresh, state, cover, line, joined, count, rows, notice, isOpen, loadInto,
  seriesText, kindName, size, runtime, openDialog, closeDialog,
} from "./ui.js";

const verdicts = { match: "Match", unsure: "Needs a closer look", no: "Doesn’t match" };
const empty = (text) => notice(text, "empty");

function bookHeading(book) {
  return h("div", { class: "choice-heading" },
    cover(book),
    h("div", { class: "grow" }, h("h2", {}, book.title),
      line(book.authors.join(", "), seriesText(book), kindName(book.kind)),
      book.wantNarrator && line(`Required narrator: ${book.wantNarrator}`)));
}

async function submit(panel, problem, path, data, success) {
  problem.textContent = "";
  try {
    await api("POST", path, data);
  } catch (error) {
    if (isOpen(panel)) problem.textContent = error.message;
    return;
  }
  if (isOpen(panel)) closeDialog();
  toast(success);
  try {
    await refresh();
  } catch (error) {
    toast(`${success} ${error.message}`);
  }
}

export function choose(item) {
  const path = `/items/${item.id}`;
  const content = h("div", { class: "choice-content" });
  const problem = h("p", { class: "warn choice-problem", role: "alert" });
  const toolbar = h("div", { class: "choice-toolbar" });
  const panel = h("div", { class: "choice-panel" }, bookHeading(item), toolbar, problem, content);
  let busy = false;
  let searchAgain = false;
  const search = button("Search", () => load(false));

  function updateToolbar() {
    search.textContent = searchAgain ? "Search again" : "Search";
    if (state.locked) toolbar.replaceChildren(notice("To unlock searching and downloading, set TRACKER_ACCESS to “on” in compose.yml and run docker compose up -d."));
    else toolbar.replaceChildren(line(searchAgain ? "Results from your last search" : "Find a version to download"), search);
  }

  async function grab(release) {
    if (busy || !isOpen(panel)) return;
    if (state.locked) {
      updateToolbar();
      problem.textContent = "To unlock searching and downloading, set TRACKER_ACCESS to “on” in compose.yml and run docker compose up -d.";
      return;
    }
    busy = true;
    await submit(panel, problem, `/releases/${release.id}/grab`, undefined, `Downloading ${item.title}.`);
    busy = false;
  }

  function show(releases) {
    if (!releases.length) {
      content.replaceChildren(empty("No versions found."));
      return;
    }
    const age = date => {
      if (!date) return "Age unknown";
      const minutes = Math.max(0, Math.floor((Date.now() - date) / 60000));
      return minutes < 60 ? minutes + " min old" : minutes < 1440 ? Math.floor(minutes / 60) + " hr old" : count(Math.floor(minutes / 1440), "day") + " old";
    };
    const seeded = releases.filter(r => !r.unavailable && (r.protocol === "usenet" || r.seeders >= (r.minimum ?? 1)));
    // A release in another format is only recommended if none that might be right has a chosen one.
    const preferred = seeded.some((release) => release.verdict === "unsure" && release.wanted);
    // Most releases leave the edition out, so that alone doesn't count against one.
    const recommended = seeded.find((release) => release.verdict === "match") ??
      seeded.find((release) => release.wanted && release.reasons.length === 1 && release.reasons[0].startsWith("Doesn't say it's the ")) ??
      (preferred ? null : seeded.find((release) => release.reasons.join() === `Only ${release.format?.toUpperCase()}`));
    const row = (release) => h("li", { class: "choice-row" },
      h("div", { class: "grow" },
        h("div", { class: "choice-verdict" }, verdicts[release.verdict],
          release === recommended && h("span", { class: "choice-recommended" }, "Recommended")),
        h("strong", {}, release.title),
        line(release.format?.toUpperCase() || "Unknown format", release.site,
          release.size > 0 && size(release.size), release.protocol === "usenet" ? "Usenet · " + age(release.published) + (release.grabs === null || release.grabs === undefined ? "" : " · " + count(release.grabs, "grab")) : release.seeders === null ? "Seeders unknown" : count(release.seeders, "seeder"),
          release.published && "Uploaded " + new Date(release.published).toLocaleDateString([], { month: "short", year: "numeric" })),
        h("p", { class: release.verdict === "match" ? "soft" : "warn" },
          release.reasons.length ? release.reasons.join(" · ") : "The title and author match this book.")),
      release.unavailable ? notice(release.unavailable, "warn") : button("Download", () => grab(release), {
        class: release === recommended ? "main" : "",
        disabled: state.locked,
        "aria-label": `Download ${release.title}`,
      }));

    const groups = ["match", "unsure", "no"].map((verdict) => {
      const entries = releases.filter((release) => release.verdict === verdict);
      if (!entries.length) return null;
      entries.sort((a, b) => (b === recommended) - (a === recommended)); // the rest stay in order
      const list = rows(entries, row, "rows choice-rows");
      return verdict === "no"
        ? h("details", {}, h("summary", {}, `Results that don’t match (${entries.length})`), list)
        : h("section", {}, h("h3", {}, verdict === "match" ? "Matches" : "Check these first"), list);
    });
    content.replaceChildren(...groups.filter(Boolean));
  }

  async function load(saved) {
    if (busy || !isOpen(panel)) return;
    if (!saved && state.locked) {
      updateToolbar();
      return;
    }
    busy = true;
    problem.textContent = "";
    const get = async () => {
      if (saved) return api("GET", `${path}/releases`);
      const found = await api("POST", `${path}/search`);
      await refresh().catch(() => {});
      return found;
    };
    await loadInto(content, notice(saved ? "Loading saved versions…" : "Searching for versions…"), get, (releases) => {
      searchAgain = true;
      updateToolbar();
      show(releases);
    }, () => load(saved));
    busy = false;
  }

  const current = state.items.find((book) => book.id === item.id) ?? item;
  const saved = current.choices > 0 || current.lastSearch > 0;
  searchAgain = saved;
  updateToolbar();
  openDialog("Choose a version", panel);
  if (saved || !state.locked) return load(saved);
  content.replaceChildren(empty("No saved versions."));
}

function editionRow(book, action) {
  const { narrators } = book;
  return h("li", { class: "choice-row choice-edition" }, cover(book),
    h("div", { class: "grow" },
      h("strong", {}, book.title),
      book.subtitle && line(book.subtitle),
      line(book.authors.join(", "), seriesText(book)),
      line(narrators.length ? `Read by ${narrators.join(", ")}` : "Narrator unavailable"),
      line(book.runtimeMin > 0 && runtime(book.runtimeMin), book.language, book.publisher, book.year),
      book.description && h("details", {}, h("summary", {}, "Description"), h("p", {}, book.description)),
      book.genres.length > 0 && line(book.genres.join(", "))),
    action);
}

export function matchBook(item) {
  const input = h("input", { type: "search", required: true, maxLength: 200, "aria-label": "Title, author or series",
    value: [item.title, item.authors[0]].join(" ").slice(0, 200) });
  const search = h("button", { class: "main" }, "Find");
  const problem = h("p", { class: "warn choice-problem", role: "alert" });
  const content = h("div", { class: "choice-content", "aria-live": "polite" });
  const panel = h("div", { class: "choice-panel" }, bookHeading(item),
    line("Choose the catalogue entry for these files. Your files and folder names stay the same."),
    item.upgrade && line("Matching stops format upgrades for this copy."),
    h("form", { class: "find", onsubmit: e => { e.preventDefault(); load(); } }, input, search), problem, content);

  async function save(book) {
    if (search.disabled || !isOpen(panel)) return;
    search.disabled = true;
    await submit(panel, problem, `/items/${item.id}/match`, { book }, "Matched to " + book.title + ".");
    search.disabled = false;
    if (problem.textContent) problem.scrollIntoView({ block: "nearest" });
  }

  async function load() {
    const query = input.value.trim();
    if (search.disabled || !query) return;
    search.disabled = true;
    problem.textContent = "";
    await loadInto(content, notice("Looking for books…"), () => api("GET", "/find?editions&q=" + encodeURIComponent(query)),
      books => content.replaceChildren(books.length ? rows(books, book => editionRow(book,
        button("Match", () => save(book), { "aria-label": joined("Match " + book.title, book.subtitle, book.narrators.join(", "), book.year) })),
        "rows choice-rows") : empty("No books found. Try another title or author.")), load);
    search.disabled = false;
  }

  openDialog("Match book", panel);
  input.focus();
  input.select();
}

export function editions(item) {
  const path = `/items/${item.id}`;
  const content = h("div", { class: "choice-content" });
  const problem = h("p", { class: "warn choice-problem", role: "alert" });
  const panel = h("div", { class: "choice-panel" }, bookHeading(item),
    line("Choosing an edition makes its first narrator required for a match."), problem, content);
  let saving = false;

  async function save(book) {
    if (saving || !isOpen(panel)) return;
    saving = true;
    await submit(panel, problem, `${path}/edition`, { book }, "Edition updated.");
    saving = false;
  }

  function row(book) {
    const { narrators } = book;
    const selected = book.sourceId === item.sourceId && narrators[0] === item.wantNarrator;
    return editionRow(book,
      selected ? h("span", { class: "choice-recommended" }, "Current edition")
        : button("Use edition", () => save(book), {
          disabled: !narrators.length,
          "aria-label": `Use ${book.title}${narrators.length ? `, read by ${narrators.join(", ")}` : ""}`,
        }));
  }

  const load = () => loadInto(content, notice("Looking up editions…"), () => api("GET", `${path}/editions`),
    (books) => content.replaceChildren(books.length ? rows(books, row, "rows choice-rows") : empty("No other editions found.")), load);

  openDialog("Audiobook editions", panel);
  return load();
}

export function assign(download) {
  const path = `/downloads/${encodeURIComponent(download.hash)}`;
  const content = h("div", { class: "choice-content" });
  const panel = h("div", { class: "choice-panel" },
    h("div", { class: "choice-heading" }, h("div", { class: "grow" },
      h("h2", {}, download.name), line(kindName(download.kind)))),
    content);
  const alreadyImported = download.status === "imported";
  const noBooks = `No wanted ${kindName(download.kind).toLowerCase()}s are available.`;
  const books = () => state.items.filter((item) => item.kind === download.kind &&
    (item.status === "wanted" || item.status === "attention" ||
      (item.status === "downloading" && item.id === download.itemId && !alreadyImported)));

  function show(groups) {
    const options = books();
    if (!options.length) {
      content.replaceChildren(empty(noBooks));
      return;
    }
    if (!groups.length) {
      content.replaceChildren(empty("No book files found in this download."));
      return;
    }
    const book = h("select", {},
      h("option", { value: "", disabled: true }, "Choose a wanted book"),
      options.map((item) => h("option", { value: item.id },
        joined(item.title, item.authors.join(", "), seriesText(item)))));
    book.value = String(options.find((item) => item.id === download.itemId)?.id ?? (options.length === 1 ? options[0].id : ""));
    const group = h("select", {},
      h("option", { value: "", disabled: true }, "Choose files"),
      !alreadyImported && h("option", { value: "all" }, groups.length > 1 ? "All files, as one book" : "All files"),
      groups.map((entry, index) => h("option", { value: String(index) },
        joined(entry.name, entry.format.toUpperCase(), entry.size > 0 && size(entry.size)))));
    group.value = groups.length === 1 ? (alreadyImported ? "0" : "all") : "";
    const files = h("details", { class: "choice-files", hidden: true });
    let ticks = [];
    const ticked = () => ticks.filter((t) => t.checked).map((t) => t.value);
    const problem = h("p", { class: "warn choice-problem", role: "alert" });
    const importBook = button("Import book", async () => {
      if (!isOpen(panel)) return;
      const itemId = Number(book.value);
      if (!books().some((item) => item.id === itemId)) {
        problem.textContent = "That book is no longer available. Choose another book.";
        return;
      }
      const names = ticked();
      if (!names.length) return;
      // Leaving everything ticked is the same as handing over the whole download, which may still be arriving.
      const whole = !download.hash.startsWith("u") && group.value === "all" && names.length === ticks.length;
      await submit(panel, problem, `${path}/assign`, whole ? { itemId } : { itemId, files: names }, "Book assigned.");
    }, { class: "main" });

    function update() {
      const names = group.value === "" ? [] : group.value === "all" ? groups.flatMap((entry) => entry.files)
        : groups[Number(group.value)].files;
      ticks = names.map((name) => h("input", { type: "checkbox", value: name, checked: true, onchange: check }));
      files.hidden = !names.length;
      files.replaceChildren(h("summary", {}, `Choose from ${count(names.length, "file")}`),
        h("ul", {}, names.map((name, i) => h("li", {}, h("label", { class: "check" }, ticks[i], h("span", {}, name))))));
      check();
    }

    function check() {
      importBook.disabled = !book.value || !ticked().length;
      problem.textContent = "";
    }

    book.addEventListener("change", check);
    group.addEventListener("change", update);
    update();
    content.replaceChildren(
      h("label", { class: "choice-field" }, "Wanted book", book),
      h("label", { class: "choice-field" }, "Files to import", group),
      files, problem, h("div", { class: "choice-footer" }, importBook));
  }

  const load = () => loadInto(content, notice("Reading download files…"), () => api("GET", `${path}/files`),
    ({ groups }) => show(groups), load);

  openDialog("Assign download", panel);
  if (books().length) return load();
  content.replaceChildren(empty(noBooks));
}
