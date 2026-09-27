---
name: pushup
description: Quickly publish local repository changes to GitHub through the deterministic pushup runner, with AI judgment limited to semantic scope and commit/PR prose. Use when the user asks Codex to commit, push, open or update a PR, publish changes, or do the full GitHub PR flow.
---

# Pushup

## Execution Ownership

The invoking agent executes this workflow directly. The deterministic runner owns serialized Git and GitHub mutations, so a publisher subagent is not required for ordinary use.

Delegate to the project-scoped `publisher` only when the user explicitly requests publishing isolation. Never have the invoking agent and publisher inspect, stage, commit, push, or mutate pull requests in parallel.

## Responsibility Boundary

Use `tools/pushup/Invoke-Pushup.ps1` for mechanical discovery and publication. Do not independently repeat its status collection, PR-history query, classification, staging, drift checks, validation invocation, commit, push, or PR mutation unless diagnosing a runner failure.

The invoking agent owns semantic decisions: requested whole-file scope, intentional version or serialization changes, branch and commit naming, PR prose, and whether ambiguity requires user direction. The runner owns repository facts, safety invariants, serialized mutations, and the final machine-readable report.

Treat `pushup` as publication of work that has already been implemented and validated. Do not rerun compile or tests during an ordinary pushup. Select `validation.kind = "none"` with the reason that validation was completed during implementation. Run validation inside pushup only when the user explicitly asks for it as part of the publishing request.

## Workflow

1. Run `tools\pushup\Invoke-Pushup.ps1 -Phase Inspect`.
2. Read the compact summary and `inspection.json`. Open detailed diffs only where semantic scope or prose requires them; do not emit every full diff into context by default.
3. Create the ignored manifest described in `tools/pushup/README.md`, selecting explicit whole files, no validation by default, and complete commit/PR prose. After separately resolving an aborted base merge, a clean inspected branch may use an empty allowlist to resume pushing and PR mutation without manufacturing another commit.
4. Run `tools\pushup\Invoke-Pushup.ps1 -Phase Publish -ManifestPath <manifest-path>` once.
5. Return the runner report: branch, commit hash/message, PR URL and create/update action, and excluded dirty paths. Mention validation only when the user explicitly requested it or publication could not proceed because of it.

`Inspect` first refreshes the configured remote base ref, then records whether HEAD contains that exact base commit. `Publish` stages only the allowlist, runs `git diff --cached --check`, executes any explicitly requested validation, rejects changes to HEAD/base/index/worktree/PR state, commits, integrates the exact inspected base when every dirty path was selected, pushes without force, and creates or updates the deterministically selected PR.

## Scope And Validation Decisions

- Include only files belonging to the request. If a file mixes requested and unrelated hunks, or is a rename/copy requiring a path pair, V1 cannot publish it safely; stop and report that the selection is unsupported.
- Include coordinated intentional Unity `bundleVersion` and Android build-number changes when release, package, dependency, or version work is in scope. Otherwise record the user's explicit exclusion through the manifest policy. Stop on inconsistent one-sided changes.
- Default to `none` because validation belongs to implementation, not publication. If the user explicitly requests validation during pushup, use `unityVerification` with exact tests for Unity runtime behavior or `powershellTests` for the pushup runner.

## Communication

Keep ordinary pushup interaction terse. Send one brief start update, perform inspection and publication without narrating each mechanical step, then report the result. Add intermediate commentary only for a decision the user must make or a runner failure that prevents publication.
- New PRs default to draft unless the user explicitly asks for ready-for-review. Preserve an existing PR's draft state.

## V1 Stop Conditions

The runner deliberately does not perform partial-hunk staging, rebase, cherry-pick, stash, reset, conflict resolution, force push, arbitrary shell validation, or broad automatic recovery after partial mutation. It fetches the latest configured base during `Inspect`. When HEAD is behind, publication requires every dirty path to be selected; after committing the validated tree, the runner merges that exact base commit and aborts safely if Git reports conflicts.

When one of these conditions occurs, preserve the runner state and report the exact recovery needed. Do not bypass its checks with manual publishing commands. After the condition is resolved, begin again with `Inspect`.

## PR Description Format

Organize the PR description by feature, capability, workstream, or user-facing area. Each `###` subsection under `## Changes` should represent one coherent effort, such as `Voice Chat`, `Board Persistence`, `Multiplayer Reconnection`, or `Test Infrastructure`.

Do not use change types such as `New Features`, `Bug Fixes`, `Refactors`, or `Test Improvements` as the primary grouping when several items belong to the same capability. Keep implementation, fixes, tests, tooling, documentation, and dependency changes for a capability together so reviewers can understand the larger effort in one place.

Choose groups from the purpose and behavior of the diff, not merely its folders or file names. Prefer a small number of meaningful groups over a long list of narrowly named components. If an item supports multiple groups, place it with the capability it primarily enables and avoid repeating it.

Within a capability group:

- Lead with the outcome or behavior, then include implementation details only when review-relevant.
- For bug fixes, state what the bug was and its impact, not only how it was fixed.
- For new features, state the feature and its purpose.
- Mention tests alongside the behavior they cover instead of collecting them into a distant test section.
- Optionally prefix bullets with concise labels such as `Fix:`, `Feature:`, `Tests:`, or `Tooling:` when a group mixes several change types.

Use a standalone cross-cutting group such as `Developer Tooling`, `Build and Dependencies`, or `Documentation` only when those changes genuinely span multiple capabilities or form their own coherent workstream.

Use `Risk / Notes` only for concrete review-relevant risks, constraints, or decisions in the diff. Omit generic reminders such as asking reviewers to manually rerun tests, verifying runtime behavior outside the submitted validation, or noting that a CLI build is not exhaustive.

Use this shape:

```markdown
## Summary

One short paragraph explaining the purpose of the PR.

## Changes

### <Feature or Capability A>
- Feature: ...
- Fix: ...
- Tests: ...

### <Feature or Capability B>
- ...

## User / Developer Impact

- ...
```

When only one coherent capability is present, use one capability subsection rather than inventing multiple groups. For very small PRs, bullets may appear directly under `## Changes` if another heading would add no clarity.

When updating an existing PR body, preserve useful existing context, regroup flat change-type lists by capability when the diff supports it, and add or revise sections without duplicating equivalent content.

## Final Response

Report:

- branch name
- commit hash and message
- PR URL and whether it was created or updated
- validation run, only when explicitly requested
- any uncommitted changes intentionally left behind

If a stale merged PR was found, explicitly say that a fresh branch/PR was used or that the operation stopped before pushing.
