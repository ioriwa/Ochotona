<p align="center">
  <img src="assets/hero.svg" alt="Ochotona" width="320" />
</p>

<p align="center">
  <strong>Local first. Connected everywhere.</strong>
</p>

---

Ochotona is an independent, local-first application for managing self-hosted
services and their local and remote accessibility.

The product goal is **one installation, one web interface, and a managed local
reverse proxy included in the package**. Users should not have to install and
connect a controller, a proxy, and several management dashboards themselves.
The supported setup provisions original upstream artifacts automatically;
Ochotona does not need to contain or fork the proxy/provider source code.

## One product, optional external access

Install Ochotona, add a service, and choose how it should be reachable. Ochotona
should manage the required local components and show proposed access changes
before applying them. Its package may contain multiple processes or containers;
they share an installation, configuration, update, and backup workflow.
Component updates have an independent lifecycle: a compatible upstream release
should pass automated qualification and become installable without a new
Ochotona application release. New native UI or policy semantics can still require
integration changes. See [component updates](docs/updates.md).

**Standalone local operation must work without Pangolin, NetBird, a VPS, or a
cloud account.** The bundled local proxy provides the local traffic path;
Ochotona owns service configuration and administration. DNS and certificate
requirements must be handled explicitly during setup rather than hidden behind
an assumed working domain or internet connection.

Pangolin is the intended first optional remote-access integration, with NetBird
as a later alternative. They extend Ochotona rather than define its core.
A remote server, domain, account, or provider credential may still be needed
for a selected external-access mode; setup must explain those requirements.

## Planned capabilities

- A single web UI for services, domains, and access settings
- A bundled and automatically configured local reverse proxy
- Local-only, VPN-only, and public access modes, where the selected components
  can actually enforce the requested protections
- Locally persisted configuration and administration during internet outages
- Explicit plan, confirmation, and observed result for access-changing operations
- Optional DNS integrations, initially evaluating UniFi
- Optional remote-access integrations, initially evaluating Pangolin
- Pending-change tracking and safe reconciliation after connectivity returns
- Product-level installation, updates, backup, and recovery
- Independently versioned original components, automated compatibility checks,
  and update policies that minimize routine manual maintenance
- Local logs and status, with emergency controls whose reachability limits are
  clearly shown

These are product requirements and planned capabilities, **not implemented
features**. See [product requirements](docs/product.md), the
[proposed architecture](docs/architecture.md),
[synchronization and failure requirements](docs/synchronization.md), and the
[development plan](PLAN.md).

## Why Ochotona?

Ochotona is the scientific genus name of the pika — a small, resilient animal known for its distinctive calls and ability to survive in harsh mountain environments.

Many pikas collect and store supplies to prepare for difficult conditions, live in protected rocky habitats, and use calls to communicate and warn others of danger.

These characteristics reflect the philosophy behind Ochotona: independence, resilience, connectivity, and a protected home.

Just like a pika prepares for challenging conditions, Ochotona aims to keep your infrastructure manageable even when the outside world becomes unavailable.

## Project status

Ochotona is in the early development phase. A first **local vertical slice** is
implemented on the `takumi/local-vertical-slice` branch (pending review): one
installation with a web UI, service management with explicit plan/confirm/apply,
a managed original Traefik artifact, SQLite persistence, and a backup/restore
path. It is not a released product yet. See the
[local slice runbook](docs/local-slice.md) for what runs, how, and what has
and has not been verified. Everything else below remains planned.

The integrated product experience is the agreed direction. Component choices,
application stack, storage format, integrations, and packaging details still
need validation beyond the first slice.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) for the branch, commit, PR, and validation
workflow. Coding agents must also follow [AGENTS.md](AGENTS.md). Significant
architecture decisions use the [decision template](docs/decisions/template.md).

## License

The project's final license has not yet been determined.
