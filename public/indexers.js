import { api, button, closeDialog, h, line, notice, openDialog, refresh, state, toast } from "./ui.js";

function edit(d = {}) {
  const fields = {};
  function input(name, label, fallback = "", type = "text") {
    fields[name] = h("input", { type, value: d[name] ?? fallback, autocomplete: type === "password" ? "new-password" : "off",
      spellcheck: false, autocapitalize: "none" });
    return h("label", {}, label, fields[name]);
  }
  const protocol = h("select", {}, h("option", { value: "torrent" }, "Torznab · torrents"),
    h("option", { value: "usenet", selected: d.protocol === "usenet" }, "Newznab · Usenet"));
  const minimum = input("minimum", "Minimum seeders for automatic downloads", 1, "number");
  const enabled = h("input", { type: "checkbox", checked: d.enabled });
  const changed = () => {
    minimum.hidden = protocol.value === "usenet";
    enabled.disabled = !d.id || protocol.value !== d.protocol || fields.url.value !== d.url || fields.path.value !== d.path;
    if (enabled.disabled) enabled.checked = false;
  };
  const save = async () => {
    const data = { id: d.id, version: d.version, protocol: protocol.value, enabled: enabled.checked };
    for (const [name, field] of Object.entries(fields)) data[name] = field.type === "number" ? field.valueAsNumber : field.value;
    await api("POST", "/indexers", data);
    closeDialog();
    await refresh();
    toast(data.enabled ? "Indexer saved" : "Indexer saved and switched off");
  };
  openDialog(d.id ? "Edit indexer" : "Add indexer", h("div", { class: "editor" },
    h("label", {}, "Type", protocol), input("name", "Name"), input("url", "Address"), input("path", "API path", "/api"),
    input("key", d.id ? "API key · leave blank to keep it" : "API key", "", "password"),
    input("audiobook", "Audiobook categories", "3030"), input("ebook", "Ebook categories", "7000,7020"),
    input("priority", "Priority (1 to 50, lower wins)", 25, "number"), minimum,
    line("New addresses start off. Enter the key again if you change the address, API path or type."),
    h("label", { class: "check" }, enabled, "Switched on"), button("Save indexer", save, { class: "main" })));
  fields.url.oninput = fields.path.oninput = protocol.onchange = changed;
  changed();
}

export function directIndexers() {
  const list = h("div", {});
  api("GET", "/indexers").then(all => {
    for (const d of all) {
      const id = { id: d.id, version: d.version };
      list.append(h("section", {}, h("strong", {}, d.name),
        line(d.protocol === "usenet" ? "Newznab · Usenet" : "Torznab · torrents", d.enabled ? "On" : "Off", "Priority " + d.priority),
        state.indexerProblems[d.id] && notice(state.indexerProblems[d.id], "warn"),
        h("div", { class: "actions" }, button("Edit", () => edit(d)),
          button("Test", async () => {
            try { await api("POST", "/indexers/test", id); }
            finally { await refresh(); }
            toast("Received capabilities from " + d.name);
          }, { disabled: !d.enabled || state.locked }),
          button("Remove", async () => {
            if (!confirm("Remove " + d.name + " and its saved results?")) return;
            await api("DELETE", "/indexers", id);
            await refresh();
          }))));
    }
  }).catch(e => list.replaceChildren(notice(e.message, "warn")));
  return h("div", {}, h("h3", {}, "Direct indexers"), line("Switch an indexer on to test its capabilities. The lock also applies to Test."),
    list, button("Add indexer", () => edit()));
}
