# Contributing to Ochotona

Ochotona is in the planning and early development stage. The architecture,
application stack, integrations, and license are not yet finalized. Discuss
substantial design choices or major dependencies with Phil before
implementation. The integrated installation and standalone local experience
are product requirements; consult [docs/product.md](docs/product.md) and
[PLAN.md](PLAN.md). Technical proposals must explain how component installation,
updates, backup, and recovery remain one product workflow. Agents must also follow
[AGENTS.md](AGENTS.md).

## Branches and commits

1. Fetch the latest `main` and create a descriptive branch, such as
   `takumi/service-model`, `codex/contribution-rules`, or `docs/project-status`.
2. Keep the change focused. Split unrelated features, refactoring, formatting,
   dependency updates, and bug fixes into separate PRs when practical.
3. Make meaningful commits using [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/):

   ```text
   docs: document the contribution workflow
   feat(access): add a service access policy model
   fix(sync): preserve pending changes while offline
   ```

   Use an imperative description and an optional scope. Common types are `feat`,
   `fix`, `docs`, `refactor`, `test`, `build`, `ci`, `perf`, and `chore`. Explain
   non-obvious reasons in the commit body. Mark breaking changes with `!` and a
   `BREAKING CHANGE:` explanation when applicable.
4. Prefer additional explanatory commits while iterating on a PR. Do not rewrite
   shared history. Never force-push or delete `main`; rewriting your own feature
   branch requires explicit permission and `--force-with-lease`.

Source, comments, technical documentation, commit messages, and PRs are written in
English. Communication with the founder may be in German. Do not forge another
person's authorship; agent work must identify the agent in the PR description.

## Pull requests

Use the PR template to explain the problem, resulting behavior, validation, and
material limitations. The PR title must follow Conventional Commits because it
becomes the commit title on `main`. Keep the description suitable for a reviewer
who has not read the preceding chat.

Open a draft while work is incomplete or significant decisions remain open.
Request review when ready. Resolve feedback on the same PR, keep the description
current, and resolve review conversations after addressing them. Do not silently
expand scope during review.

Phil (`@PHIL0000`) reviews and merges contributions. Only his account may
update `main`, and changes must go through a PR. No additional formal approval
count is required while he is the sole human maintainer; this avoids requiring
him to approve his own PRs. `CODEOWNERS` routes review requests to him. Agents
must not merge or publish releases without his explicit authorization.

## Validation

Run checks appropriate to the actual change and record the commands and results
in the PR. For documentation changes, inspect the rendered Markdown where useful,
check local links, and run `git diff --check`. For code changes, use the project's
documented build, test, and lint commands once a toolchain exists. Add meaningful
tests for changed behavior where appropriate.

There is no application build or test toolchain yet. State that limitation;
do not claim a successful build or require nonexistent CI checks. Required CI
checks will be added when the chosen stack provides useful checks.

Before publishing, review `git status` and the complete diff. Never include
tokens, credentials, private homelab details, raw private planning documents, or
unrelated files. A running service or successful API request is not evidence that
all behavior, security, or recovery has been tested.

## Merge and history

`main` accepts squash merges only and keeps a linear history. Each coherent PR
becomes one commit, using the PR title as the commit title and the PR description
as its body. Before merging, Phil checks that both accurately describe the
final change and its validation. Feature branches are deleted automatically
after merge; active branches and open PRs are not cleanup targets.

Discuss substantial architecture choices first and record them using the
[decision template](docs/decisions/template.md), with sequential filenames such as
`0001-local-source-of-truth.md`. Preserve superseded
decisions and link their replacements. Contributors must not select a license
or treat planned features as implemented functionality.
