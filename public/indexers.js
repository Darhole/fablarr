import { api, button, closeDialog, h, line, notice, openDialog, state, toast } from "./ui.js";

function edit(d, saved) {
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
    const row = await api("POST", "/indexers", data);
    closeDialog();
    saved(row);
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
  const add = button("Add indexer", () => edit({}, saved => row(saved).focus()));
  function row(d) {
    const name = h("strong", {});
    const details = h("div", {});
    const problem = notice(state.indexerProblems[d.id] ?? "", "warn");
    const identity = () => ({ id: d.id, version: d.version });
    const change = button("Edit", () => edit(d, update));
    function update(saved) {
      d = saved;
      name.textContent = d.name;
      details.replaceChildren(line(d.protocol === "usenet" ? "Newznab · Usenet" : "Torznab · torrents",
        d.enabled ? "On" : "Off", "Priority " + d.priority));
    }
    update(d);
    const test = button("Test", async () => {
      try {
        await api("POST", "/indexers/test", identity());
        problem.textContent = "";
        toast("Received capabilities from " + d.name);
      } catch (e) { problem.textContent = e.message; }
    }, { disabled: state.locked });
    const remove = button("Remove", async () => {
      if (!confirm("Remove " + d.name + " and its saved results?")) return;
      await api("DELETE", "/indexers", identity());
      const next = section.nextElementSibling ?? section.previousElementSibling;
      if (section.contains(document.activeElement)) (next?.querySelector("button") ?? add).focus();
      section.remove();
    });
    const section = h("section", {}, name, details, problem, h("div", { class: "actions" }, change, test, remove));
    list.append(section);
    return change;
  }
  api("GET", "/indexers").then(all => all.forEach(row)).catch(e => list.replaceChildren(notice(e.message, "warn")));
  return h("section", {}, h("h2", {}, "Direct indexers"), line("Test checks capabilities even when an indexer is off. The lock still applies."),
    list, add);
}
