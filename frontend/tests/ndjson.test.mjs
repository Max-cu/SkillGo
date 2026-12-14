import assert from "node:assert/strict";
import test from "node:test";
import { ndjsonReader } from "../src/ndjson.ts";

test("stream parsing is invariant to chunk boundaries, CRLF and missing final newline", () => {
  const expected = [{ type: "delta", text: "工具\n使用 🧰" }, { type: "done" }, { type: "persisted" }];
  const text = expected.map(value => JSON.stringify(value)).join("\r\n \n");
  for (let split = 0; split <= text.length; split++) {
    const actual = [];
    const read = ndjsonReader(event => actual.push(event));
    read(text.slice(0, split), false);
    read(text.slice(split), true);
    assert.deepEqual(actual, expected);
  }
});

test("complete lines arrive immediately and partial JSON is rejected on finish", () => {
  const actual = [];
  const read = ndjsonReader(event => actual.push(event));
  read('{"n":1}\n{"n":', false);
  assert.deepEqual(actual, [{ n: 1 }]);
  assert.throws(() => read("", true), SyntaxError);
});
