import assert from "node:assert/strict";
import test from "node:test";
import { applyProgress, progressQuery } from "../src/jobProgress.ts";

function event(sequence, status = "running") { return { sequence, status }; }

test("the cursor tracks pending events as well as new events", () => {
  assert.equal(progressQuery([]), "after=0");
  const events = [event(1, "succeeded"), event(2), event(3, "queued"), event(4, "failed")];
  assert.equal(progressQuery(events), "after=4&watch=2&watch=3");
});

test("older changes cannot be lost beyond the watch window", () => {
  const events = Array.from({length: 50}, (_, i) => event(i + 1));
  const params = new URLSearchParams(progressQuery(events));
  assert.equal(params.get("after"), "32");
  assert.deepEqual(params.getAll("watch"), events.slice(0, 32).map(x => String(x.sequence)));
});

test("replayed events update in place without duplicates or mutation", () => {
  const job = { id: "a", status: "running", events: [event(1), event(2)] };
  const change = { id: "a", status: "running", events: [event(1, "succeeded"), event(3)] };
  const merged = applyProgress(job, change);
  assert.deepEqual(merged.events, [event(1, "succeeded"), event(2), event(3)]);
  assert.deepEqual(applyProgress(merged, change), merged);
  assert.equal(job.events[0].status, "running");
});

test("a late response cannot revive a cancelled job or replace another job", () => {
  const job = { id: "a", status: "cancelled", events: [] };
  const late = { id: "a", status: "running", events: [event(1)] };
  assert.equal(applyProgress(job, late), job);
  assert.equal(applyProgress(late, {...job, id: "b"}), late);
});
