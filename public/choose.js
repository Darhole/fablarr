import {
  h, button, api, toast, refresh, state, cover, line, seriesText,
  kindName, size, runtime, openDialog, closeDialog,
} from "./ui.js";

const verdicts = { match: "Match", unsure: "Needs a closer look", no: "Doesn’t match" };
const isOpen = (panel) => Boolean(panel.closest("dialog")?.open);
const notice = (text, className = "soft") => h("p", { class: className, role: "status" }, text);
const empty = (text) => notice(text, "empty");
const errorText = (error) => error.message || "Something went wrong.";

function bookHeading(book) {
  return h("div", { class: "choice-heading" },
    cover(book),
    h("div", { class: "grow" }, h("h2", {}, book.title),
      line(book.authors.join(", "), seriesText(book), kindName(book.kind)),
      book.wantNarrator && line(`Required narrator: ${book.wantNarrator}`)));
}

function onFailure(panel, message, retry) {
  panel.replaceChildren(notice(errorText(message), "warn"), button("Try again", retry));
}

async function submit(panel, problem, path, data, success) {
  problem.textContent = "";
  try {
    await api("POST", path, data);
  } catch (error) {
    if (isOpen(panel)) problem.textContent = errorText(error);
    return;
  }
  if (isOpen(panel)) closeDialog();
  toast(success);
  try {
    await refresh();
  } catch (error) {
    toast(`${success} ${errorText(error)}`);
  }
}

export function choose(item) {
  const path = `/items/${item.id}`;
  const content = h("div", { class: "choice-content" });
  const problem = h("p", { class: "warn choice-problem", role: "alert" });
  const toolbar = h("div", { class: "choice-toolbar" });
  const panel = h("div", { class: "choice-panel" }, bookHeading(item), toolbar, problem, content);
  const preferred = item.kind === "audiobook" ? "m4b" : "epub";
  let busy = false;
  let searchAgain = false;
  const search = button("Search", () => load(false));

  function updateToolbar() {
    search.textContent = searchAgain ? "Search again" : "Search";
    if (state.locked) toolbar.replaceChildren(notice("Searching and downloading are locked."));
    else toolbar.replaceChildren(line(searchAgain ? "Results from your last search" : "Find a version to download"), search);
  }

  async function grab(release) {
    if (busy || !isOpen(panel)) return;
    if (state.locked) {
      updateToolbar();
      problem.textContent = "Downloading is locked.";
      return;
    }
    busy = true;
    try {
      await submit(panel, problem, `/releases/${release.id}/grab`, undefined, `Downloading ${item.title}.`);
    } finally {
      busy = false;
    }
  }

  function show(releases) {
    if (!releases.length) {
      content.replaceChildren(empty("No versions found."));
      return;
    }
    const sorted = [...releases].sort((a, b) => b.seeders - a.seeders);
    const seeded = sorted.filter((release) => release.seeders > 0);
    const preferredMatch = seeded.find((release) =>
      release.verdict === "match" && release.format?.toLowerCase() === preferred);
    // The matcher may flag a release solely because it uses a fallback format.
    const recommended = preferredMatch ?? seeded.find((release) =>
      release.verdict === "match" || (release.verdict === "unsure" && release.format &&
        release.reasons?.length === 1 && release.reasons[0] === `Only ${release.format.toUpperCase()}`));
    const row = (release) => h("li", { class: "choice-row" },
      h("div", { class: "grow" },
        h("div", { class: "choice-verdict" }, verdicts[release.verdict],
          release === recommended && h("span", { class: "choice-recommended" }, "Recommended")),
        h("strong", {}, release.title),
        line(release.format?.toUpperCase() || "Unknown format", release.site,
          release.size > 0 && size(release.size), `${release.seeders} ${release.seeders === 1 ? "seeder" : "seeders"}`),
        h("p", { class: release.verdict === "match" ? "soft" : "warn" },
          release.reasons?.length ? release.reasons.join(" · ") : "The title and author match this book.")),
      button("Download", () => grab(release), {
        class: release === recommended ? "main" : "",
        disabled: state.locked,
        "aria-label": `Download ${release.title}`,
      }));

    const groups = ["match", "unsure", "no"].map((verdict) => {
      const entries = sorted.filter((release) => release.verdict === verdict);
      if (!entries.length) return null;
      if (entries.includes(recommended)) {
        entries.splice(entries.indexOf(recommended), 1);
        entries.unshift(recommended);
      }
      const list = h("ul", { class: "rows choice-rows" }, entries.map(row));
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
    content.replaceChildren(notice(saved ? "Loading saved versions…" : "Searching for versions…"));
    try {
      const releases = saved ? await api("GET", `${path}/releases`) : await api("POST", `${path}/search`);
      if (isOpen(panel)) {
        searchAgain = true;
        updateToolbar();
        show(releases);
      }
      if (!saved) await refresh().catch(() => {});
    } catch (error) {
      if (isOpen(panel)) onFailure(content, error, () => load(saved));
    } finally {
      busy = false;
    }
  }

  const current = state.items.find((book) => book.id === item.id) ?? item;
  const saved = current.choices > 0 || current.lastSearch != null;
  searchAgain = saved;
  updateToolbar();
  openDialog("Choose a version", panel);
  if (saved || !state.locked) return load(saved);
  content.replaceChildren(empty("No saved versions."));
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
    try {
      await submit(panel, problem, `${path}/edition`, { book }, "Edition updated.");
    } finally {
      saving = false;
    }
  }

  function row(book) {
    const narrators = book.narrators ?? [];
    const selected = book.sourceId === item.sourceId && Boolean(item.wantNarrator) &&
      narrators[0] === item.wantNarrator;
    return h("li", { class: "choice-row choice-edition" }, cover(book),
      h("div", { class: "grow" },
        h("strong", {}, book.title),
        book.subtitle && line(book.subtitle),
        line(book.authors.join(", "), seriesText(book)),
        line(narrators.length ? `Read by ${narrators.join(", ")}` : "Narrator unavailable"),
        line(book.runtimeMin > 0 && runtime(book.runtimeMin), book.language, book.publisher, book.year),
        book.description && h("details", {}, h("summary", {}, "Description"), h("p", {}, book.description)),
        book.genres?.length > 0 && line(book.genres.join(", "))),
      selected ? h("span", { class: "choice-recommended" }, "Current edition")
        : button("Use edition", () => save(book), {
          disabled: !narrators.length,
          "aria-label": `Use ${book.title}${narrators.length ? `, read by ${narrators.join(", ")}` : ""}`,
        }));
  }

  async function load() {
    content.replaceChildren(notice("Looking up editions…"));
    try {
      const books = await api("GET", `${path}/editions`);
      if (!isOpen(panel)) return;
      content.replaceChildren(books.length ? h("ul", { class: "rows choice-rows" }, books.map(row))
        : empty("No other editions found."));
    } catch (error) {
      if (isOpen(panel)) onFailure(content, error, load);
    }
  }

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
        [item.title, item.authors.join(", "), seriesText(item)].filter(Boolean).join(" · "))));
    book.value = String(options.find((item) => item.id === download.itemId)?.id ?? (options.length === 1 ? options[0].id : ""));
    const group = h("select", {},
      h("option", { value: "", disabled: true }, "Choose files"),
      !alreadyImported && h("option", { value: "all" }, groups.length > 1 ? "All files, as one book" : "All files"),
      groups.map((entry, index) => h("option", { value: String(index) },
        [entry.name, entry.format?.toUpperCase(), entry.size > 0 && size(entry.size)].filter(Boolean).join(" · "))));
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
      const whole = group.value === "all" && names.length === ticks.length;
      await submit(panel, problem, `${path}/assign`, whole ? { itemId } : { itemId, files: names }, "Book assigned.");
    }, { class: "main" });

    function update() {
      const names = group.value === "" ? [] : group.value === "all" ? groups.flatMap((entry) => entry.files)
        : groups[Number(group.value)].files;
      ticks = names.map((name) => h("input", { type: "checkbox", value: name, checked: true, onchange: check }));
      files.hidden = !names.length;
      files.replaceChildren(h("summary", {}, `Choose from ${names.length} ${names.length === 1 ? "file" : "files"}`),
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

  async function load() {
    content.replaceChildren(notice("Reading download files…"));
    try {
      const { groups } = await api("GET", `${path}/files`);
      if (isOpen(panel)) show(groups);
    } catch (error) {
      if (isOpen(panel)) onFailure(content, error, load);
    }
  }

  openDialog("Assign download", panel);
  if (books().length) return load();
  content.replaceChildren(empty(noBooks));
}
