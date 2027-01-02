import { h, button, api, toast, refresh, state, cover, place, seriesText, seriesInput, numberedTitle, joined, count, kindName, kindSwitch, mediaIcon, icon, openDialog, closeDialog } from "./ui.js";
import { norm } from "./ownership.js";
import { bookDetails, wholeSeries, addButton, owned } from "./books.js";

const tabs = { books: "All books", author: "Authors", series: "Series", narrator: "Narrators", genre: "Genres" };
const fields = {
  author: "Author", narrator: "Narrator", series: "Series", genre: "Genre",
  kind: "Kind", format: "Format", language: "Language", year: "Year",
};
const keys = Object.keys(fields);
const filterKeys = keys.filter(key => key !== "kind"); // that one has its own switch
const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }).compare;
const sortName = name => name.replace(/^(an?|the)\s+/i, "");
const fold = (value) => String(value).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const position = (book) => book.seriesNo ? Number(book.seriesNo) : Infinity;

function values(book, key) {
  const value = book[key + "s"] ?? book[key];
  return Array.isArray(value) ? value : value ? [String(value)] : [];
}

function display(key, value) {
  if (key === "kind") return kindName(value);
  return key === "format" ? value.toUpperCase() : value;
}

function setParam(params, key, value) {
  if (value) params.set(key, value);
  else params.delete(key);
}

function route(params, changes = {}) {
  const next = new URLSearchParams(params);
  for (const [key, value] of Object.entries(changes)) setParam(next, key, value);
  return next.size ? "#library?" + next : "#library";
}

function matches(book, params) {
  return keys.every(key => !params.get(key) || values(book, key).includes(params.get(key)));
}

function groups(books, key) {
  const result = new Map();
  for (const book of books) {
    for (const value of new Set(values(book, key))) {
      if (!result.has(value)) result.set(value, []);
      result.get(value).push(book);
    }
  }
  const name = value => key === "author" || key === "series" ? sortName(value) : value;
  return [...result].sort(([a], [b]) => compare(name(a), name(b)));
}

function filters(books, params, searchMatches) {
  const draft = new URLSearchParams(params);
  const apply = h("button", { type: "submit", class: "main" });
  const update = () => {
    apply.textContent = "Show " + count(books.filter(book => matches(book, draft) && searchMatches(book)).length);
  };
  const controls = filterKeys.map(key => {
    const choices = groups(books, key);
    if (key === "year") choices.reverse();
    const current = draft.get(key);
    if (current && !choices.some(([value]) => value === current)) choices.unshift([current, []]);
    const select = h("select", { disabled: !choices.length },
      h("option", { value: "" }, choices.length ? "Any" : "None available"),
      choices.map(([value, items]) => h("option", { value }, display(key, value) + " (" + items.length + ")")));
    select.value = current || "";
    select.onchange = () => {
      setParam(draft, key, select.value);
      update();
    };
    return h("label", {}, fields[key], select);
  });
  update();
  openDialog("Filters", h("form", { onsubmit(event) {
    event.preventDefault();
    if (params.get("series") !== draft.get("series")) draft.delete("sort");
    closeDialog();
    location.hash = route(draft);
  } }, h("div", { class: "lib-fields" }, controls),
  h("div", { class: "actions" }, button("Reset", () => {
    for (const label of controls) label.querySelector("select").value = "";
    for (const key of filterKeys) draft.delete(key);
    update();
  }), apply)));
}

function sortBooks(books, sort) {
  const order = {
    title: (a, b) => compare(sortName(a.title), sortName(b.title)),
    reverse: (a, b) => compare(sortName(b.title), sortName(a.title)),
    author: (a, b) => compare(sortName(a.authors[0]), sortName(b.authors[0])),
    recent: (a, b) => b.addedAt - a.addedAt,
    year: (a, b) => (b.year || 0) - (a.year || 0),
    series: (a, b) => position(a) - position(b),
  };
  return books.sort((a, b) => order[sort](a, b) || order.title(a, b));
}

function bookTile(book, list, series) {
  const author = book.authors.join(", ");
  const label = kindName(book.kind);
  const format = book.format?.toUpperCase();
  return h("button", { type: "button", class: "lib-tile", onclick: () => bookDetails(book),
    title: joined(book.title, author, seriesText(book), label, format) },
    cover(book, !list && place(book)),
    h("span", { class: "lib-copy" },
      h("span", { class: "lib-title" }, series ? numberedTitle(book) : book.title),
      h("span", { class: "lib-author" }, author)),
    list && h("span", { class: "lib-extra" }, joined(seriesText(book), book.year)),
    h("span", { class: "lib-kind" }, mediaIcon(book.kind), joined(label, format)));
}

function groupTile(key, name, items, params) {
  const sample = items.slice().sort((a, b) => Number(!!b.cover) - Number(!!a.cover)).slice(0, 3);
  return h("a", { class: "lib-tile", href: route(params, { tab: "", [key]: name, q: "", sort: "" }) },
    h("span", { class: "lib-stack", "aria-hidden": "true" }, sample.map((b) => cover(b))),
    h("span", { class: "lib-copy" }, h("span", { class: "lib-title" }, name),
      h("span", { class: "lib-author" }, count(items.length))));
}

async function missingBooks(example, members, kind) {
  const page = location.hash;
  const catalog = await api("GET", "/series?id=" + encodeURIComponent(example.seriesId));
  if (page !== location.hash || document.querySelector("dialog[open]")) return;
  if (!catalog.length) return toast("No series information found");
  const kinds = kind ? [kind] : [...new Set(members.map(item => item.kind))];
  const sources = new Set(members.map(m => m.kind + m.sourceId));
  const missing = [];
  for (const book of sortBooks(catalog, "series")) {
    for (const format of kinds) {
      const item = owned(format, book);
      if (item?.status === "have" || sources.has(format + book.sourceId)) continue;
      const status = h("div", { class: "soft" }, kindName(format) + (item ? " · On your list" : " missing"));
      const action = item ? button("Details", () => bookDetails(item)) : addButton(format, book, () => {
        status.textContent = kindName(format) + " · On your list";
      });
      missing.push(h("li", {}, cover(book), h("div", { class: "grow" },
        h("strong", {}, numberedTitle(book)), status), h("div", { class: "actions" }, action)));
    }
  }
  openDialog(example.series, missing.length ? h("ul", { class: "rows" }, missing)
    : h("p", { class: "soft" }, "You have every book in this series."),
    h("p", {}, button("Whole series", () => wholeSeries(example))));
}

function mergeSeries(from) {
  const books = state.items.filter(book => book.series === from);
  const elsewhere = books.filter(book => book.status !== "have").length;
  const plain = name => norm(sortName(name));
  const alike = state.items.find(book => book.series && book.series !== from && plain(book.series) === plain(from));
  const save = h("button", { class: "main" }, "Merge");
  const [input, names] = seriesInput({ required: true, value: alike?.series ?? "" }, from);
  const form = h("form", { class: "editor", onsubmit: async event => {
    event.preventDefault();
    const into = input.value.trim();
    save.disabled = true;
    try {
      const { moved } = await api("POST", "/series/merge", { from, into });
      if (form.isConnected) closeDialog();
      await refresh(false);
      const params = new URLSearchParams(location.hash.split("?")[1]);
      if (params.get("series") === from) location.hash = route(params, { series: into });
      toast("Moved " + count(moved) + " to " + into);
    } catch (e) { toast(e.message); }
    save.disabled = false;
  } },
    h("p", {}, "Moves " + count(books.length) + " out of " + from + " and keeps the numbering."
      + (elsewhere ? " That includes " + elsewhere + " not in your library yet." : "")),
    h("label", {}, "Move to", input, names),
    h("p", { class: "soft" }, "Choose another series, or type a new name to rename this one. Your files and folder names stay the same."),
    h("div", { class: "actions" }, button("Cancel", closeDialog), save));
  openDialog("Merge series", form);
  input.focus();
}

/** Draws the first items, then more whenever the end comes near, so a big library opens quickly. */
function asYouScroll(items, draw, box) {
  const end = h("div", {});
  let drawn = 0;
  const more = () => {
    end.before(...items.slice(drawn, drawn += 120).map(draw));
    if (drawn >= items.length) end.remove();
  };
  box.append(end);
  more();
  const watcher = new IntersectionObserver(([seen]) => {
    if (!seen.isIntersecting) return;
    more();
    // Looks again, in case the end is still near.
    watcher.unobserve(end);
    if (end.isConnected) watcher.observe(end);
  }, { rootMargin: "1500px" });
  if (end.parentNode) watcher.observe(end);
  return box;
}

export function library() {
  const books = state.items.filter(item => item.status === "have");
  const params = new URLSearchParams(location.hash.split("?")[1]);
  if (!["audiobook", "ebook"].includes(params.get("kind"))) params.delete("kind");
  const tab = Object.hasOwn(tabs, params.get("tab")) ? params.get("tab") : "books";
  const grouped = tab !== "books";
  const list = params.get("view") === "list";
  const series = !grouped && params.get("series");
  const kind = params.get("kind") || "";
  const active = filterKeys.filter(key => params.get(key));
  const header = h("div", { class: "bar lib-header" },
    h("h1", {}, "Library", h("span", {}, count(books.length))),
    button([icon("refresh"), "Check folders"], async () => {
      await api("POST", "/scan");
      await refresh();
      toast("Library checked");
    }));
  if (!books.length) return [header, h("div", { class: "empty" },
    "No books in the library yet. ", h("a", { href: "#add" }, "Add a book"))];

  const categories = h("div", { class: "lib-tabs", role: "navigation", "aria-label": "Browse library" },
    Object.entries(tabs).map(([key, name]) => h("a", {
      href: route(params, { tab: key === "books" ? "" : key, sort: "", q: "" }),
      ...(tab === key && { "aria-current": "page" }),
    }, name)));
  const options = grouped ? { name: "Name", most: "Most books" } : {
    ...(series && { series: "Series order" }),
    title: "Title", reverse: "Title Z–A", author: "Author", recent: "Recently added", year: "Year",
  };
  const sort = Object.hasOwn(options, params.get("sort")) ? params.get("sort") : Object.keys(options)[0];
  const select = h("select", { "aria-label": "Sort by", onchange: () => {
    location.hash = route(params, { sort: select.value });
  } }, Object.entries(options).map(([value, name]) => h("option", { value, selected: value === sort }, name)));
  const input = h("input", { type: "search", value: params.get("q") || "",
    "aria-label": "Search library", placeholder: grouped ? "Search " + tabs[tab].toLowerCase() : "Search library" });
  const toolbar = h("div", { class: "lib-tools" },
    kindSwitch(kind, value => { location.hash = route(params, { kind: value }); }),
    h("label", { class: "lib-search" }, icon("search"), input),
    button([icon("filter"), "Filters", active.length ? " (" + active.length + ")" : ""],
      () => filters(books.filter(book => !kind || book.kind === kind), params, searchMatches), { "aria-haspopup": "dialog" }),
    h("label", { class: "lib-sort" }, icon("sort"), select),
    h("div", { class: "lib-view" }, ["grid", "list"].map(view => {
      const name = view === "grid" ? "Grid view" : "List view";
      return h("button", { type: "button", title: name, "aria-label": name,
        "aria-pressed": String(list === (view === "list")),
        onclick: () => { location.hash = route(params, { view }); } }, icon(view));
    })));
  const chips = h("div", { class: "lib-chips" });
  const results = h("div", { class: "lib-results" });
  const status = h("span", { class: "lib-status", role: "status" });
  const filtered = books.filter(book => matches(book, params));
  const members = series ? books.filter(book => book.series === series) : [];
  const example = members.find(book => book.seriesId && book.kind === params.get("kind"))
    || members.find(book => book.seriesId);
  const kinds = kind ? kindName(kind).toLowerCase() + "s" : "books";
  const none = grouped ? "No " + tabs[tab].toLowerCase() + " for your " + kinds : "No " + kinds + " yet";
  const reset = route(params, { ...Object.fromEntries(keys.map(key => [key, ""])), q: "", sort: "" });

  const tilesByBook = new Map();
  if (!grouped) sortBooks(filtered, sort);
  let terms;
  function contains(text) {
    const normalized = fold(text);
    return terms.every(word => normalized.includes(word));
  }

  function searchMatches(book) {
    if (!input.value.trim()) return true;
    if (grouped) return values(book, tab).some(contains);
    return contains([book.title, book.subtitle, ...keys.flatMap(key => values(book, key))].join(" "));
  }

  function render() {
    terms = fold(input.value.trim()).split(/\s+/);
    let found, tile;
    if (grouped) {
      const entries = groups(filtered, tab).filter(([name]) => contains(name));
      if (sort === "most") entries.sort((a, b) => b[1].length - a[1].length);
      found = entries;
      tile = ([name, items]) => groupTile(tab, name, items, params);
    } else {
      found = filtered.filter(searchMatches);
      tile = book => {
        if (!tilesByBook.has(book)) tilesByBook.set(book, bookTile(book, list, series));
        return tilesByBook.get(book);
      };
    }
    const restricted = active.length || input.value;
    status.textContent = grouped ? found.length + " " + (found.length === 1 ? fields[tab] : tabs[tab]).toLowerCase()
      : count(found.length);
    chips.replaceChildren();
    if (restricted || grouped || kind) chips.append(status);
    for (const key of active) {
      const value = display(key, params.get(key));
      chips.append(h("a", { href: route(params, { [key]: "" }), "aria-label": "Remove " + fields[key] + " filter " + value },
        fields[key] + " · " + value, icon("close")));
    }
    if (restricted) chips.append(h("a", { class: "lib-clear", href: reset }, "Clear all"));
    if (example) chips.append(button("Show missing books", () => missingBooks(example, members, params.get("kind"))));
    if (members.length) chips.append(button("Merge series", () => mergeSeries(series)));
    results.replaceChildren(found.length ? asYouScroll(found, tile, h("div", { class: list ? "lib-list" : "lib-grid" }))
      : h("div", { class: "empty" }, restricted ? "No matches. " : none + ". ",
        h("a", { href: restricted ? reset : "#library" }, restricted ? "Clear all" : "View all books")));
  }

  // Keep the input focused and make Back undo a search in one step.
  let editing = false;
  input.onblur = () => { editing = false; };
  input.oninput = () => {
    setParam(params, "q", input.value);
    const url = route(params);
    if (editing) history.replaceState(history.state, "", url);
    else history.pushState(history.state, "", url);
    editing = true;
    render();
  };
  render();
  return [header, categories, toolbar, chips, results];
}
