import { randomBytes } from "node:crypto";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import { providerGoogle, readProvider, saveProvider } from "./provider-settings.ts";

const client = {
  GOOGLE_CLIENT_ID: "local-test.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: randomBytes(24).toString("base64url"),
};

beforeEach(() => {
  const temporary = mkdtempDisposableSync(join(tmpdir(), "nutshell-google-"));
  const cwd = vi.spyOn(process, "cwd").mockReturnValue(temporary.path);
  return () => {
    cwd.mockRestore();
    temporary.remove();
  };
});

it("uses only a complete Google pair from the environment when the setup page is unused", () => {
  expect(providerGoogle({})).toBeUndefined();
  expect(() => providerGoogle({ GOOGLE_CLIENT_ID: client.GOOGLE_CLIENT_ID })).toThrow();
  expect(() => providerGoogle({ GOOGLE_CLIENT_SECRET: client.GOOGLE_CLIENT_SECRET })).toThrow();
  expect(providerGoogle({ ...client, OTHER: "ignored" })).toEqual(client);
  expect(readProvider("google")).toBeUndefined();
});

it("keeps the saved client intact across restarts, shell overrides and repeated submissions", () => {
  expect(() => saveProvider("google", { ...client, GOOGLE_CLIENT_ID: "unrelated.example" })).toThrow();
  expect(() => saveProvider("google", { ...client, OTHER: "unexpected" })).toThrow();
  expect(readProvider("google")).toBeUndefined();
  saveProvider("google", client);
  const other = { ...client, GOOGLE_CLIENT_SECRET: randomBytes(24).toString("base64url") };
  expect(() => saveProvider("google", other)).toThrow();
  expect(providerGoogle(other)).toEqual(client);
  expect(providerGoogle({ GOOGLE_CLIENT_ID: "wrong" })).toEqual(client);
  expect(readProvider("google")).toEqual(client);
});
