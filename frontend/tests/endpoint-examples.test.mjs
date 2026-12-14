import test from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";

const bundle = buildSync({
  entryPoints: ["src/endpointExamples.ts"], bundle: true, write: false, format: "cjs",
});
const compiled = {};
new Function("module", bundle.outputFiles[0].text)(compiled);
const origin = "http://localhost:3399";
const slug = "edc-instrument-condition-validator-0-1-0";

test("async examples follow a single endpoint through preview and download", () => {
  const examples = compiled.exports.endpointExamples({ slug, invocation_mode: "async" }, origin);
  const jobs = origin + "/api/v1/workflow-endpoints/" + slug + "/jobs";
  const artifact = "/$JOB_ID/artifacts/$ARTIFACT_ID";
  for (const [index, method, suffix] of [
    [0, "POST", ""], [1, "GET", "/$JOB_ID"], [2, "GET", "/$JOB_ID/artifacts"],
    [3, "POST", artifact + "/preview-url"], [5, "GET", artifact + "/download"],
  ]) {
    const code = examples[index].code;
    assert.ok(code.includes(method + ' "' + jobs + suffix + '"'));
    assert.ok(code.includes('X-SkillGo-Key: $SKILLGO_API_KEY'));
    assert.ok(!code.includes("\n+"));
  }
  assert.match(examples[3].code, /embed_origin/);
  assert.match(examples[4].code, /sandbox="allow-scripts"/);
  assert.ok(examples[4].code.includes(origin));
  assert.doesNotMatch(examples[4].code, /SKILLGO_API_KEY|allow-same-origin/);
});

test("sync endpoint retains its JSON example", () => {
  const examples = compiled.exports.endpointExamples({ slug, invocation_mode: "sync" }, origin);
  assert.equal(examples.length, 1);
  assert.ok(examples[0].code.includes(origin + "/api/v1/invoke/" + slug));
  assert.match(examples[0].code, /application\/json/);
});
