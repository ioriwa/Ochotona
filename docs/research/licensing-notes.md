# Licensing notes: Pangolin reference material

Status: Research note, not legal clearance
Date: 2026-12-07
Reference: `github.com/fosrl/pangolin` at revision
`4b314f65690300f88709ef65507fce911046b5d9` (2026-12-07), read-only local clone.

This note records concrete licensing evidence found in the upstream repository.
It is an engineering summary for planning purposes, **not legal advice**. Any
decision to fork, derive from, or incorporate upstream material requires an
explicit decision by Phil. Ochotona's own license is not yet chosen and is not
selected here.

## 1. Repository license (`LICENSE`, structure summarized in paraphrase)

The upstream `LICENSE` states (copyright 2025 Fossorial, Inc.):

1. Files with a **Fossorial Commercial License** header are governed by that
   license; "Unauthorized use, copying, modification, or distribution is
   strictly prohibited."
2. Files with an **AGPL-3** header are governed by AGPL-3, and are
   alternatively available under the commercial license.
3. **Files without a license header default to AGPL-3**, also dual-available
   commercially.
4. Third-party components keep their own licenses.

## 2. Per-file header evidence (at the pinned revision)

- `license_header_checker.py` exists at the repository root and enforces that
  every file under `server/private/` starts with the Fossorial Commercial
  License header (confirmed by `docs/enterprise-private-code.md` and
  `AGENTS.md`).
- Count at revision `4b314f65`: **281 files** under `server/private/` match
  the Fossorial Commercial License header
  (`grep -rl "Fossorial Commercial License" server/private --include=*.ts | wc -l`).
- Public files under `server/`, `src/`, `cli/`, `install/` carry no per-file
  license header, so by the repository LICENSE they default to AGPL-3.
- Enterprise-only build switching (`tsconfig.enterprise.json`,
  `tsconfig.saas.json`, `esbuild.mjs`) shows the private code is compiled only
  into commercial builds.

## 3. Consequences for Ochotona

1. **No code copying.** Copying AGPL-3 upstream code into Ochotona would place
   Ochotona under AGPL-3 obligations (or conflict with whatever license Phil
   chooses). Even "small" copies are out.
2. **No private-code reuse at all.** `server/private/` material is
   commercially restricted; it may be read for understanding but never reused.
3. **Analysis and patterns are usable.** Facts about architecture, schema
   shapes, API conventions, and feature boundaries are not copyrightable
   expression; Ochotona implements its own designs inspired by the analysis in
   `pangolin-architecture-analysis.md`. Where an idea is closely modeled on a
   specific upstream design, it should be implemented independently and
   documented as inspiration, with no copied code, identifiers, or text.
4. **AGPL as a distribution consideration.** If Ochotona ever *integrated by
   linking* against Pangolin (rather than talking to it over its API), AGPL
   network/copyleft implications would need review. The planned provider
   integration model (Ochotona calls Pangolin's integration API as an external
   service) avoids that coupling.
5. **No license selection.** Ochotona's license remains unchosen; this note
   explicitly does not propose one.

## 4. Unresolved reuse decisions (for Phil)

- Whether any upstream material (docs snippets, schema ideas) may be quoted or
  paraphrased closely, and under what attribution.
- Whether Ochotona's eventual license choice (e.g., permissive vs copyleft)
  should consider the AGPL ecosystem it plans to integrate with.
- Whether a Pangolin *fork* is ever desirable; current position: no, integrate
  via API instead.