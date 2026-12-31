import assert from "node:assert/strict";
import { test } from "node:test";
import { App } from "../src/app.ts";
import { testConfig } from "./fakes.ts";
import { serveApp } from "./setup.ts";

test("only the latest code opens setup, once, even with a request key or two submissions", async () => {
  const cfg = testConfig({ password: "" });
  const app = new App(cfg);
  app.store.saveRequestKey("existing");
  const url = await serveApp(app);
  const code = app.password.code;
  const password = "a long password";
  const headers = { "content-type": "application/json", authorization: "Basic " + btoa("a:" + password) };
  const post = (path: string, data: object, extra = {}) => fetch(url + "/api/" + path, {
    method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify(data),
  });
  for (const p of ["/api/state", "/api/requests/v1/check", "/app.js"])
    assert.equal((await fetch(url + p, { headers: { "x-api-key": "existing" } })).status, 403);
  const html = await (await fetch(url)).text();
  assert.ok(html.includes("setup.js") && !html.includes(code));
  assert.equal((await post("setup", { code, password }, { origin: "https://bad.invalid" })).status, 403);
  assert.equal((await post("setup", { code: "wrong", password })).status, 400);
  const both = await Promise.all([post("setup", { code, password }), post("setup", { code, password })]);
  assert.deepEqual(both.map(r => r.status).sort(), [200, 400]);
  assert.equal((await post("setup", { code, password })).status, 400);
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { headers })).status, 200);
  const next = "a second password";
  assert.equal((await post("password", { current: "wrong", password: next })).status, 400);
  assert.equal((await post("password", { current: password, password: next })).status, 200);
  assert.equal((await fetch(url, { headers })).status, 401);
  assert.match(app.store.passwordHash(), /^[a-f0-9]{32}:[a-f0-9]{64}$/);
  const restarted = new App(cfg);
  assert.equal(restarted.password.code, "");
  assert.ok(await restarted.password.matches(next));
  assert.ok(!await restarted.password.matches(password));
  await assert.rejects(new App({ ...cfg, password }).password.save(password, next, false), /compose/);
});
