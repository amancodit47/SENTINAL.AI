// Node 24: substitute the database and logger before loading the TypeScript dispatcher.
import { registerHooks } from "node:module";
import { test, after } from "node:test";
import assert from "node:assert/strict";

const db = {
  query: { engineTypesTable: { findFirst: async () => ({ slug: "twitter" }) } },
  select: () => ({ from: table => ({ where: async () => table === "keywords"
    ? [{ term: "a+b" }, { term: "news" }] : [{ externalId: "seen" }] }) }),
  insert: () => ({ values: async rows => inserted.push(...rows) }),
  update: () => ({ set: () => ({ where: async () => {} }) }),
};
const stubs = {
  "./logger": "export const logger = { info() {}, warn() {}, error() {} }",
  "drizzle-orm": "export function eq() {}",
  "@workspace/db": 'export const db = globalThis.testDB, keywordsTable = "keywords", sourcesTable = {}, signalsTable = {}',
};
globalThis.testDB = db;
const hooks = registerHooks({
  resolve(name, context, next) {
    if (!Object.hasOwn(stubs, name)) return next(name, context);
    return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(stubs[name]) };
  },
});
const { collectFromSource } = await import("../src/lib/data-collectors.ts");
hooks.deregister();
delete globalThis.testDB;

const originalFetch = globalThis.fetch;
const originalEnv = process.env;
const source = { id: 7, config: { apiKey: "legacy" }, projectId: 1, engineTypeId: 2 };
const calls = [], inserted = [];
after(() => { process.env = originalEnv; globalThis.fetch = originalFetch; });

function setup(payload, key = "new") {
  process.env = { BLIPBIRD_SOURCE_ID: "7", BLIPBIRD_API_KEY: key };
  calls.length = inserted.length = 0;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: new URL(url), ...init });
    return Response.json(payload);
  };
}

test("uses the saved engine when the UI omits _slug, stores each post once", async () => {
  setup({ tweets: [{ id: "seen", text: "news" }, { id: "42", text: "a+b news" }] });
  assert.equal(await collectFromSource(source), 1);
  assert.equal(inserted[0].externalId, "42");
  assert.deepEqual(inserted[0].matchedKeywords, ["a+b", "news"]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url.origin, "https://api.blipbird.com");
  assert.equal(calls[0].url.searchParams.get("query"), "a+b");
  assert.equal(calls[0].headers["X-API-Key"], "new");
  assert.equal(calls[0].redirect, "error");
});

test("other sources retain their own key and endpoint", async () => {
  setup({ tweets: [] });
  await collectFromSource({ ...source, id: 8, config: { _slug: "x", apiKey: "old" } });
  assert.equal(calls[0].url.origin, "https://api.twitterapi.io");
  assert.equal(calls[0].headers["X-API-Key"], "old");
});

test("missing opt-in credential never generates mock signals", async () => {
  setup({}, " ");
  assert.equal(await collectFromSource({ ...source, config: { _slug: "twitter" } }), 0);
  assert.equal(calls.length, 0);
  assert.equal(inserted.length, 0);
});

test("error responses and incomplete posts do not become signals", async () => {
  for (const payload of [{ status: "error", tweets: [{ id: "1", text: "ignore" }] },
                          { tweets: [{ text: "no ID" }, { id: "2" }] }]) {
    setup(payload);
    assert.equal(await collectFromSource(source), 0);
    assert.equal(calls.length, 2);
    assert.equal(inserted.length, 0);
  }
});

test("a client-supplied slug cannot redirect another engine's keywords", async () => {
  setup({ tweets: [] });
  const original = db.query.engineTypesTable.findFirst;
  db.query.engineTypesTable.findFirst = async () => ({ slug: "reddit" });
  try {
    assert.equal(await collectFromSource({ ...source, config: { _slug: "twitter" } }), 0);
    assert.equal(calls.length, 0);
  } finally {
    db.query.engineTypesTable.findFirst = original;
  }
});
