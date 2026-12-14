import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, isLoopbackBind } from "./config.js";

function tempEnv(): NodeJS.ProcessEnv {
  return { OCHOTONA_STATE_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "ochotona-cfg-")) };
}

describe("loadConfig bind warnings", () => {
  it("does not warn for loopback defaults", () => {
    const warnings: string[] = [];
    const cfg = loadConfig(tempEnv(), (m) => warnings.push(m));
    expect(cfg.proxyBind).toBe("127.0.0.1");
    expect(cfg.uiBind).toBe("127.0.0.1");
    expect(warnings).toHaveLength(0);
  });

  it("flags a non-loopback proxy bind instead of accepting it silently", () => {
    const warnings: string[] = [];
    const env = { ...tempEnv(), OCHOTONA_PROXY_BIND: "0.0.0.0" };
    const cfg = loadConfig(env, (m) => warnings.push(m));
    expect(cfg.proxyBind).toBe("0.0.0.0");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/OCHOTONA_PROXY_BIND=0\.0\.0\.0 is not a loopback/);
    expect(warnings[0]).toMatch(/managed proxy/);
  });

  it("flags a non-loopback UI bind", () => {
    const warnings: string[] = [];
    const env = { ...tempEnv(), OCHOTONA_UI_BIND: "0.0.0.0" };
    loadConfig(env, (m) => warnings.push(m));
    expect(warnings.some((w) => /OCHOTONA_UI_BIND=0\.0\.0\.0/.test(w))).toBe(true);
  });

  it("flags non-loopback hostnames as well (cannot be assumed loopback)", () => {
    const warnings: string[] = [];
    const env = { ...tempEnv(), OCHOTONA_PROXY_API_BIND: "traefik" };
    loadConfig(env, (m) => warnings.push(m));
    expect(warnings.some((w) => /OCHOTONA_PROXY_API_BIND=traefik/.test(w))).toBe(true);
  });

  it("accepts ::1 and localhost as loopback", () => {
    expect(isLoopbackBind("::1")).toBe(true);
    expect(isLoopbackBind("localhost")).toBe(true);
    expect(isLoopbackBind("127.0.0.1")).toBe(true);
    expect(isLoopbackBind("0.0.0.0")).toBe(false);
    expect(isLoopbackBind("10.0.0.5")).toBe(false);
  });
});