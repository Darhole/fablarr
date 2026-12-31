import { $, h, api, notice } from "./ui.js";

const code = h("input", { type: "text", required: true, autocomplete: "off", autocapitalize: "none", spellcheck: false });
const password = h("input", { type: "password", required: true, minLength: 12, maxLength: 256, autocomplete: "new-password" });
const problem = notice("", "warn");
const save = h("button", { class: "main" }, "Set password");
$("main").append(h("form", { class: "editor preferences", onsubmit: async e => {
  e.preventDefault();
  save.disabled = true;
  try {
    await api("POST", "/setup", { code: code.value.trim(), password: password.value });
    location.replace("/?ready#settings");
  } catch (e) {
    problem.textContent = e.message;
    save.disabled = false;
  }
} }, h("h1", {}, "Set up Fablarr"),
  h("p", {}, "On the server, run ", h("code", {}, "docker compose logs fablarr"), " and copy the latest setup code."),
  h("label", {}, "Setup code", code), h("label", {}, "New password (at least 12 characters)", password),
  h("p", {}, "Your browser will ask you to sign in next. Use any username and this password."), problem, save));
