// Shared controls and the latest server snapshot.
export const $ = (id) => document.getElementById(id);
export let state;

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key === "class") el.className = value;
    else if (key in el) el[key] = value;
    else el.setAttribute(key, value);
  }
  // Some ad blockers break if they see plain text being added, so it goes in as text nodes.
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false)
    .map((c) => c instanceof Node ? c : document.createTextNode(c)));
  return el;
}

const paths = {
  library: "M4 4v16M9 4v16m5-15 5 15M4 8h5m-5 9h5M15 8l3-1",
  wanted: "M6 21V5q0-2 2-2h8q2 0 2 2v16l-6-4z",
  review: "M3 13h5l2 3h4l2-3h5M3 13l3-9h12l3 9v7H3z",
  activity: "M2 12h5l3-9 4 18 3-9h5",
  settings: "M3 7h4m5 0h9M3 17h9m5 0h4M7 7a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0m5 10a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0zm-2 5 6 6",
  filter: "M3 5h18M6 12h12m-9 7h6",
  grid: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  list: "M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11",
  refresh: "M20 10a8 8 0 1 0-1 7m1-13v6h-6",
  plus: "M5 12h14M12 5v14", close: "m6 6 12 12M6 18 18 6",
  sort: "M7 20V4L3 8m14-4v16l4-4",
  headphones: "M3 16v-4a9 9 0 0 1 18 0v4M3 13h5v7H5q-2 0-2-2zm18 0h-5v7h3q2 0 2-2z",
  book: "M2 5q5-2 10 1 5-3 10-1v14q-5-2-10 1-5-3-10-1zM12 6v14",
  check: "m4 12 5 5L20 6",
  download: "M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4",
  moon: "M21 14A9 9 0 1 1 10 3a8 8 0 0 0 11 11Z",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1",
  system: "M3 4h18v13H3zM12 17v3m-4 0h8",
  lock: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 4v3",
};
export function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("icon");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", paths[name]);
  svg.append(path);
  return svg;
}

export async function api(method, path, data) {
  const res = await fetch(`/api${path}`, method === "GET" ? {} : {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(data ?? {}),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || "The request failed");
  return body;
}

let request = 0, newest;
export const refresh = (redraw = true) => newest = fetchState(redraw);
async function fetchState(redraw) {
  const current = ++request;
  const next = await api("GET", "/state?have=" + (state?.version ?? ""));
  if (current !== request) return newest; // so whoever asked still gets what's current
  state = next ?? state; // null when nothing has changed
  document.dispatchEvent(new CustomEvent("snapshot", { detail: redraw }));
}

let toastTimer;
export function toast(text) {
  const alert = $("toast");
  ($("dialog").open ? $("dialog") : document.body).append(alert);
  alert.textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (alert.textContent = ""), 5000);
}

export function button(label, action, props = {}) {
  const el = h("button", { type: "button", ...props, onclick: async () => {
    if (el.getAttribute("aria-busy") === "true") return;
    el.setAttribute("aria-busy", "true");
    try { await action(); } catch (e) { toast(e.message); }
    el.removeAttribute("aria-busy");
  } }, label);
  return el;
}

export const closeDialog = () => $("dialog").close();
export function openDialog(title, ...content) {
  const d = $("dialog");
  document.body.append($("toast"));
  d.replaceChildren(h("div", { class: "bar dialog-title" }, h("h2", {}, title),
    button(icon("close"), closeDialog, { "aria-label": "Close", class: "plain" })), ...content);
  d.setAttribute("aria-label", title);
  if (!d.open) d.showModal();
  d.scrollTop = 0;
  d.querySelector("button").focus();
}
$("dialog").addEventListener("close", () => document.body.append($("toast")));

export function size(n) {
  if (!n) return "—";
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  return n < 1e6 ? `${Math.max(1, Math.round(n / 1000))} KB` : `${Math.round(n / 1e6)} MB`;
}
export const runtime = (n) => !n ? null : n < 60 ? `${n} min` : `${Math.floor(n / 60)} hr ${n % 60} min`;
export const kindName = (k) => k === "audiobook" ? "Audiobook" : "Ebook";
export const seriesText = (b) => b.series ? `${b.series}${b.seriesNo ? ` #${b.seriesNo}` : ""}` : null;
/** "Ebook · 2019 · 3 MB", leaving out whatever isn't known. */
export const joined = (...parts) => parts.filter(Boolean).join(" · ");
export const line = (...parts) => h("div", { class: "soft" }, joined(...parts));
export const count = (n, word = "book") => `${n} ${n === 1 ? word : word + "s"}`;
export const numberedTitle = (b) => (b.seriesNo ? `#${b.seriesNo} · ` : "") + b.title;
/** All, Audiobooks or Ebooks. `choose` gets "", "audiobook" or "ebook". */
export function kindSwitch(chosen, choose) {
  const box = h("div", { class: "kinds", role: "group", "aria-label": "Show" },
    [["", "All"], ["audiobook", "Audiobooks"], ["ebook", "Ebooks"]].map(([value, name]) => h("button", {
      type: "button", value, "aria-pressed": String(value === chosen),
      onclick() {
        for (const b of box.children) b.setAttribute("aria-pressed", String(b.value === value));
        choose(value);
      },
    }, name)));
  return box;
}
export const mediaIcon = (kind) => icon(kind === "audiobook" ? "headphones" : "book");
export const rows = (items, row, className = "rows") => h("ul", { class: className }, items.map(row));
export const notice = (text, className = "soft") => h("p", { class: className, role: "status" }, text);

export const isOpen = (el) => Boolean(el.closest("dialog")?.open);
/** Fills part of a dialog once its data arrives, or offers another try. Does nothing if it was closed meanwhile. */
export async function loadInto(content, waiting, get, show, retry) {
  content.replaceChildren(waiting);
  try {
    const data = await get();
    if (isOpen(content)) show(data);
  } catch (e) {
    if (isOpen(content)) content.replaceChildren(notice(e.message, "warn"), button("Try again", retry));
  }
}

/** A box for a series name that suggests the ones already on the list. */
export function seriesInput(props, except) {
  const input = h("input", { type: "text", maxLength: 500, ...props });
  const names = [...new Set(state.items.map(b => b.series))].filter(name => name && name !== except).sort();
  input.setAttribute("list", "series-names"); // the property is read-only
  return [input, h("datalist", { id: "series-names" }, names.map(value => h("option", { value })))];
}

/** "1 of 7", or "#2.5" for a book between the numbers or a series that isn't counted yet. */
export const place = (b) => !b.series || !b.seriesNo ? null
  : b.seriesTotal > 1 && Number.isInteger(Number(b.seriesNo)) && Number(b.seriesNo) <= b.seriesTotal ? `${b.seriesNo} of ${b.seriesTotal}` : `#${b.seriesNo}`;

/** "Tidewater · Book 2 of 7", for search results. */
export const seriesPlace = (b) => joined(b.series, place(b) && "Book " + place(b).replace("#", ""));

/** `label` is shown in a pill on the cover's top right corner. */
export function cover(b, label) {
  const wrap = h("span", { class: "cover", "aria-hidden": "true" });
  function jacket() {
    const seed = [...b.title].reduce((n, c) => (n * 31 + c.codePointAt(0)) >>> 0, 0);
    wrap.firstChild?.remove();
    wrap.prepend(h("span", { class: `jacket color-${seed % 9} art-${(seed >> 8) % 4}` },
      h("span", {}, b.title), h("small", {}, b.authors[0])));
  }
  // Tells the pill how much of the square the picture fills, so it sits on the picture's own corner.
  function shape({ target }) {
    wrap.style.setProperty("--shape", target.naturalWidth / target.naturalHeight || 1);
  }
  if (b.cover) wrap.append(h("img", { alt: "", loading: "lazy", onerror: jacket, onload: shape, src: b.cover }));
  else jacket();
  if (label) wrap.append(h("span", { class: "pill" }, label));
  return wrap;
}
