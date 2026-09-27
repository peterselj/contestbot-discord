$runnerPath = (Resolve-Path (Join-Path $PSScriptRoot "..\Invoke-Pushup.ps1")).Path

function Invoke-TestGit {
    param([string]$Repository, [string[]]$Arguments)
    $previousPreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = "Continue"
        $output = & git -C $Repository @Arguments 2>&1
    }
    finally {
        $ErrorActionPreference = $previousPreference
    }
    if ($LASTEXITCODE -ne 0) { throw "git $($Arguments -join ' ') failed: $output" }
    return $output
}

function Invoke-RunnerAllowFailure {
    param([string[]]$Arguments)
    $previousPreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = "Continue"
        $output = & powershell -NoProfile -ExecutionPolicy Bypass -File $runnerPath @Arguments 2>&1
        $exitCode = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $previousPreference
    }
    return [pscustomobject]@{ Output = ($output -join "`n"); ExitCode = $exitCode }
}

function New-TestRepository {
    $root = Join-Path $TestDrive ([guid]::NewGuid().ToString("N"))
    $remote = Join-Path $TestDrive (([guid]::NewGuid().ToString("N")) + ".git")
    New-Item -ItemType Directory -Path $root | Out-Null
    & git init --bare $remote | Out-Null
    & git init -b main $root | Out-Null
    Invoke-TestGit $root @("config", "user.name", "Pushup Test") | Out-Null
    Invoke-TestGit $root @("config", "user.email", "pushup@example.invalid") | Out-Null
    Invoke-TestGit $root @("remote", "add", "origin", $remote) | Out-Null
    "initial" | Set-Content (Join-Path $root "tracked.txt")
    ".agent/" | Set-Content (Join-Path $root ".gitignore")
    Invoke-TestGit $root @("add", "tracked.txt", ".gitignore") | Out-Null
    Invoke-TestGit $root @("commit", "-m", "Initial") | Out-Null
    Invoke-TestGit $root @("push", "-u", "origin", "main") | Out-Null
    Invoke-TestGit $remote @("symbolic-ref", "HEAD", "refs/heads/main") | Out-Null
    Invoke-TestGit $root @("fetch", "origin", "main") | Out-Null
    Invoke-TestGit $root @("switch", "-c", "codex/test-change") | Out-Null
    return [pscustomobject]@{ Root = $root; Remote = $remote }
}

function New-FakeGitHubCommand {
    param([string]$Directory, [string]$PrListJson = "[]")
    $id = [guid]::NewGuid().ToString("N")
    $path = Join-Path $Directory ("fake-gh-$id.cmd")
    $listPath = Join-Path $Directory ("fake-gh-$id.json")
    $PrListJson | Set-Content -LiteralPath $listPath -Encoding ASCII
    @"
@echo off
if "%1 %2"=="pr list" (
  type "$listPath"
  exit /b 0
)
if "%1 %2"=="pr create" (
  echo https://example.invalid/pull/1
  exit /b 0
)
if "%1 %2"=="pr edit" exit /b 0
echo unsupported fake gh invocation: %* 1>&2
exit /b 2
"@ | Set-Content -LiteralPath $path -Encoding ASCII
    return $path
}

Describe "Invoke-Pushup" {
    It "inspects a dirty branch into compact structured state" {
        $repository = New-TestRepository
        "changed" | Set-Content (Join-Path $repository.Root "tracked.txt")
        $artifact = Join-Path $repository.Root ".agent/pushup/test-inspect"

        $summaryJson = & powershell -NoProfile -ExecutionPolicy Bypass -File $runnerPath -Phase Inspect -RepositoryRoot $repository.Root -ArtifactDirectory $artifact -SkipGitHub
        $LASTEXITCODE | Should Be 0
        $summary = $summaryJson | ConvertFrom-Json
        $inspection = Get-Content -Raw (Join-Path $artifact "inspection.json") | ConvertFrom-Json

        $summary.dirtyPathCount | Should Be 1
        $summary.indexClean | Should Be $true
        $inspection.status[0].path | Should Be "tracked.txt"
        $inspection.headContainsBase | Should Be $true
    }

    It "refreshes the base ref before checking branch ancestry" {
        $repository = New-TestRepository
        $updater = Join-Path $TestDrive ([guid]::NewGuid().ToString("N"))
        & git clone $repository.Remote $updater | Out-Null
        Invoke-TestGit $updater @("config", "user.name", "Pushup Test") | Out-Null
        Invoke-TestGit $updater @("config", "user.email", "pushup@example.invalid") | Out-Null
        "new base" | Set-Content (Join-Path $updater "base.txt")
        Invoke-TestGit $updater @("add", "base.txt") | Out-Null
        Invoke-TestGit $updater @("commit", "-m", "Advance base") | Out-Null
        Invoke-TestGit $updater @("push", "origin", "main") | Out-Null

        $staleBaseOid = (Invoke-TestGit $repository.Root @("rev-parse", "refs/remotes/origin/main")) -join "`n"
        $latestBaseOid = (Invoke-TestGit $updater @("rev-parse", "HEAD")) -join "`n"
        $staleBaseOid | Should Not Be $latestBaseOid

        $artifact = Join-Path $repository.Root ".agent/pushup/test-refresh-base"
        & powershell -NoProfile -ExecutionPolicy Bypass -File $runnerPath -Phase Inspect -RepositoryRoot $repository.Root -ArtifactDirectory $artifact -SkipGitHub | Out-Null
        $LASTEXITCODE | Should Be 0
        $inspection = Get-Content -Raw (Join-Path $artifact "inspection.json") | ConvertFrom-Json

        $inspection.baseOid | Should Be $latestBaseOid
        $inspection.headContainsBase | Should Be $false
    }

    It "rejects publication when content drifted after inspection" {
        $repository = New-TestRepository
        "changed once" | Set-Content (Join-Path $repository.Root "tracked.txt")
        $artifact = Join-Path $repository.Root ".agent/pushup/test-drift"
        & powershell -NoProfile -ExecutionPolicy Bypass -File $runnerPath -Phase Inspect -RepositoryRoot $repository.Root -ArtifactDirectory $artifact -SkipGitHub | Out-Null
        "changed twice" | Set-Content (Join-Path $repository.Root "tracked.txt")
        $manifest = @{
            schemaVersion = 1
            inspectionPath = (Join-Path $artifact "inspection.json")
            includePaths = @("tracked.txt")
            targetBranch = "codex/test-change"
            commitMessage = "Change tracked file"
            validation = @{ kind = "none"; reason = "Disposable runner integration test." }
            pullRequest = @{ title = "Change tracked file"; bodyMarkdown = "## Summary`n`nTest"; draft = $true }
        }
        $manifestPath = Join-Path $artifact "manifest.json"
        $manifest | ConvertTo-Json -Depth 8 | Set-Content $manifestPath

        $result = Invoke-RunnerAllowFailure @("-Phase", "Publish", "-RepositoryRoot", $repository.Root, "-ManifestPath", $manifestPath, "-SkipGitHub")
        $result.ExitCode | Should Not Be 0
        $result.Output | Should Match "Worktree content changed since inspection"
        (Invoke-TestGit $repository.Root @("diff", "--cached", "--name-only")) | Should BeNullOrEmpty
    }

    It "commits all dirty paths before integrating the inspected base" {
        $repository = New-TestRepository
        $fakeGitHub = New-FakeGitHubCommand -Directory $TestDrive
        "feature change" | Set-Content (Join-Path $repository.Root "tracked.txt")
        $updater = Join-Path $TestDrive ([guid]::NewGuid().ToString("N"))
        & git clone $repository.Remote $updater | Out-Null
        Invoke-TestGit $updater @("config", "user.name", "Pushup Test") | Out-Null
        Invoke-TestGit $updater @("config", "user.email", "pushup@example.invalid") | Out-Null
        "new base" | Set-Content (Join-Path $updater "base.txt")
        Invoke-TestGit $updater @("add", "base.txt") | Out-Null
        Invoke-TestGit $updater @("commit", "-m", "Advance base") | Out-Null
        Invoke-TestGit $updater @("push", "origin", "main") | Out-Null

        $artifact = Join-Path $repository.Root ".agent/pushup/test-integrate-base"
        & powershell -NoProfile -ExecutionPolicy Bypass -File $runnerPath -Phase Inspect -RepositoryRoot $repository.Root -ArtifactDirectory $artifact -GitHubCommand $fakeGitHub | Out-Null
        $inspection = Get-Content -Raw (Join-Path $artifact "inspection.json") | ConvertFrom-Json
        $inspection.headContainsBase | Should Be $false
        $manifest = @{
            schemaVersion = 1
            inspectionPath = (Join-Path $artifact "inspection.json")
            includePaths = @("tracked.txt")
            targetBranch = "codex/test-change"
            commitMessage = "Change tracked file"
            validation = @{ kind = "none"; reason = "Disposable runner integration test." }
            pullRequest = @{ title = "Change tracked file"; bodyMarkdown = "## Summary`n`nTest"; draft = $true }
        }
        $manifestPath = Join-Path $artifact "manifest.json"
        $manifest | ConvertTo-Json -Depth 8 | Set-Content $manifestPath

        $publishJson = & powershell -NoProfile -ExecutionPolicy Bypass -File $runnerPath -Phase Publish -RepositoryRoot $repository.Root -ManifestPath $manifestPath -GitHubCommand $fakeGitHub
        $LASTEXITCODE | Should Be 0
        $publish = $publishJson | ConvertFrom-Json
        $publish.commit | Should Not Be $publish.publishedHead
        (Invoke-TestGit $repository.Root @("merge-base", "--is-ancestor", $inspection.baseOid, "HEAD")) | Out-Null
        (Invoke-TestGit $repository.Root @("show", "HEAD:tracked.txt")) | Should Be "feature change"
        (Invoke-TestGit $repository.Root @("show", "HEAD:base.txt")) | Should Be "new base"
    }

    It "rejects path traversal before staging" {
        $repository = New-TestRepository
        "changed" | Set-Content (Join-Path $repository.Root "tracked.txt")
        $artifact = Join-Path $repository.Root ".agent/pushup/test-path"
        & powershell -NoProfile -ExecutionPolicy Bypass -File $runnerPath -Phase Inspect -RepositoryRoot $repository.Root -ArtifactDirectory $artifact -SkipGitHub | Out-Null
        $manifest = @{
            schemaVersion = 1
            inspectionPath = (Join-Path $artifact "inspection.json")
            includePaths = @("../outside.txt")
            targetBranch = "codex/test-change"
            commitMessage = "Invalid"
            validation = @{ kind = "none"; reason = "Disposable runner integration test." }
            pullRequest = @{ title = "Invalid"; bodyMarkdown = "## Summary`n`nTest"; draft = $true }
        }
        $manifestPath = Join-Path $artifact "manifest.json"
        $manifest | ConvertTo-Json -Depth 8 | Set-Content $manifestPath

        $result = Invoke-RunnerAllowFailure @("-Phase", "Publish", "-RepositoryRoot", $repository.Root, "-ManifestPath", $manifestPath, "-SkipGitHub")
        $result.ExitCode | Should Not Be 0
        $result.Output | Should Match "Parent traversal is not allowed"
        (Invoke-TestGit $repository.Root @("diff", "--cached", "--name-only")) | Should BeNullOrEmpty
    }

    It "commits and pushes only the explicit whole-file allowlist" {
        $repository = New-TestRepository
        $fakeGitHub = New-FakeGitHubCommand -Directory $TestDrive
        "selected change" | Set-Content (Join-Path $repository.Root "tracked.txt")
        $spacedPath = "Assets/UI Toolkit/new label.txt"
        New-Item -ItemType Directory -Path (Join-Path $repository.Root "Assets/UI Toolkit") -Force | Out-Null
        "selected spaced path" | Set-Content (Join-Path $repository.Root $spacedPath)
        "unrelated change" | Set-Content (Join-Path $repository.Root "unrelated.txt")
        $artifact = Join-Path $repository.Root ".agent/pushup/test-publish"

        $inspectJson = & powershell -NoProfile -ExecutionPolicy Bypass -File $runnerPath -Phase Inspect -RepositoryRoot $repository.Root -ArtifactDirectory $artifact -GitHubCommand $fakeGitHub
        $LASTEXITCODE | Should Be 0
        ($inspectJson | ConvertFrom-Json).classification | Should Be "unused"
        $inspection = Get-Content -Raw (Join-Path $artifact "inspection.json") | ConvertFrom-Json
        ($inspection.status.path -contains $spacedPath) | Should Be $true
        $manifest = @{
            schemaVersion = 1
            inspectionPath = (Join-Path $artifact "inspection.json")
            includePaths = @("tracked.txt", $spacedPath)
            targetBranch = "codex/test-change"
            commitMessage = "Change tracked file"
            validation = @{ kind = "none"; reason = "Disposable runner integration test." }
            pullRequest = @{ title = "Change tracked file"; bodyMarkdown = "## Summary`n`nTest"; draft = $true }
        }
        $manifestPath = Join-Path $artifact "manifest.json"
        $manifest | ConvertTo-Json -Depth 8 | Set-Content $manifestPath

        $publishJson = & powershell -NoProfile -ExecutionPolicy Bypass -File $runnerPath -Phase Publish -RepositoryRoot $repository.Root -ManifestPath $manifestPath -GitHubCommand $fakeGitHub
        $LASTEXITCODE | Should Be 0
        $publish = $publishJson | ConvertFrom-Json
        $publish.pullRequestAction | Should Be "created"
        $publish.pullRequestUrl | Should Be "https://example.invalid/pull/1"
        (Invoke-TestGit $repository.Root @("log", "-1", "--pretty=%s")) | Should Be "Change tracked file"
        ((Invoke-TestGit $repository.Root @("show", "--pretty=", "--name-only", "HEAD")) -join "`n") | Should Be "$spacedPath`ntracked.txt"
        ((Invoke-TestGit $repository.Root @("status", "--porcelain")) -join "`n") | Should Match "\?\? unrelated.txt"
        (Invoke-TestGit $repository.Root @("rev-parse", "HEAD")) | Should Be (Invoke-TestGit $repository.Root @("rev-parse", "refs/remotes/origin/codex/test-change"))
    }

    It "publishes a package-sized literal allowlist without command-line overflow" {
        $repository = New-TestRepository
        $fakeGitHub = New-FakeGitHubCommand -Directory $TestDrive
        $directory = "Packages/embedded package/Runtime"
        New-Item -ItemType Directory -Path (Join-Path $repository.Root $directory) -Force | Out-Null
        $selected = @(1..800 | ForEach-Object { "$directory/LongPackageSourceFile$_.txt" })
        ($selected -join ' ').Length | Should BeGreaterThan 32767
        foreach ($path in $selected) {
            [IO.File]::WriteAllText((Join-Path $repository.Root $path), "selected")
        }
        [IO.File]::WriteAllText((Join-Path $repository.Root "$directory/unrelated.txt"), "excluded")
        $artifact = Join-Path $repository.Root ".agent/pushup/test-large-allowlist"
        & powershell -NoProfile -ExecutionPolicy Bypass -File $runnerPath -Phase Inspect -RepositoryRoot $repository.Root -ArtifactDirectory $artifact -GitHubCommand $fakeGitHub | Out-Null
        $LASTEXITCODE | Should Be 0
        $manifest = @{
            schemaVersion = 1
            inspectionPath = (Join-Path $artifact "inspection.json")
            includePaths = $selected
            targetBranch = "codex/test-change"
            commitMessage = "Publish large package"
            validation = @{ kind = "none"; reason = "Disposable runner integration test." }
            pullRequest = @{ title = "Publish large package"; bodyMarkdown = "## Summary`n`nTest"; draft = $true }
        }
        $manifestPath = Join-Path $artifact "manifest.json"
        $manifest | ConvertTo-Json -Depth 8 | Set-Content $manifestPath
        $publishJson = & powershell -NoProfile -ExecutionPolicy Bypass -File $runnerPath -Phase Publish -RepositoryRoot $repository.Root -ManifestPath $manifestPath -GitHubCommand $fakeGitHub
        $LASTEXITCODE | Should Be 0
        ($publishJson | ConvertFrom-Json).pullRequestAction | Should Be "created"
        $committed = @(Invoke-TestGit $repository.Root @("diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"))
        ($committed | Sort-Object) -join "`n" | Should Be (($selected | Sort-Object) -join "`n")
        ((Invoke-TestGit $repository.Root @("status", "--porcelain")) -join "`n") | Should Match 'unrelated\.txt'
        (Invoke-TestGit $repository.Root @("rev-parse", "HEAD")) | Should Be (Invoke-TestGit $repository.Root @("rev-parse", "refs/remotes/origin/codex/test-change"))
    }

    It "publishes an already committed clean branch after recovery" {
        $repository = New-TestRepository
        $fakeGitHub = New-FakeGitHubCommand -Directory $TestDrive
        "committed recovery" | Set-Content (Join-Path $repository.Root "tracked.txt")
        Invoke-TestGit $repository.Root @("add", "tracked.txt") | Out-Null
        Invoke-TestGit $repository.Root @("commit", "-m", "Recovered work") | Out-Null
        $artifact = Join-Path $repository.Root ".agent/pushup/test-clean-recovery"

        & powershell -NoProfile -ExecutionPolicy Bypass -File $runnerPath -Phase Inspect -RepositoryRoot $repository.Root -ArtifactDirectory $artifact -GitHubCommand $fakeGitHub | Out-Null
        $manifest = @{
            schemaVersion = 1
            inspectionPath = (Join-Path $artifact "inspection.json")
            includePaths = @()
            targetBranch = "codex/test-change"
            commitMessage = "Recovered work"
            validation = @{ kind = "none"; reason = "Disposable runner integration test." }
            pullRequest = @{ title = "Recovered work"; bodyMarkdown = "## Summary`n`nTest"; draft = $true }
        }
        $manifestPath = Join-Path $artifact "manifest.json"
        $manifest | ConvertTo-Json -Depth 8 | Set-Content $manifestPath

        $publishJson = & powershell -NoProfile -ExecutionPolicy Bypass -File $runnerPath -Phase Publish -RepositoryRoot $repository.Root -ManifestPath $manifestPath -GitHubCommand $fakeGitHub
        $LASTEXITCODE | Should Be 0
        $publish = $publishJson | ConvertFrom-Json
        $publish.commit | Should Be ((Invoke-TestGit $repository.Root @("rev-parse", "HEAD")) -join "`n")
        (Invoke-TestGit $repository.Root @("log", "-1", "--pretty=%s")) | Should Be "Recovered work"
    }

    It "classifies a branch with only merged PR history as stale" {
        $repository = New-TestRepository
        $fakeGitHub = New-FakeGitHubCommand -Directory $TestDrive -PrListJson '[{"number":7,"state":"MERGED","mergedAt":"2026-08-19T00:00:00Z","closed":true,"headRefName":"codex/test-change","baseRefName":"main","url":"https://example.invalid/pull/7","title":"Old","body":"","isDraft":false}]'
        $artifact = Join-Path $repository.Root ".agent/pushup/test-stale"

        $inspectJson = & powershell -NoProfile -ExecutionPolicy Bypass -File $runnerPath -Phase Inspect -RepositoryRoot $repository.Root -ArtifactDirectory $artifact -GitHubCommand $fakeGitHub
        $LASTEXITCODE | Should Be 0
        ($inspectJson | ConvertFrom-Json).classification | Should Be "stale"
    }
}
