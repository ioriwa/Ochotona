import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, isLoopbackBind, nonLoopbackBindEntries } from "./config.js";

function tempEnv(): NodeJS.ProcessEnv {
  return { OCHOTONA_STATE_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "ochotona-cfg-")) };
}

const OPT_IN = "1";

describe("loadConfig local-only enforcement", () => {
  it("defaults every bind to loopback and stays local-only without warnings", () => {
    const warnings: string[] = [];
    const cfg = loadConfig(tempEnv(), (m) => warnings.push(m));
    expect(cfg.proxyBind).toBe("127.0.0.1");
    expect(cfg.uiBind).toBe("127.0.0.1");
    expect(cfg.proxyApiBind).toBe("127.0.0.1");
    expect(cfg.allowNonLocalBinds).toBe(false);
    expect(warnings).toHaveLength(0);
    expect(nonLoopbackBindEntries(cfg)).toHaveLength(0);
  });

  it("refuses a non-loopback bind without the explicit opt-in (fail-closed)", () => {
    const env = { ...tempEnv(), OCHOTONA_PROXY_BIND: "0.0.0.0" };
    expect(() => loadConfig(env, () => {})).toThrow(
      /Refusing to start: OCHOTONA_PROXY_BIND=0\.0\.0\.0 is not a loopback/,
    );
    expect(() => loadConfig(env, () => {})).toThrow(/OCHOTONA_ALLOW_NONLOCAL_BINDS=1/);
  });

  it("refuses a non-loopback UI bind without opt-in too", () => {
    const env = { ...tempEnv(), OCHOTONA_UI_BIND: "10.0.0.5" };
    expect(() => loadConfig(env, () => {})).toThrow(/OCHOTONA_UI_BIND=10\.0\.0\.5/);
  });

  it("accepts a non-loopback bind with explicit opt-in, warning and flagging it", () => {
    const warnings: string[] = [];
    const env = {
      ...tempEnv(),
      OCHOTONA_PROXY_BIND: "0.0.0.0",
      OCHOTONA_ALLOW_NONLOCAL_BINDS: OPT_IN,
    };
    const cfg = loadConfig(env, (m) => warnings.push(m));
    expect(cfg.proxyBind).toBe("0.0.0.0");
    expect(cfg.allowNonLocalBinds).toBe(true);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/OCHOTONA_PROXY_BIND=0\.0\.0\.0 is not a loopback/);
    expect(warnings[0]).toMatch(/managed proxy/);
    expect(warnings[0]).toMatch(/NON-LOCAL/);
    const entries = nonLoopbackBindEntries(cfg);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual({
      source: "OCHOTONA_PROXY_BIND",
      bind: "0.0.0.0",
      role: "the managed proxy",
    });
  });

  it("flags each non-loopback bind separately when several are configured", () => {
    const warnings: string[] = [];
    const env = {
      ...tempEnv(),
      OCHOTONA_PROXY_BIND: "0.0.0.0",
      OCHOTONA_UI_BIND: "0.0.0.0",
      OCHOTONA_ALLOW_NONLOCAL_BINDS: "true",
    };
    const cfg = loadConfig(env, (m) => warnings.push(m));
    expect(nonLoopbackBindEntries(cfg).map((e) => e.source).sort()).toEqual([
      "OCHOTONA_PROXY_BIND",
      "OCHOTONA_UI_BIND",
    ]);
    expect(warnings).toHaveLength(2);
  });

  it("flags non-loopback hostnames as well (cannot be assumed loopback)", () => {
    const warnings: string[] = [];
    const env = {
      ...tempEnv(),
      OCHOTONA_PROXY_API_BIND: "traefik",
      OCHOTONA_ALLOW_NONLOCAL_BINDS: OPT_IN,
    };
    loadConfig(env, (m) => warnings.push(m));
    expect(warnings.some((w) => /OCHOTONA_PROXY_API_BIND=traefik/.test(w))).toBe(true);
  });

  it("only exact truthy values count as opt-in (fail-closed against typos)", () => {
    for (const value of ["yes", "on", "enabled", "0", "false", "", " true1 "]) {
      const env = {
        ...tempEnv(),
        OCHOTONA_PROXY_BIND: "0.0.0.0",
        OCHOTONA_ALLOW_NONLOCAL_BINDS: value,
      };
      expect(
        () => loadConfig(env, () => {}),
        `value '${value}' must not count as opt-in`,
      ).toThrow(/Refusing to start/);
    }
    for (const value of ["1", "true", " TRUE ", "true"]) {
      const env = {
        ...tempEnv(),
        OCHOTONA_PROXY_BIND: "0.0.0.0",
        OCHOTONA_ALLOW_NONLOCAL_BINDS: value,
      };
      expect(() => loadConfig(env, () => {}), `value '${value}' counts as opt-in`).not.toThrow();
    }
  });

  it("opt-in with all-loopback binds produces no warnings", () => {
    const warnings: string[] = [];
    const env = { ...tempEnv(), OCHOTONA_ALLOW_NONLOCAL_BINDS: OPT_IN };
    loadConfig(env, (m) => warnings.push(m));
    expect(warnings).toHaveLength(0);
  });

  it("accepts ::1 and localhost as loopback", () => {
    expect(isLoopbackBind("::1")).toBe(true);
    expect(isLoopbackBind("localhost")).toBe(true);
    expect(isLoopbackBind("127.0.0.1")).toBe(true);
    expect(isLoopbackBind("0.0.0.0")).toBe(false);
    expect(isLoopbackBind("10.0.0.5")).toBe(false);
  });
});