import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { validateToolArguments } from "@earendil-works/pi-ai";
import {
  discoverAndLoadExtensions,
  type ExtensionCommandContext,
  type ExtensionToolContext,
} from "@earendil-works/pi-coding-agent";

const dir = await mkdtemp(join(tmpdir(), "pi-noca-"));
const log = join(dir, "calls");
const original = { ...process.env };
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
async function load() {
  const { errors, extensions } = await discoverAndLoadExtensions([resolve("index.ts")], dir, dir);
  assert.deepEqual(errors, []);
  return extensions[0];
}
let ext: Awaited<ReturnType<typeof load>>;
const dialogs: string[] = [];
const statuses: (string | undefined)[] = [];
function context(provider = "openrouter", vision = true, approve = true) {
  return {
    model: { provider, id: "test", input: vision ? ["text", "image"] : ["text"] },
    isIdle: () => true,
    hasUI: true,
    mode: "tui",
    sessionManager: { getSessionId: () => "one" },
    ui: {
      setStatus: (_key: string, value?: string) => statuses.push(value),
      confirm: async (_title: string, body: string) => {
        dialogs.push(body);
        return approve;
      },
      notify: (msg: string) => dialogs.push(msg),
    },
  } as unknown as ExtensionCommandContext & ExtensionToolContext;
}
async function call(
  name: string,
  args: Record<string, string | number | string[] | Record<string, string>>,
  ctx = context(),
  signal?: AbortSignal,
) {
  const tool = ext.tools.get(name)!.definition;
  const params = validateToolArguments(tool, {
    type: "toolCall",
    id: "1",
    name,
    arguments: (tool.prepareArguments?.(args) ?? args) as typeof args,
  });
  return tool.execute("1", params, signal, undefined, ctx);
}
before(async () => {
  await writeFile(log, "");
  await writeFile(
    join(dir, "noca"),
    `#!/usr/bin/env node
 const fs=require('node:fs');
 const args=process.argv.slice(2);
 if(process.env.HTTPS_PROXY!=='http://proxy.invalid' || process.env.NOCA_X!=='yes' || process.env.OPENROUTER_API_KEY || args.shift()!=='--output'||args.shift()!=='json') process.exit(2);
 fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(args)+'\\n');
 const path=args[args.indexOf('--path')+1];
 if(path==='/fail'){console.error('service_timeout private-data');process.exit(1)}
 if(path==='/empty') {console.log('{"status_code":204}');process.exit(0)}
 if(path==='/wait'){setTimeout(()=>process.exit(1),10000)}
 else if(args[1]==='view')console.log(JSON.stringify({media_type:'image/png',screenshot:'${png}',width:1,height:1,state_id:'state-1'}));
 else if(args[1]==='tools')console.log('{"version":2,"tools":[{"path":"/health"}]}');
 else if(args[1]==='session')console.log('{"session_id":"demo","status":"running"}');
 else console.log(JSON.stringify({status_code:path==='/bad'?422:200,headers:{secret:'hidden'},body:{cwd:'/home'}}));`,
    { mode: 0o700 },
  );
  process.env.PATH = dir + ":" + process.env.PATH;
  process.env.HTTPS_PROXY = "http://proxy.invalid";
  process.env.NOCA_X = "yes";
  process.env.OPENROUTER_API_KEY = "sentinel";
  delete process.env.PI_NOCA_SANDBOX;
  assert.equal((await load()).tools.size, 0);
  process.env.PI_NOCA_SANDBOX = "lite-1";
  ext = await load();
});
after(async () => {
  process.env = original;
  await rm(dir, { recursive: true, force: true });
});
const req = { service: "terminal", method: "GET", path: "/command/working-directory" };
test("Pi loads the package tools and runs Lite session and catalog commands", async () => {
  const cmd = ext.commands.get("noca")!;
  for (const action of ["start", "status", "stop"]) await cmd.handler(action, context());
  assert.match(await readFile(log, "utf8"), /"terminate","lite-1","--status","interrupted"/);
  assert.deepEqual((await call("noca_routes", {})).content, [
    { type: "text", text: '[{"path":"/health"}]' },
  ]);
});
test("uses current model for each approval and returns native image blocks only to vision models", async () => {
  for (const provider of ["openrouter", "anthropic"]) {
    const result = await call("noca_view", {}, context(provider));
    assert.ok(dialogs.at(-1)?.includes(provider + "/test"));
    assert.deepEqual(result.content[1], { type: "image", mimeType: "image/png", data: png });
    assert.match(JSON.stringify(result.content[0]), /state-1/);
  }
  await assert.rejects(call("noca_view", {}, context("other", false)), /vision model/);
});
test("sends literal argv and does not relay response headers", async () => {
  const json = JSON.stringify({ command: 'echo "$(pwd)"' });
  const result = await call("noca_send", {
    ...req,
    method: "POST",
    path: "/command/execute",
    json,
    params: ["q=a b"],
    timeout: 10,
  });
  assert.deepEqual(JSON.parse((await readFile(log, "utf8")).trim().split("\n").at(-1)!), [
    "task",
    "send",
    "lite-1",
    "--service",
    "terminal",
    "--method",
    "POST",
    "--path",
    "/command/execute",
    "--json",
    json,
    "--param",
    "q=a b",
    "--timeout",
    "10",
  ]);
  assert.deepEqual(result.content, [
    { type: "text", text: '{"status":200,"body":{"cwd":"/home"}}' },
  ]);
});
test("denial, headless mode, bad input and pre-cancellation never dispatch", async () => {
  const before = await readFile(log, "utf8");
  const cmd = ext.commands.get("noca")!;
  await cmd.handler("stop", context("other", true, false));
  await cmd.handler("stop", { ...context(), hasUI: false });
  await cmd.handler("oops", context());
  assert.match(dialogs.at(-1)!, /Usage/);
  await assert.rejects(call("noca_view", {}, context("other", true, false)), /denied/);
  await assert.rejects(
    call("noca_send", req, { ...context(), model: undefined }),
    /Select a model/,
  );
  await assert.rejects(call("noca_send", { ...req, path: "/" + "a".repeat(4000) }), /too large/);
  await assert.rejects(
    call(
      "noca_send",
      { ...req, json: JSON.stringify({ command: "a\u200f\u2028b" }) },
      context("other", true, false),
    ),
    /denied/,
  );
  assert.ok(dialogs.at(-1)?.includes("a\\u200f\\u2028b"));
  await assert.rejects(call("noca_send", req, context("other", true, false)), /denied/);
  await assert.rejects(call("noca_send", req, { ...context(), hasUI: false }), /interactive/);
  await assert.rejects(call("noca_send", { ...req, service: "other" }), /service/);
  await assert.rejects(call("noca_send", { ...req, json: "{" }), /Invalid JSON/);
  await assert.rejects(call("noca_send", req, context(), AbortSignal.abort()), /abort/i);
  assert.equal(await readFile(log, "utf8"), before);
});
test("controller HTTP errors and CLI failures are tool errors, without raw stderr", async () => {
  await assert.rejects(call("noca_send", { ...req, path: "/bad" }), /HTTP 422/);
  await assert.rejects(
    call("noca_send", { ...req, path: "/fail" }),
    (error: Error) =>
      error.message.includes("service_timeout") && !error.message.includes("private-data"),
  );
});
test("normalizes model request bodies and handles empty responses", async () => {
  await call("noca_send", { ...req, method: "POST", json: { command: "pwd" } });
  const out = await call("noca_send", { ...req, path: "/empty", json: " " });
  assert.deepEqual(out.content, [{ type: "text", text: '{"status":204,"body":null}' }]);
  const calls = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .slice(-2)
    .map((line) => JSON.parse(line));
  assert.equal(calls[0].at(-1), '{"command":"pwd"}');
  assert.ok(!calls[1].includes("--json"));
});
test("invalid paths and interrupted approvals never dispatch", async () => {
  const prior = await readFile(log, "utf8");
  for (const path of ["/bad?foo", "/a/..", "/./b", "/bad//path", "/a#b", "/a%20", "/a b", "/a\\b"])
    await assert.rejects(call("noca_send", { ...req, path }), /path/i);
  const ac = new AbortController();
  const ctx = context();
  ctx.ui.confirm = async () => {
    ac.abort();
    return false;
  };
  await assert.rejects(call("noca_send", req, ctx, ac.signal), { name: "AbortError" });
  assert.equal(await readFile(log, "utf8"), prior);
});
test("one desktop approval covers screenshots, clicks and browser requests but not terminal", async () => {
  const ctx = context();
  const cmd = ext.commands.get("noca")!;
  await cmd.handler("trust", ctx);
  assert.match(statuses.at(-1) ?? "", /pi-noca|lite-1/);
  const count = dialogs.length;
  await call("noca_view", {}, ctx);
  for (const service of ["computer", "browser"])
    await call("noca_send", { ...req, service, path: "/health" }, ctx);
  assert.equal(dialogs.length, count);
  await assert.rejects(call("noca_send", req, context("openrouter", true, false)), /denied/);
  await cmd.handler("revoke", { ...ctx, isIdle: () => false });
  assert.equal(statuses.at(-1), undefined);
  await assert.rejects(call("noca_view", {}, context("openrouter", true, false)), /denied/);
});
test("desktop grant expires and cannot cross runs, models or sessions", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1 });
  const cmd = ext.commands.get("noca")!;
  const denied = context("openrouter", true, false);
  await cmd.handler("trust", denied);
  await assert.rejects(call("noca_view", {}, denied), /denied/);
  await cmd.handler("trust", context());
  t.mock.timers.tick(15 * 60 * 1000);
  await assert.rejects(call("noca_view", {}, denied), /denied/);
  await cmd.handler("trust", context());
  await assert.rejects(call("noca_view", {}, context("other", true, false)), /denied/);
  await cmd.handler("trust", context());
  const next = context("openrouter", true, false);
  next.sessionManager.getSessionId = () => "two";
  await assert.rejects(call("noca_view", {}, next), /denied/);
  await cmd.handler("trust", context());
  for (const fn of ext.handlers.get("agent_end") ?? [])
    await fn({ type: "agent_end", messages: [] }, denied);
  await assert.rejects(call("noca_view", {}, denied), /denied/);
});
test("cancels an outstanding CLI request", { timeout: 3000 }, async () => {
  await assert.rejects(
    call("noca_send", { ...req, path: "/wait" }, context(), AbortSignal.timeout(500)),
    { name: "TimeoutError" },
  );
  assert.match(await readFile(log, "utf8"), /\/wait/);
});
