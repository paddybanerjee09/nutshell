import { expect, it } from "vitest";
import { changeEnrollment, compatible, schemaFor, transition } from "./release.mjs";
import { readFileSync } from "node:fs";
import { URL } from "node:url";

function scenario() {
  let db = ["one"];
  const events = [];
  const op = {
    old: "old", target: "next", installed: () => db, schema: name => name === "old" ? ["one"] : ["one", "two"],
    stop: () => events.push("stop"), backup: () => events.push("backup"),
    migrate: () => { events.push("migrate"); db = ["one", "two"]; },
    previous: path => events.push("retain " + path), activate: path => events.push("start " + path),
    verify: () => events.push("restart and check"),
  };
  return { op, events };
}

it("migrates only after backup and rechecks a repeated private deploy without reapplying", async () => {
  const { op, events } = scenario();
  await transition(op);
  expect(events).toEqual(["stop","backup","migrate","retain old","start next"]);
  await transition({ ...op, old: "next" });
  expect(events.slice(5)).toEqual(["restart and check"]);
});

it("restores compatible code when a migration fails, never after a committed schema change", async () => {
  for (const committed of [false, true]) {
    const { op, events } = scenario();
    await expect(transition({ ...op, migrate() {
      if (committed) op.migrate();
      throw new Error("failed");
    } })).rejects.toThrow(committed ? "Maintenance" : "previous code restored");
    expect(events.includes("start old")).toBe(!committed);
    expect(events).not.toContain("start next");
  }
});

it("blocks mismatched journals, downgrades and rollback across schemas before stopping", async () => {
  const { op, events } = scenario();
  expect(compatible(["altered"], ["one", "two"], true)).toBe(false);
  await expect(transition({ ...op, rollback: true })).rejects.toThrow("schema");
  await expect(transition({ ...op, installed: () => ["one","two","three"] })).rejects.toThrow("schema");
  expect(events).toEqual([]);
  expect(schemaFor(".").at(-1)).toMatch(/^\d+:[a-f0-9]{64}$/u);
});

it("refuses enrollment changes from a stale kit or after a committed migration leaves old code inactive", async () => {
  const { op, events } = scenario();
  const host = (...args) => events.push(args.join(" "));
  await expect(changeEnrollment("public", { ...op, host })).rejects.toThrow("active revision");
  const active = { ...op, host, target: op.old };
  op.migrate();
  await expect(changeEnrollment("invited", active)).rejects.toThrow("Schema mismatch");
  expect(events).toEqual(["migrate"]);
});

it("applies a valid enrollment policy only to a matching release and checks it before restarting", async () => {
  const { op, events } = scenario();
  const active = { ...op, target: op.old, host: (...args) => events.push(args.join(" ")) };
  await expect(changeEnrollment("invalid", active)).rejects.toThrow("Invalid enrollment");
  await changeEnrollment("closed", active);
  expect(events).toEqual(["stop", "enrollment closed", "check old", "start old"]);
});

it("can return to a same-schema release after a failed health check", async () => {
  const { op, events } = scenario();
  await expect(transition({ ...op, schema: () => ["one"], activate(name) {
    op.activate(name);
    if (name === "next") throw new Error("stalled");
  } })).rejects.toThrow("previous code restored");
  expect(events).toEqual(["stop","backup","retain old","start next","stop","start old"]);
});

it("installs failure alerts and separate daily backup and progress checks", () => {
  for (const unit of ["backup","monitor"]) {
    const file = name => readFileSync(new URL("./nutshell-" + unit + "." + name, import.meta.url), "utf8");
    expect(file("service")).toContain("OnFailure=nutshell-alert.service");
    expect(file("timer")).toContain(unit === "backup" ? "02:30:00 UTC" : "OnUnitActiveSec=5min");
  }
});
