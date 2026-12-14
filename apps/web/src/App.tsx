import { useEffect, useState } from "react";
import { api } from "./api";
import type {
  CatalogExposure, Plan, ProductState, Service, ServiceSpec, UpdateApplyOutcome, UpdateHistoryEntry, UpdatePlanView,
} from "./types";
import "./styles.css";

const EMPTY_SPEC: ServiceSpec = {
  name: "",
  upstream: { host: "", port: 3000, protocol: "http" },
  reachability: "local",
};

export function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [setupComplete, setSetupComplete] = useState(true);
  const [appVersion, setAppVersion] = useState("");
  const [state, setState] = useState<ProductState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState<Service | "new" | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [catalog, setCatalog] = useState<CatalogExposure | null>(null);
  const [updatePlan, setUpdatePlan] = useState<UpdatePlanView | null>(null);
  const [updates, setUpdates] = useState<UpdateHistoryEntry[]>([]);
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    try {
      const s = await api.authStatus();
      setSetupComplete(s.setupComplete);
      setAppVersion(s.appVersion);
      if (s.authenticated) {
        setAuthed(true);
        setState(await api.state());
        setCatalog(await api.catalog());
        setUpdates((await api.updateHistory()).updates);
      } else {
        setAuthed(false);
      }
    } catch (err) {
      setError((err as Error).message);
    }
  };

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, []);

  const flash = (msg: string | null, err?: string | null) => {
    setNotice(msg);
    setError(err ?? null);
    if (msg || err) setTimeout(() => { setNotice(null); setError(null); }, 8000);
  };

  if (authed === null) return <div className="page">Loading…</div>;

  if (!authed) {
    return (
      <AuthScreen
        setupComplete={setupComplete}
        error={error}
        onSubmit={async (password) => {
          try {
            if (setupComplete) await api.login(password);
            else await api.setup(password);
            await refresh();
          } catch (err) {
            flash(null, (err as Error).message);
          }
        }}
      />
    );
  }

  const doSave = async (spec: ServiceSpec, id?: string) => {
    setBusy(true);
    try {
      if (id) await api.updateService(id, spec);
      else await api.createService(spec);
      setEditing(null);
      setDialogError(null);
      flash("Service saved as desired state. Review and apply the change to enforce it.");
      await refresh();
    } catch (err) {
      // Validation refusals stay visible inside the dialog until retried or
      // cancelled; they must not vanish behind an auto-clearing banner.
      setDialogError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const doDelete = async (svc: Service) => {
    if (!confirm(`Delete service '${svc.spec.name}'? The removal is applied on the next apply.`)) return;
    try {
      await api.deleteService(svc.id);
      flash("Deletion recorded. Review and apply to remove it from the proxy.");
      await refresh();
    } catch (err) {
      flash(null, (err as Error).message);
    }
  };

  const doPlan = async () => {
    setBusy(true);
    try {
      setPlan(await api.plan());
    } catch (err) {
      flash(null, (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const doApply = async () => {
    if (!plan) return;
    setBusy(true);
    try {
      const res = await api.apply(plan.confirmToken);
      flash(
        res.operation.status === "applied"
          ? `Apply ${res.operation.status}. Observed routers: ${res.observedRouters.map((r) => r.name).join(", ") || "none"}.`
          : `Apply finished with status '${res.operation.status}'. Observed routers: ${res.observedRouters.map((r) => r.name).join(", ") || "none"}.`,
        res.error ?? null,
      );
      await refresh();
    } catch (err) {
      flash(null, (err as Error).message);
    } finally {
      // The confirm token is single-use server-side and is consumed by the
      // attempt even when the apply fails; never offer a retry with a spent
      // token. A fresh plan is required.
      setPlan(null);
      setBusy(false);
    }
  };

  const doBackup = async () => {
    setBusy(true);
    try {
      const res = await api.createBackup();
      flash(`Backup created: ${res.path}`);
    } catch (err) {
      flash(null, (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const doPlanUpdate = async (component: string, version: string) => {
    setBusy(true);
    try {
      setUpdatePlan(await api.planUpdate(component, version));
    } catch (err) {
      flash(null, (err as Error).message);
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const doApplyUpdate = async () => {
    if (!updatePlan) return;
    setBusy(true);
    try {
      const result = await api.applyUpdate(updatePlan.confirmToken);
      const observed = result.observed?.componentVersion
        ? ` Observed proxy version: ${result.observed.componentVersion}.`
        : result.observed
          ? " No proxy version was observable."
          : "";
      if (result.status === "applied") {
        flash(`Update applied: the proxy itself reports ${result.component} ${result.toVersion}.${observed}`);
      } else if (result.status === "selected") {
        // Selection is recorded, but it is not evidence of an update.
        flash(`Not applied — selection recorded only. ${result.error ?? ""}`.trim());
      } else {
        const label = result.status === "refused" ? "Update refused" : "Update failed";
        flash(null, `${label}: ${result.error ?? "no reason recorded"}.${observed}`);
      }
      await refresh();
    } catch (err) {
      flash(null, (err as Error).message);
    } finally {
      // The confirm token is single-use and spent by every apply attempt
      // (refused or failed included); the plan card must not offer a retry
      // with a dead token.
      setUpdatePlan(null);
      setBusy(false);
    }
  };

  const s = state!;
  const activeServices = s.services.filter((x) => !x.deleted);
  const deletedServices = s.services.filter((x) => x.deleted);
  const openEditor = (target: Service | "new") => {
    setDialogError(null);
    setEditing(target);
  };
  return (
    <div className="page">
      <header>
        <h1>Ochotona <span className="version">v{appVersion}</span></h1>
        <div className="statusbar">
          {s.exposure.localOnly ? (
            <span className="ok" title="All configured binds are loopback addresses; public reachability is refused.">
              local only
            </span>
          ) : (
            <span
              className="warn"
              title={s.exposure.nonLoopbackBinds
                .map((b) => `${b.source}=${b.bind} (${b.role})`)
                .join("\n")}
            >
              non-local binds configured
            </span>
          )}
          <span className={s.proxy.health?.reachable ? "ok" : "bad"}>
            proxy {s.proxy.health?.reachable ? "reachable" : "unreachable"}
          </span>
          {s.proxy.component && (
            <span className="muted">
              traefik {s.proxy.component.version} · {s.proxy.component.artifactDigest.slice(0, 12)}… · {s.proxy.component.state}
            </span>
          )}
          <span className="muted">rev {s.desiredRevision}{s.appliedRevision !== null ? ` / applied ${s.appliedRevision}` : ""}</span>
          {s.proxy.drift.length > 0 && <span className="warn">{s.proxy.drift.length} drift item(s)</span>}
          <button onClick={doBackup} disabled={busy}>Backup now</button>
        </div>
      </header>

      {(notice || error) && (
        <div className={error ? "banner error" : "banner ok"}>
          {error ?? notice}
        </div>
      )}

      {s.proxy.drift.length > 0 && (
        <section className="card">
          <h2>Observed drift</h2>
          <ul>{s.proxy.drift.map((d, i) => <li key={i}>{d}</li>)}</ul>
        </section>
      )}

      <section className="card">
        <div className="row">
          <h2>Local services</h2>
          <button onClick={() => openEditor("new")} disabled={busy}>Add service</button>
          <button onClick={doPlan} disabled={busy}>Review changes</button>
        </div>
        {activeServices.length === 0 && <p className="muted">No services yet.</p>}
        <table>
          <thead>
            <tr><th>Name</th><th>Upstream</th><th>Reachability</th><th>Status</th><th></th></tr>
          </thead>
          <tbody>
            {activeServices.map((svc) => (
              <tr key={svc.id}>
                <td>{svc.spec.name}.ochotona.local</td>
                <td>{svc.spec.upstream.protocol}://{svc.spec.upstream.host}:{svc.spec.upstream.port}</td>
                <td>local only</td>
                <td>
                  <span className={`badge ${svc.status}`}>{svc.status}</span>
                  {svc.lastError && <div className="muted small">{svc.lastError}</div>}
                </td>
                <td>
                  <button onClick={() => openEditor(svc)} disabled={busy}>Edit</button>
                  <button onClick={() => doDelete(svc)} disabled={busy}>Delete</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {deletedServices.length > 0 && (
          <>
            <h3>Deleted — removed on next apply</h3>
            <p className="muted small">
              Deletion is recorded as desired state, not executed immediately; the routes stay
              until the next apply removes them from the proxy. Records are kept for audit.
            </p>
            <ul className="muted small">
              {deletedServices.map((svc) => (
                <li key={svc.id}>
                  {svc.spec.name}.ochotona.local → {svc.spec.upstream.host}:{svc.spec.upstream.port}
                  <span className="badge pending"> pending removal</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      {editing && (
        <ServiceDialog
          initial={editing === "new" ? EMPTY_SPEC : editing.spec}
          busy={busy}
          error={dialogError}
          onCancel={() => { setEditing(null); setDialogError(null); }}
          onSave={(spec) => doSave(spec, editing === "new" ? undefined : editing.id)}
        />
      )}

      {plan && (
        <section className="card plan">
          <h2>Planned changes (revision {plan.desiredRevision})</h2>
          {plan.changes.length === 0 && <p>No pending changes.</p>}
          <ul>
            {plan.changes.map((c, i) => (
              <li key={i}>
                <span className={`badge ${c.kind}`}>{c.kind}</span> {c.detail}
                {c.accessExpanding && <span className="warn"> — expands reachability</span>}
              </li>
            ))}
          </ul>
          {plan.refusals.map((r, i) => <p key={i} className="error">Refused: {r}</p>)}
          {plan.accessExpanding && (
            <p className="warn">
              This changes which hosts can reach services. Confirm to apply.
            </p>
          )}
          <div className="row">
            <button onClick={doApply} disabled={busy || plan.changes.length === 0}>
              Confirm &amp; apply
            </button>
            <button onClick={() => setPlan(null)} disabled={busy}>Discard</button>
            <span className="muted small">Token expires {new Date(plan.tokenExpiresAt).toLocaleTimeString()}</span>
          </div>
        </section>
      )}

      {catalog && (
        <section className="card">
          <h2>Components &amp; updates</h2>
          <p className="muted small">
            Application version stays {catalog.appVersion}; component versions update independently through qualified catalog candidates.
            {catalog.catalog.available ? (
              <> Catalog revision {catalog.catalog.revision}{catalog.catalog.fromCache ? " (cached)" : ""}.</>
            ) : (
              <span className="warn"> Catalog unavailable: {catalog.catalog.errors.join("; ") || "no valid revision"}.</span>
            )}
          </p>
          {catalog.components.map((c) => (
            <div key={c.name}>
              <h3>
                {c.name}{" "}
                {c.installed && (
                  <span className="muted small">
                    installed {c.installed.version} · {c.installed.artifactDigest.slice(0, 12)}… · {c.installed.state}
                  </span>
                )}
              </h3>
              <table>
                <thead>
                  <tr><th>Version</th><th>Qualification</th><th>Artifact digest</th><th>Group / constraints</th><th></th></tr>
                </thead>
                <tbody>
                  {c.versions.map((v) => {
                    const isInstalled = c.installed?.version === v.version;
                    const canPlan = v.status === "qualified" && !isInstalled && catalog.catalog.available;
                    return (
                      <tr key={v.version}>
                        <td>{v.version}{isInstalled && <span className="badge applied"> installed</span>}</td>
                        <td>
                          <span className={`badge ${v.status === "qualified" ? "applied" : v.status === "withheld" ? "error" : "draft"}`}>{v.status}</span>
                          {v.withheldReason && <div className="muted small">{v.withheldReason}</div>}
                        </td>
                        <td className="muted small">{v.platforms.map((p) => `${p.platform}: ${p.sha256.slice(0, 12)}…`).join(", ")}</td>
                        <td className="muted small">
                          {v.group ? `group ${v.group}` : ""}
                          {v.constraints?.minAppVersion ? ` · app ≥ ${v.constraints.minAppVersion}` : ""}
                          {v.constraints?.maxAppVersion ? ` · app ≤ ${v.constraints.maxAppVersion}` : ""}
                        </td>
                        <td>
                          {canPlan && (
                            <button onClick={() => doPlanUpdate(c.name, v.version)} disabled={busy}>
                              Plan update
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ))}
          {updates.length > 0 && (
            <>
              <h3>Update history</h3>
              <p className="muted small">
                Status is observation-based: “applied” only when the proxy itself reported the target
                version; “selected” records a digest-pinned selection without an update. Refusals and
                failures show their recorded reason.
              </p>
              <ul className="muted small">
                {updates.slice(0, 8).map((u) => (
                  <li key={u.id}>
                    <span className={`badge ${updateStatusClass(u.status)}`}>{u.status}</span>{" "}
                    {u.component} {u.fromVersion ?? "none"} → {u.toVersion}
                    {u.platform ? ` (${u.platform})` : ""} · {new Date(u.createdAt).toLocaleString()}
                    {u.observed?.componentVersion && u.observed.componentVersion !== u.toVersion && (
                      <span className="warn"> — proxy observed reporting {u.observed.componentVersion}</span>
                    )}
                    {u.error ? <div className={u.status === "applied" ? "muted small" : "error small"}>{u.error}</div> : null}
                  </li>
                ))}
                {updates.length > 8 && (
                  <li className="muted small">
                    Showing the 8 most recent of {updates.length} recorded entries; the server
                    retains up to 50.
                  </li>
                )}
              </ul>
            </>
          )}
        </section>
      )}

      {updatePlan && (
        <section className="card plan">
          <h2>Planned component update</h2>
          <ul>
            <li>{updatePlan.component} {updatePlan.fromVersion ?? "(none)"} → <strong>{updatePlan.toVersion}</strong> ({updatePlan.platform})</li>
            <li>Artifact digest {updatePlan.artifactDigest.slice(0, 16)}… (catalog revision {updatePlan.catalogRevision})</li>
            <li>
              App version {updatePlan.appVersion} satisfies constraints:{" "}
              {updatePlan.constraints.appVersionSatisfiesMin && updatePlan.constraints.appVersionSatisfiesMax ? " yes" : " no"}
            </li>
            {updatePlan.group && (
              <li>
                Coupled group '{updatePlan.group.name}' moves together: {updatePlan.group.members.join(", ")}
                {Object.entries(updatePlan.group.memberStatuses).some(([, st]) => st !== "qualified") && (
                  <span className="error"> — member statuses: {Object.entries(updatePlan.group.memberStatuses).map(([m, st]) => `${m}=${st}`).join(", ")}</span>
                )}
              </li>
            )}
          </ul>
          <p className="warn">The component reference is updated in place; services and persisted data are preserved.</p>
          <div className="row">
            <button onClick={doApplyUpdate} disabled={busy}>Confirm &amp; apply update</button>
            <button onClick={() => setUpdatePlan(null)} disabled={busy}>Discard</button>
            <span className="muted small">Token expires {new Date(updatePlan.tokenExpiresAt).toLocaleTimeString()}</span>
          </div>
        </section>
      )}

      <footer className="muted small">
        {s.exposure.localOnly ? (
          <>
            Local-only mode: the managed proxy binds to a local address; public reachability is refused, not silently dropped.
          </>
        ) : (
          <>
            <span className="warn">
              Non-local mode (explicit opt-in): {s.exposure.nonLoopbackBinds.map((b) => `${b.source}=${b.bind}`).join(", ")}. Actual exposure still depends on port publishing and firewalling.
            </span>{" "}
            Public reachability of services is refused, not silently dropped.
          </>
        )}
        DNS for *.ochotona.local and HTTPS certificates require the documented local setup path and may need connectivity.
      </footer>
    </div>
  );
}

function updateStatusClass(status: string): string {
  switch (status) {
    case "applied": return "applied";
    case "selected": return "pending";
    case "failed":
    case "refused": return "failed";
    default: return "draft";
  }
}

function AuthScreen({
  setupComplete, error, onSubmit,
}: { setupComplete: boolean; error: string | null; onSubmit: (password: string) => void }) {
  const [password, setPassword] = useState("");
  return (
    <div className="page narrow">
      <h1>Ochotona</h1>
      <div className="card">
        <h2>{setupComplete ? "Sign in" : "Create administrator password"}</h2>
        <p className="muted small">
          {setupComplete
            ? "Local administrator account."
            : "This local password is also the recovery path; no external identity provider is required."}
        </p>
        <form onSubmit={(e) => { e.preventDefault(); onSubmit(password); }}>
          <input
            type="password" value={password} autoFocus
            onChange={(e) => setPassword(e.target.value)}
            placeholder={setupComplete ? "Password" : "New password (min. 10 characters)"}
          />
          <button type="submit">{setupComplete ? "Sign in" : "Create account"}</button>
        </form>
        {error && <p className="error">{error}</p>}
      </div>
    </div>
  );
}

function ServiceDialog({
  initial, busy, error, onCancel, onSave,
}: {
  initial: ServiceSpec; busy: boolean; error: string | null;
  onCancel: () => void; onSave: (spec: ServiceSpec) => void;
}) {
  const [spec, setSpec] = useState<ServiceSpec>(initial);
  return (
    <section className="card">
      <h2>{initial.name ? `Edit ${initial.name}` : "Add local service"}</h2>
      {error && <p className="error">{error}</p>}
      <form onSubmit={(e) => { e.preventDefault(); onSave(spec); }}>
        <label>Local name
          <input value={spec.name} required pattern="[a-z0-9](-?[a-z0-9])*"
            onChange={(e) => setSpec({ ...spec, name: e.target.value })} />
        </label>
        <label>Upstream host
          <input value={spec.upstream.host} required
            onChange={(e) => setSpec({ ...spec, upstream: { ...spec.upstream, host: e.target.value } })} />
        </label>
        <label>Upstream port
          <input type="number" min={1} max={65535} required value={spec.upstream.port}
            onChange={(e) => setSpec({ ...spec, upstream: { ...spec.upstream, port: Number(e.target.value) } })} />
        </label>
        <label>Upstream protocol
          <select value={spec.upstream.protocol}
            onChange={(e) => setSpec({ ...spec, upstream: { ...spec.upstream, protocol: e.target.value as "http" | "https" } })}>
            <option value="http">http</option>
            <option value="https">https</option>
          </select>
        </label>
        <p className="muted small">
          Reachability is local only in this release. Public or remote reachability is refused explicitly.
        </p>
        <div className="row">
          <button type="submit" disabled={busy}>Save desired state</button>
          <button type="button" onClick={onCancel} disabled={busy}>Cancel</button>
        </div>
      </form>
    </section>
  );
}