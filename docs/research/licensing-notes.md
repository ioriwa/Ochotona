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

## 3. Project safeguards for reuse

1. **Keep the product independent.** Ochotona's intended package includes a
   managed local proxy and uses optional provider integrations. This does not
   require reimplementing established proxy or VPN components.
2. **Review specific reuse before copying.** No upstream source was copied in
   this research task. Future selection of a library, UI component, or source
   file requires checking its exact license, dependencies, required notices,
   provenance, and compatibility with the chosen project license. Record the
   upstream revision and modifications. This note does not approve any copy.
3. **Do not assume commercial code is reusable.** Public visibility of
   commercially marked files does not establish a right to incorporate or
   redistribute them. Any such use requires the applicable rights.
4. **Distinguish integration from incorporation.** Calling a separately deployed
   provider API and incorporating provider source have different technical and
   licensing implications. A process/API boundary alone is not a blanket legal
   clearance; assess the actual integration rather than promising an exemption.
5. **Leave the license decision open.** The project license, any full fork, and
   concrete code-reuse choices remain separate decisions for Phil. This inventory
   supplies evidence, not a final determination of those obligations.

## 4. Unresolved reuse decisions (for Phil)

- Whether any upstream material (docs snippets, schema ideas) may be quoted or
  paraphrased closely, and under what attribution.
- Whether Ochotona's eventual license choice (e.g., permissive vs copyleft)
  should consider the AGPL ecosystem it plans to integrate with.
- Whether a particular upstream component is worth maintaining locally rather
  than using a library or provider API. A full Pangolin fork is not the current
  product direction; selected, reviewed reuse remains an option.