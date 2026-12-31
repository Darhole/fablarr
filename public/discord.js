import { api, button, h, line, notice, toast } from "./ui.js";

const EVENTS = { asked: "New requests", approved: "Approved requests", declined: "Declined requests", ready: "Requested books that are ready" };

export function discord() {
  const panel = h("section", { class: "editor" }, line("Loading Discord…"));
  // Only this part is drawn again, so unsaved changes elsewhere in Settings stay.
  const load = () => api("GET", "/discord").then(({ saved, events }) => {
    const url = h("input", { type: "password", autocomplete: "new-password", spellcheck: false, autocapitalize: "none" });
    const boxes = Object.keys(EVENTS).map((name) => [name, h("input", { type: "checkbox", checked: events[name] })]);
    const result = notice("");
    const test = async () => {
      result.textContent = "Testing…";
      try {
        await api("POST", "/discord/test", { url: url.value });
        result.textContent = "Sent. Look for the test message in Discord.";
      } catch (e) { result.textContent = e.message; }
    };
    const save = async () => {
      try {
        await api("POST", "/discord", { url: url.value, events: Object.fromEntries(boxes.map(([name, box]) => [name, box.checked])) });
        await load();
        toast("Discord saved");
      } catch (e) { result.textContent = e.message; }
    };
    panel.replaceChildren(h("h2", {}, "Discord"),
      line("Posts book requests to a Discord channel. In Discord, open the channel’s settings, then Integrations > Webhooks, make a webhook and copy its URL."),
      h("label", {}, saved ? "Webhook URL · saved, leave blank to keep it" : "Webhook URL", url),
      h("div", {}, ...boxes.map(([name, box]) => h("label", { class: "check" }, box, EVENTS[name]))),
      line("Everyone who can read the channel sees who asked for what. Nobody is pinged."),
      h("div", { class: "actions" }, button("Test", test),
        saved && button("Remove", async () => {
          if (!confirm("Stop posting to Discord and forget the webhook?")) return;
          await api("DELETE", "/discord");
          await load();
          toast("Discord removed");
        }), button("Save Discord", save, { class: "main" })), result);
  }).catch(e => panel.replaceChildren(notice(e.message, "warn")));
  load();
  return panel;
}
