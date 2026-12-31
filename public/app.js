// The page. Text always goes in with textContent, so titles can't inject anything.
const $ = (id) => document.getElementById(id);
let state = null; // set by the first refresh, which also draws the page
let found = null; // last results on the Add page
let query = "";

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k in el) el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

async function api(method, path, data) {
  const res = await fetch(`/api${path}`, method === "GET" ? {} : {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(data ?? {}),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error);
  return body;
}

let toastTimer;
function toast(text) {
  $("toast").textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").textContent = ""), 5000);
}

/** A button that shows it's busy and reports what went wrong. */
function button(label, action, props = {}) {
  const el = h("button", { type: "button", ...props, onclick: async () => {
    el.disabled = true;
    try { await action(); } catch (e) { toast(e.message); }
    el.disabled = false;
  } }, label);
  return el;
}

const size = (n) => (n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);
const kindName = (k) => (k === "audiobook" ? "Audiobook" : "Ebook");
const same = (s) => s.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const owned = (kind, b) => state.items.find((i) => i.kind === kind && same(i.title) === same(b.title) && same(i.authors[0]) === same(b.authors[0]));
const cover = (b) => (b.cover ? h("img", { class: "cover", src: b.cover, alt: "", loading: "lazy" }) : h("div", { class: "cover", "aria-hidden": "true" }, b.title));
const seriesText = (b) => (b.series ? `${b.series}${b.seriesNo ? ` #${b.seriesNo}` : ""}` : null);
const line = (...parts) => h("div", { class: "soft" }, parts.filter(Boolean).join(" · "));

async function refresh(redraw = true) {
  state = await api("GET", "/state");
  const wanted = state.items.filter((i) => i.status !== "have").length;
  const attention = state.downloads.filter((d) => ["attention", "unmatched"].includes(d.status)).length;
  $("wanted-count").textContent = wanted || "";
  $("activity-count").textContent = attention || "";
  $("problems").replaceChildren(...(state.locked ? [h("p", {}, "Searching and downloading are locked. Nothing can reach a tracker.")] : []), ...Object.entries(state.problems).filter(([, p]) => p)
    .map(([name, p]) => h("p", {}, `${{ prowlarr: "Prowlarr", qbittorrent: "qBittorrent", hardcover: "Hardcover" }[name]}: ${p}`)));
  if (redraw) draw();
}

const LABEL = { wanted: "Wanted", downloading: "Downloading", attention: "Needs you" };

const pages = {
  library() {
    const have = state.items.filter((i) => i.status === "have")
      .sort((a, b) => a.authors[0].localeCompare(b.authors[0]) || (a.series ?? "").localeCompare(b.series ?? "") || parseFloat(a.seriesNo ?? 0) - parseFloat(b.seriesNo ?? 0) || a.title.localeCompare(b.title));
    return [
      h("div", { class: "bar" }, h("h1", {}, "Library"), button("Check folders", async () => { await api("POST", "/scan"); await refresh(); toast("Library checked"); })),
      have.length ? h("div", { class: "grid" }, have.map((b) => h("article", {}, cover(b), h("h3", {}, b.title), line(b.authors[0]), line(seriesText(b), kindName(b.kind)))))
        : h("div", { class: "empty" }, "No books in the library yet. ", h("a", { href: "#add" }, "Add one")),
    ];
  },

  add() {
    const input = h("input", { type: "search", value: query, placeholder: "Title, author or series", "aria-label": "Find a book" });
    const form = h("form", { class: "find", onsubmit: async (e) => {
      e.preventDefault();
      query = input.value.trim();
      if (!query) return;
      results.replaceChildren(h("p", { class: "soft" }, "Looking…"));
      try { found = await api("GET", `/find?q=${encodeURIComponent(query)}`); } catch (err) { found = null; toast(err.message); }
      results.replaceChildren(...bookList(found));
    } }, input, h("button", { class: "main" }, "Find"));
    const results = h("div", {}, ...bookList(found));
    return [h("div", { class: "bar" }, h("h1", {}, "Add a book")), form, results];
  },

  wanted() {
    const list = state.items.filter((i) => i.status !== "have");
    return [
      h("div", { class: "bar" }, h("h1", {}, "Wanted")),
      list.length ? h("ul", { class: "rows" }, list.map((i) => h("li", {}, cover(i),
        h("div", { class: "grow" }, h("strong", {}, i.title), line(i.authors.join(", "), seriesText(i)), line(kindName(i.kind), LABEL[i.status], i.wantNarrator && `read by ${i.wantNarrator}`),
          i.note && h("div", { class: "warn" }, i.note)),
        h("div", { class: "actions" },
          !state.locked && i.status === "wanted" && button("Get best match", async () => {
            const { grabbed } = await api("POST", `/items/${i.id}/auto`);
            await refresh();
            toast(grabbed ? `Downloading ${i.title}` : "No clear match. Choose one yourself, or wait");
          }, { class: "main" }),
          !state.locked && i.status !== "downloading" && button("Choose", () => choose(i)),
          i.kind === "audiobook" && i.status === "wanted" && button("Narrator", () => narrator(i)),
          button("Remove", async () => { await api("DELETE", `/items/${i.id}`); await refresh(); toast(`Took ${i.title} off the list`); }),
        ))))
        : h("div", { class: "empty" }, "Nothing on the list. ", h("a", { href: "#add" }, "Add a book")),
    ];
  },

  activity() {
    const list = state.downloads.filter((d) => ["downloading", "attention", "unmatched"].includes(d.status));
    return [
      h("div", { class: "bar" }, h("h1", {}, "Activity")),
      list.length ? h("ul", { class: "rows" }, list.map((d) => {
        const options = state.items.filter((i) => i.kind === d.kind && i.status !== "have");
        const select = h("select", { "aria-label": "Which book is this?" }, options.map((i) => h("option", { value: i.id, selected: i.id === d.itemId }, i.title)));
        return h("li", {}, h("div", { class: "grow" }, h("strong", {}, d.name),
          line(kindName(d.kind), d.status === "unmatched" ? "Not matched to a wanted book" : d.status === "attention" ? "Needs you" : `${Math.floor(d.progress * 100)}%`),
          d.note && h("div", { class: "warn" }, d.note),
          d.status === "downloading" && h("progress", { value: d.progress, "aria-label": "Progress" })),
        h("div", { class: "actions" },
          d.status !== "downloading" && options.length > 0 && [select, button("It's this book", async () => { await api("POST", `/downloads/${d.hash}/assign`, { itemId: Number(select.value) }); await refresh(); }, { class: "main" })],
          button("Ignore", async () => { await api("POST", `/downloads/${d.hash}/ignore`); await refresh(); toast("Ignored. It keeps seeding in qBittorrent"); })));
      })) : h("div", { class: "empty" }, "Nothing downloading"),
      h("h2", {}, "History"),
      state.history.length ? h("ul", { class: "rows" }, state.history.map((e) => h("li", {}, h("span", { class: "grow" }, e.text), h("span", { class: "soft num" }, new Date(e.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })))))
        : h("p", { class: "soft" }, "Nothing yet"),
    ];
  },

  settings() {
    const s = state.settings;
    const sites = h("div", {}, h("p", { class: "soft" }, "Asking Prowlarr…"));
    const auto = h("input", { type: "checkbox", checked: s.autoSearch, disabled: state.locked });
    const words = h("input", { type: "text", value: s.ignoreWords.join(", "), size: 50, id: "ignore" });
    let boxes = null;
    api("GET", "/sites").then((list) => {
      boxes = list.map((x) => ({ id: x.id, el: h("input", { type: "checkbox", checked: s.siteIds.includes(x.id) }), x }));
      sites.replaceChildren(...boxes.map(({ el, x }) => h("label", { class: "check" }, el, h("span", {}, x.name, x.enabled ? "" : " (turned off in Prowlarr)"))));
      if (!boxes.length) sites.replaceChildren(h("p", { class: "soft" }, "Prowlarr has no torrent sites yet"));
    }).catch((e) => sites.replaceChildren(h("p", { class: "warn" }, e.message)));
    return [
      h("div", { class: "bar" }, h("h1", {}, "Settings")),
      h("h2", {}, "Sites to search"), h("p", { class: "soft" }, "This app only searches the Prowlarr sites you tick here."), sites,
      h("h2", {}, "Searching"),
      h("label", { class: "check" }, auto, h("span", {}, "Search for wanted books automatically", h("div", { class: "soft" }, "Each book is searched for once a day. Clear matches download by themselves: M4B or EPUB, then the most seeders."))),
      h("h2", {}, h("label", { for: "ignore" }, "Words to ignore in release titles")), words,
      h("p", {}, button("Save", async () => {
        await api("POST", "/settings", {
          autoSearch: auto.checked,
          siteIds: boxes ? boxes.filter((b) => b.el.checked).map((b) => b.id) : s.siteIds,
          ignoreWords: words.value.split(",").map((w) => w.trim()).filter(Boolean),
        });
        await refresh(false);
        toast("Saved");
      }, { class: "main" })),
    ];
  },
};

function addButton(kind, b) {
  const have = owned(kind, b);
  if (have) return h("button", { disabled: true }, `${kindName(kind)}: ${have.status === "have" ? "in library" : "on the list"}`);
  const el = button(`Add ${kind}`, async () => {
    await api("POST", "/items", { kind, book: b });
    await refresh(false);
    el.replaceWith(addButton(kind, b));
    toast(`Added ${b.title}`);
  });
  return el;
}

function bookList(books) {
  if (!books) return [h("div", { class: "empty" }, "Find a book to add it as an audiobook, an ebook or both")];
  if (!books.length) return [h("div", { class: "empty" }, "No books found")];
  return [h("ul", { class: "rows" }, books.map((b) => h("li", {}, cover(b),
    h("div", { class: "grow" }, h("strong", {}, b.title), line(b.authors.join(", "), b.year), line(seriesText(b), b.narrators.length && `read by ${b.narrators.slice(0, 2).join(", ")}`)),
    h("div", { class: "actions" }, addButton("audiobook", b), addButton("ebook", b), b.seriesId && button("Whole series", () => wholeSeries(b))))))];
}

function openDialog(title, ...content) {
  const d = $("dialog");
  d.replaceChildren(h("div", { class: "bar" }, h("h1", {}, title), button("Close", () => d.close())), ...content);
  d.setAttribute("aria-label", title);
  if (!d.open) d.showModal();
}

async function wholeSeries(b) {
  const books = await api("GET", `/series?id=${encodeURIComponent(b.seriesId)}`);
  const kind = h("select", { "aria-label": "Format" }, h("option", { value: "audiobook" }, "Audiobooks"), h("option", { value: "ebook" }, "Ebooks"));
  const list = h("div");
  let boxes = [];
  const fill = () => {
    boxes = books.map((x) => ({ x, have: owned(kind.value, x) })).map(({ x, have }) => ({ x, el: h("input", { type: "checkbox", checked: !have, disabled: !!have }), have }));
    list.replaceChildren(...boxes.map(({ x, el, have }) => h("label", { class: "check" }, el, h("span", {}, `${x.seriesNo ? `${x.seriesNo}. ` : ""}${x.title}`, have && h("span", { class: "soft" }, have.status === "have" ? " in library" : " on the list")))));
  };
  kind.addEventListener("change", fill);
  fill();
  openDialog(b.series, h("p", {}, kind), list, h("p", {}, button("Add ticked books", async () => {
    const pick = boxes.filter((c) => c.el.checked && !c.have);
    for (const { x } of pick) await api("POST", "/items", { kind: kind.value, book: x });
    $("dialog").close();
    await refresh();
    toast(`Added ${pick.length} ${pick.length === 1 ? "book" : "books"}`);
  }, { class: "main" })));
}

async function choose(item) {
  openDialog(item.title, h("p", { class: "soft" }, "Searching…"));
  let list;
  try { list = await api("POST", `/items/${item.id}/search`); } catch (e) { return openDialog(item.title, h("p", { class: "warn" }, e.message)); }
  const row = (r) => h("li", {}, h("div", { class: "grow" }, h("strong", {}, r.title), line(r.site, r.format?.toUpperCase(), size(r.size)),
    r.reasons.length > 0 && h("div", { class: "warn" }, r.reasons.join(" · "))),
    h("div", { class: "num" }, String(r.seeders), h("div", { class: "soft" }, "seeders")),
    button("Download", async () => { await api("POST", `/releases/${r.id}/grab`); $("dialog").close(); await refresh(); toast(`Downloading ${item.title}`); }, { class: r.verdict === "match" ? "main" : "" }));
  const group = (title, v) => {
    const rows = list.filter((r) => r.verdict === v);
    return rows.length ? [h("h2", {}, title), h("ul", { class: "rows" }, rows.map(row))] : [];
  };
  const no = group("Not this book", "no");
  openDialog(item.title, ...group("Matches", "match"), ...group("Check these first", "unsure"),
    no.length ? h("details", {}, h("summary", { class: "soft" }, "Results that don't match"), ...no) : "",
    list.length ? "" : h("div", { class: "empty" }, "Nothing found"));
  await refresh();
}

function narrator(item) {
  const input = h("input", { type: "text", value: item.wantNarrator ?? "", placeholder: item.narrators[0] ?? "Any narrator", "aria-label": "Narrator" });
  openDialog("Narrator", h("p", { class: "soft" }, `Only match ${item.title} when this narrator is named. Leave it empty for any.`), input,
    h("p", {}, button("Save", async () => { await api("POST", `/items/${item.id}/narrator`, { narrator: input.value }); $("dialog").close(); await refresh(); }, { class: "main" })));
}

const page = () => (Object.hasOwn(pages, location.hash.slice(1)) ? location.hash.slice(1) : "library");
function draw() {
  for (const a of document.querySelectorAll("nav a")) a.hash === `#${page()}` ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current");
  $("main").replaceChildren(...pages[page()]());
}
addEventListener("hashchange", () => { if (state) { draw(); $("main").focus(); } });
refresh().catch((e) => toast(e.message));
// Keep progress up to date without disturbing a page someone is typing in.
setInterval(() => refresh(["activity", "wanted"].includes(page()) && !document.activeElement?.matches("select, input") && !$("dialog").open).catch(() => {}), 5000);
