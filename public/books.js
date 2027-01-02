import { $, h, button, api, toast, refresh, state, cover, line, joined, rows, seriesText, seriesPlace, seriesInput, numberedTitle, count, kindName, kindSwitch,
  mediaIcon, size, runtime, icon, loadInto, openDialog, closeDialog } from "./ui.js";
import { choose, editions, matchBook } from "./choose.js";
import { ownership } from "./ownership.js";

let indexed, find;
export function owned(kind, book) {
  if (indexed !== state.items) {
    indexed = state.items;
    find = ownership(indexed);
  }
  return find(kind, book);
}
const labels = { have: "In library", wanted: "Wanted", attention: "Needs review", downloading: "Downloading" };

export function historyList(events) {
  return events.length ? h("ul", { class: "history" }, events.map(e => h("li", {}, h("span", {}, e.text),
    h("time", { class: "soft" }, new Date(e.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })))))
    : line("No history yet");
}

export function addButton(kind, b, onAdded) {
  const item = owned(kind, b);
  if (item) return button([icon("check"), kindName(kind) + (item.status === "have" ? " in library" : " on list")],
    () => bookDetails(item), { class: "plain" });
  const add = button([mediaIcon(kind), "Add " + kind], async () => {
    await api("POST", "/items", { kind, book: b });
    await refresh(false);
    add.replaceWith(addButton(kind, b));
    onAdded?.();
    toast("Added " + b.title);
  });
  return add;
}

export function wholeSeries(b) {
  const list = h("div", { class: "series-list" });
  openDialog(b.series || "Whole series", list);
  return loadInto(list, line("Finding books…"), () => api("GET", "/series?id=" + encodeURIComponent(b.seriesId)),
    books => pickBooks(list, books, b.kind), () => wholeSeries(b));
}

function pickBooks(list, books, firstKind = "audiobook") {
  if (!books.length) return list.replaceChildren(line("No books found in this series"));
  const kind = h("select", { "aria-label": "Book type", onchange: fill },
    h("option", { value: "audiobook" }, "Audiobooks"), h("option", { value: "ebook" }, "Ebooks"));
  kind.value = firstKind;
  const choices = h("div");
  let boxes;
  const selected = () => boxes.filter(({ input }) => input.checked);
  const update = () => {
    save.disabled = !selected().length;
    save.textContent = "Add selected (" + selected().length + ")";
  };
  function fill() {
    boxes = books.map(book => {
      const item = owned(kind.value, book);
      const input = h("input", { type: "checkbox", checked: !item, disabled: !!item, onchange: update });
      return { book, input, row: h("label", { class: "check" }, input,
        h("span", {}, numberedTitle(book), item && line(labels[item.status]))) };
    });
    choices.replaceChildren(...boxes.map(x => x.row));
    update();
  }
  const save = button("", async () => {
    const format = kind.value;
    kind.disabled = true;
    let added = 0;
    try {
      for (const { book } of selected()) {
        await api("POST", "/items", { kind: format, book });
        added++;
      }
      if (list.isConnected) closeDialog();
      toast("Added " + count(added));
    } finally {
      kind.disabled = false;
      await refresh();
      fill();
    }
  }, { class: "main" });
  fill();
  list.replaceChildren(kind, choices, h("div", { class: "actions" }, save));
}

let query = "", found, searching = false, error = "";
let addKind = "";
export function add() {
  const input = h("input", { type: "search", value: query, required: true, maxLength: 200,
    "aria-label": "Find a book", placeholder: "Title, author or series", oninput: () => { query = input.value; } });
  const search = h("button", { class: "main", disabled: searching }, icon("search"), "Find");
  const results = h("div", { id: "results" });
  function fill() {
    if (searching) return results.replaceChildren(line("Looking for books…"));
    if (error) return results.replaceChildren(h("p", { class: "warn" }, error));
    if (!found?.length) return results.replaceChildren(h("div", { class: "empty" }, icon("book"),
      h("h2", {}, found ? "No books found" : "Find your next book"),
      found ? "Try a different title or author." : "Add an audiobook, an ebook or a whole series to Wanted."));
    const shown = found.filter(b => !addKind || b.kinds.includes(addKind) || owned(addKind, b));
    if (!shown.length) return results.replaceChildren(line("No " + kindName(addKind).toLowerCase() + "s in these results. All has " + found.length + "."));
    results.replaceChildren(rows(shown, b => h("li", {}, cover(b),
      h("div", { class: "grow" }, h("strong", {}, b.title), line(b.authors.join(", "), b.year),
        line(seriesPlace(b), addKind !== "ebook" && b.narrators.length > 0 && "Read by " + b.narrators.slice(0, 2).join(", ")),
        b.description && h("details", {}, h("summary", {}, "Description"), h("p", {}, b.description))),
      h("div", { class: "actions" }, addKind !== "ebook" && addButton("audiobook", b), addKind !== "audiobook" && addButton("ebook", b),
        b.seriesId && button("Whole series", () => wholeSeries(b))))));
  }
  fill();
  return [h("h1", {}, "Add a book"), h("form", { class: "find", onsubmit: async e => {
    e.preventDefault();
    if (!query.trim() || searching) return;
    searching = search.disabled = true;
    error = "";
    fill();
    try { found = await api("GET", "/find?q=" + encodeURIComponent(query.trim())); }
    catch (e) { error = e.message; }
    searching = search.disabled = false;
    if (results.isConnected) fill();
    else if ($("results")) $("page").replaceChildren(...add());
  } }, input, search), kindSwitch(addKind, value => { addKind = value; fill(); }), results];
}

function edit(item, narrator = false) {
  const form = h("form", { class: "editor" });
  const field = (name, label, value, required = false) => form.append(h("label", {}, label,
    h("input", { name, value: value ?? "", type: "text", required, maxLength: name === "seriesNo" ? 10 : 200 })));
  if (narrator) {
    form.append(line("Match only versions that name this narrator. Leave blank for any narrator."));
    field("narrator", "Narrator", item.wantNarrator);
  } else {
    if (item.status === "have") form.append(line("Your files and folder names stay the same. If this is the wrong book, use Match book instead."));
    field("title", "Title", item.title, true);
    field("author", "Author", item.authors[0], true);
    form.append(h("label", {}, "Series", seriesInput({ name: "series", value: item.series ?? "" })));
    field("seriesNo", "Book number", item.seriesNo);
  }
  const save = h("button", { class: "main" }, "Save changes");
  form.append(h("div", { class: "actions" }, save));
  form.onsubmit = async event => {
    event.preventDefault();
    save.disabled = true;
    try {
      await api("POST", "/items/" + item.id + (narrator ? "/narrator" : "/details"), Object.fromEntries(new FormData(form)));
      if (form.isConnected) closeDialog();
      await refresh();
      toast("Changes saved");
    } catch (e) { toast(e.message); }
    save.disabled = false;
  };
  openDialog(narrator ? "Required narrator" : "Edit book details", form);
}

function remove(item) {
  openDialog("Remove from Wanted?", h("p", {}, item.title + " will leave the list. Files and downloads stay where they are."),
    h("div", { class: "actions" }, button("Cancel", closeDialog), button("Remove", async () => {
      await api("DELETE", "/items/" + item.id);
      closeDialog();
      await refresh();
      toast("Removed " + item.title);
    }, { class: "main" })));
}

const editable = item => ["wanted", "attention"].includes(item.status);
const versionButton = item => button(item.choices || item.lastSearch > 0 ? "Choose version" : "Find versions", () => choose(item),
  { class: "main", disabled: state.locked && !item.choices && !(item.lastSearch > 0) });

export function wantedRow(item) {
  return h("li", {}, cover(item),
    h("div", { class: "grow" }, button(item.title, () => bookDetails(item), { class: "title-link" }),
      line(item.authors.join(", "), seriesText(item)), line(kindName(item.kind), labels[item.status],
        item.wantNarrator && "Read by " + item.wantNarrator),
      item.note && h("div", { class: "warn" }, item.note)),
    h("div", { class: "actions" },
      editable(item) && versionButton(item),
      item.status === "wanted" && !state.locked && (!item.choices || location.hash.startsWith("#wanted")) && button("Get best match", async () => {
        const { grabbed } = await api("POST", "/items/" + item.id + "/auto");
        await refresh();
        toast(grabbed ? "Downloading " + item.title : "No clear match found");
      }),
      editable(item) && item.kind === "audiobook" && button("Editions", () => editions(item)),
      button("Details", () => bookDetails(item))));
}

function libraryLinks(key, names) {
  return names.flatMap((name, i) => [i ? ", " : "", h("a", {
    href: "#library?" + new URLSearchParams({ [key]: name }), onclick: closeDialog,
  }, name)]);
}

export function bookDetails(item) {
  const content = h("div");
  openDialog("Book details", content);
  return loadInto(content, line("Loading book details…"), () => api("GET", "/items/" + item.id),
    b => content.replaceChildren(...details(b)), () => bookDetails(item));
}

async function deleteFiles(b) {
  const url = "/items/" + b.id + "/delete-files";
  const { token, dir, count, size: bytes } = await api("POST", url);
  async function move(wanted) {
    await api("POST", url, { token, wanted });
    closeDialog();
    await refresh();
    toast("Moved to the recycle bin");
  }
  openDialog("Delete files for " + b.title + "?", h("p", {}, dir), line(count + " files", bytes ? size(bytes) : "0 bytes"),
    h("p", {}, "The whole folder moves to the recycle bin. Your download isn't touched. If the two are hard linked, no space is freed until the download is gone too."),
    line("Returning to Wanted pauses automatic search until you search by hand."),
    h("div", { class: "actions" }, button("Cancel", closeDialog), button("Recycle and return to Wanted", () => move(true)),
      button("Recycle and leave the list", () => move(false))));
}

function details(b) {
  const info = [
    ["Series", b.series && [...libraryLinks("series", [b.series]), b.seriesNo ? " #" + b.seriesNo : ""]],
    ["Narrated by", b.narrators.length > 0 && libraryLinks("narrator", b.narrators)],
    ["Required narrator", b.wantNarrator && libraryLinks("narrator", [b.wantNarrator])],
    ["Length", runtime(b.runtimeMin)], ["Publisher", joined(b.publisher, b.year)],
    ["Language", b.language], ["Genres", b.genres.length > 0 && libraryLinks("genre", b.genres)],
    ["File", joined(b.format?.toUpperCase(), b.size && size(b.size))],
  ];
  return [
    h("div", { class: "profile" }, cover(b), h("div", { class: "grow" },
      h("div", { class: "eyebrow" }, mediaIcon(b.kind), kindName(b.kind), " · ", labels[b.status]),
      h("h3", {}, b.title), b.subtitle && line(b.subtitle), libraryLinks("author", b.authors),
      h("dl", {}, info.filter(([, value]) => value).flatMap(([key, value]) => [h("dt", {}, key), h("dd", {}, value)])))),
    b.note ? h("p", { class: "warn" }, b.note) : "",
    b.description ? h("p", { class: "description" }, b.description) : "",
    b.path ? h("div", { class: "path" }, b.path) : "",
    h("div", { class: "actions book-actions" }, b.seriesId && button("Whole series", () => wholeSeries(b)),
      b.status === "have" && b.path && [button("Match book", () => matchBook(b)), button("Edit details", () => edit(b))],
      b.upgrade && button("Look for an upgrade", async () => {
        const { grabbed } = await api("POST", "/items/" + b.id + "/upgrade");
        await refresh(false);
        toast(grabbed ? "Downloading an upgrade" : "No clear upgrade found or one already in progress");
      }, { disabled: state.locked }),
      b.status === "have" && b.deleteBooks && button("Delete files", () => deleteFiles(b)),
      editable(b) && versionButton(b),
      editable(b) && b.kind === "audiobook" && [button("Editions", () => editions(b)), button("Narrator", () => edit(b, true))],
      editable(b) && button("Edit details", () => edit(b)),
      b.status !== "have" && button("Remove", () => remove(b), { class: "plain" })),
    h("h3", {}, "History"), historyList(b.history)];
}
