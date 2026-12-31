import { h, api, button, notice, line, refresh, toast } from "./ui.js";

const labels = {
  PROWLARR_URL: "Address", PROWLARR_API_KEY: "API key",
  QBIT_URL: "Address", QBIT_API_KEY: "API key (5.2 or newer)", QBIT_USERNAME: "Username",
  QBIT_PASSWORD: "Password", QBIT_MEDIA_DIR: "Media folder as qBittorrent sees it",
  HARDCOVER_API_KEY: "API key (optional)",
};

function connection(service, title, fields) {
  const inputs = {};
  const result = notice("");
  const controls = [];
  for (const [name, label] of Object.entries(labels)) {
    if (!name.startsWith(service.toUpperCase() + "_")) continue;
    const { fixed, value, saved } = fields[name];
    const hidden = !name.endsWith("_URL") && name !== "QBIT_MEDIA_DIR";
    if (name === "QBIT_USERNAME") controls.push(line("Or use a username and password instead of a key."));
    const input = h("input", { type: hidden ? "password" : "text", disabled: fixed, value,
      autocomplete: hidden ? "new-password" : "off", spellcheck: false, autocapitalize: "none" });
    controls.push(h("label", {}, label, fixed ? " · set in compose.yml" : hidden && saved ? " · saved" : "", input));
    if (!fixed) inputs[name] = input;
  }
  async function submit(test) {
    const data = { service };
    for (const [name, input] of Object.entries(inputs)) data[name] = input.value;
    result.textContent = test ? "Testing…" : "Saving…";
    try {
      await api("POST", test ? "/connections/test" : "/connections", data);
      if (test) result.textContent = "Connected to " + title;
      else {
        await refresh();
        toast(title + " saved");
      }
    } catch (e) { result.textContent = e.message; }
  }
  return h("section", { class: "editor" }, h("h3", {}, title), controls,
    h("div", { class: "actions" }, button("Test", () => submit(true)),
      Object.keys(inputs).length > 0 && button("Save " + title, () => submit(false), { class: "main" })), result);
}

function passwordForm() {
  const current = h("input", { type: "password", autocomplete: "current-password", required: true });
  const next = h("input", { type: "password", autocomplete: "new-password", minLength: 12, maxLength: 256, required: true });
  const result = notice("", "warn");
  return h("form", { class: "editor", onsubmit: async e => {
    e.preventDefault();
    try {
      await api("POST", "/password", { current: current.value, password: next.value });
      location.reload();
    } catch (e) { result.textContent = e.message; }
  } }, h("label", {}, "Current password", current), h("label", {}, "New password (at least 12 characters)", next),
  line("Sign in again after saving."), h("button", {}, "Change password"), result);
}

export function connections() {
  const panel = h("section", {}, line("Loading connections…"));
  api("GET", "/connections").then(({ fields, passwordFixed }) => {
    panel.replaceChildren(h("h2", {}, "Connections"),
      line("Leave a saved login blank to keep it. Enter it again if you change the address. Changing Prowlarr’s address clears search results and turns off sites and automatic search."),
      connection("prowlarr", "Prowlarr", fields), connection("qbit", "qBittorrent", fields),
      connection("hardcover", "Hardcover", fields), h("h2", {}, "Fablarr password"),
      passwordFixed ? line("Password set in compose.yml") : passwordForm());
  }).catch(e => panel.replaceChildren(notice(e.message, "warn")));
  return panel;
}
