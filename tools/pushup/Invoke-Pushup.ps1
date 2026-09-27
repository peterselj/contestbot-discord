[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet("Inspect", "Publish")]
    [string]$Phase,

    [string]$ManifestPath = "",
    [string]$ArtifactDirectory = "",
    [string]$RepositoryRoot = "",
    [string]$Remote = "origin",
    [string]$BaseBranch = "main",
    [string]$GitHubCommand = "gh",
    [switch]$SkipGitHub
)

$ErrorActionPreference = "Stop"

function Invoke-Native {
    param(
        [Parameter(Mandatory = $true)][string]$Command,
        [Parameter(Mandatory = $true)][string[]]$Arguments,
        [switch]$AllowFailure
    )

    $previousPreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = "Continue"
        $lines = @(& $Command @Arguments 2>&1)
        $exitCode = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $previousPreference
    }

    $output = ($lines | ForEach-Object { "$_" }) -join "`n"
    if ($exitCode -ne 0 -and -not $AllowFailure) {
        throw "Command failed ($exitCode): $Command $($Arguments -join ' ')`n$output"
    }

    return [pscustomobject]@{
        ExitCode = $exitCode
        Output = $output
    }
}

function Invoke-Git {
    param([string[]]$Arguments, [switch]$AllowFailure)
    return Invoke-Native -Command "git" -Arguments $Arguments -AllowFailure:$AllowFailure
}

function Get-Sha256Text {
    param([AllowEmptyString()][string]$Text)

    $algorithm = [Security.Cryptography.SHA256]::Create()
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes($Text)
        return ([BitConverter]::ToString($algorithm.ComputeHash($bytes))).Replace("-", "").ToLowerInvariant()
    }
    finally {
        $algorithm.Dispose()
    }
}

function Set-Utf8NoBom {
    param([string]$Path, [AllowEmptyString()][string]$Text)
    [IO.File]::WriteAllText($Path, $Text, (New-Object Text.UTF8Encoding($false)))
}

function Get-RepositoryRelativePath {
    param([string]$Path)

    if ([string]::IsNullOrWhiteSpace($Path) -or [IO.Path]::IsPathRooted($Path)) {
        throw "Manifest paths must be non-empty repository-relative paths: '$Path'."
    }
    if ($Path -match '[*?\[]') {
        throw "Pathspec and wildcard syntax is not allowed: '$Path'."
    }

    $normalized = $Path.Replace('\', '/')
    if (@($normalized.Split('/')) -contains '..') {
        throw "Parent traversal is not allowed: '$Path'."
    }

    $fullPath = [IO.Path]::GetFullPath((Join-Path $script:RepoRoot $normalized))
    $rootPrefix = $script:RepoRoot.TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
    if (-not $fullPath.StartsWith($rootPrefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Path escapes the repository: '$Path'."
    }

    return $normalized.TrimStart('/')
}

function Get-StatusEntries {
    # NUL-delimited paths remain literal; quotePath=false still quotes filenames containing spaces.
    $status = (Invoke-Git -Arguments @("status", "--porcelain=v1", "-z", "--untracked-files=all")).Output
    if ([string]::IsNullOrWhiteSpace($status)) {
        return @()
    }

    $records = @($status -split "`0")
    return @(
        for ($index = 0; $index -lt $records.Count; $index++) {
            $line = $records[$index]
            if ($line.Length -eq 0) { continue }
            if ($line.Length -lt 4) {
                throw "Unsupported git status line: '$line'."
            }
            $path = $line.Substring(3)
            # Porcelain -z reports the destination first, then a separate source for renames/copies.
            if ($line.Substring(0, 2) -match '[RC]') { $index++ }
            [pscustomobject]@{
                status = $line.Substring(0, 2)
                path = $path.Replace('\', '/')
            }
        }
    )
}

function Get-WorktreeFingerprint {
    $trackedPatch = (Invoke-Git -Arguments @("diff", "--binary", "--no-ext-diff", "HEAD", "--")).Output
    $untrackedOutput = (Invoke-Git -Arguments @("ls-files", "-z", "--others", "--exclude-standard")).Output
    $untrackedEntries = @()
    if (-not [string]::IsNullOrWhiteSpace($untrackedOutput)) {
        foreach ($relativePath in @($untrackedOutput -split "`0" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Sort-Object)) {
            $normalized = $relativePath.Replace('\', '/')
            $fullPath = Join-Path $script:RepoRoot $normalized
            $untrackedEntries += "$normalized|$((Get-FileHash -LiteralPath $fullPath -Algorithm SHA256).Hash.ToLowerInvariant())"
        }
    }
    return Get-Sha256Text -Text ($trackedPatch + "`nuntracked:`n" + ($untrackedEntries -join "`n"))
}

function Test-IndexClean {
    return (Invoke-Git -Arguments @("diff", "--cached", "--quiet", "--exit-code") -AllowFailure).ExitCode -eq 0
}

function Get-PrHistory {
    param([string]$Branch)

    if ($SkipGitHub -or [string]::IsNullOrWhiteSpace($Branch)) {
        return @()
    }

    $result = Invoke-Native -Command $GitHubCommand -Arguments @(
        "pr", "list", "--head", $Branch, "--state", "all", "--limit", "20", "--json",
        "number,state,mergedAt,closed,headRefName,baseRefName,url,title,body,isDraft"
    )
    if ([string]::IsNullOrWhiteSpace($result.Output)) {
        return @()
    }
    $parsed = $result.Output | ConvertFrom-Json
    return @($parsed | Where-Object { $null -ne $_ })
}

function Get-BranchClassification {
    param([string]$Branch, [object[]]$PrHistory)

    if ([string]::IsNullOrWhiteSpace($Branch)) { return "detached" }
    if ($Branch -in @($BaseBranch, "master", "main")) { return "shared" }
    $openPrs = @($PrHistory | Where-Object { $_.state -eq "OPEN" })
    if ($openPrs.Count -gt 1) { return "ambiguous" }
    if ($openPrs.Count -eq 1) { return "active" }
    if ($PrHistory.Count -gt 0) { return "stale" }
    return "unused"
}

function Get-UnityVersionState {
    $path = "ProjectSettings/ProjectSettings.asset"
    $worktreePath = Join-Path $script:RepoRoot $path
    if (-not (Test-Path -LiteralPath $worktreePath)) {
        return $null
    }

    $worktree = Get-Content -Raw -LiteralPath $worktreePath
    $headResult = Invoke-Git -Arguments @("show", "HEAD:$path") -AllowFailure
    if ($headResult.ExitCode -ne 0) {
        return $null
    }

    function Read-VersionValue([string]$Content, [string]$Pattern) {
        $match = [regex]::Match($Content, $Pattern, [Text.RegularExpressions.RegexOptions]::Multiline)
        if ($match.Success) { return $match.Groups[1].Value.Trim() }
        return $null
    }

    $headBundle = Read-VersionValue $headResult.Output '^\s*bundleVersion:\s*(.+)$'
    $worktreeBundle = Read-VersionValue $worktree '^\s*bundleVersion:\s*(.+)$'
    $headAndroid = Read-VersionValue $headResult.Output '^\s*AndroidBundleVersionCode:\s*(.+)$'
    $worktreeAndroid = Read-VersionValue $worktree '^\s*AndroidBundleVersionCode:\s*(.+)$'
    $bundleChanged = $headBundle -ne $worktreeBundle
    $androidChanged = $headAndroid -ne $worktreeAndroid

    return [pscustomobject]@{
        path = $path
        changed = ($bundleChanged -or $androidChanged)
        coordinated = ($bundleChanged -and $androidChanged)
        headBundleVersion = $headBundle
        worktreeBundleVersion = $worktreeBundle
        headAndroidBundleVersionCode = $headAndroid
        worktreeAndroidBundleVersionCode = $worktreeAndroid
    }
}

function Assert-AllowedProperties {
    param([object]$Value, [string[]]$Allowed, [string]$Label)
    foreach ($property in $Value.PSObject.Properties.Name) {
        if ($property -notin $Allowed) {
            throw "Unsupported $Label property '$property'."
        }
    }
}

function Resolve-ManifestArtifactPath {
    param([string]$Path)
    if ([IO.Path]::IsPathRooted($Path)) { return [IO.Path]::GetFullPath($Path) }
    return [IO.Path]::GetFullPath((Join-Path $script:RepoRoot $Path))
}

function Assert-UnchangedInspection {
    param([object]$Inspection)

    $head = (Invoke-Git -Arguments @("rev-parse", "HEAD")).Output.Trim()
    $branch = (Invoke-Git -Arguments @("branch", "--show-current")).Output.Trim()
    $baseOid = (Invoke-Git -Arguments @("rev-parse", $Inspection.baseRef)).Output.Trim()
    if ($head -ne $Inspection.headOid) { throw "HEAD changed since inspection. Run Inspect again." }
    if ($branch -ne $Inspection.branch) { throw "Branch changed since inspection. Run Inspect again." }
    if ($baseOid -ne $Inspection.baseOid) { throw "$($Inspection.baseRef) changed since inspection. Fetch and run Inspect again." }
    if ((Get-WorktreeFingerprint) -ne $Inspection.worktreeFingerprint) { throw "Worktree content changed since inspection. Run Inspect again." }
    if (-not (Test-IndexClean)) { throw "Pushup V1 requires a clean Git index before Publish." }
}

function Assert-NoGitOperationInProgress {
    foreach ($name in @("MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD")) {
        $statePath = (Invoke-Git -Arguments @("rev-parse", "--git-path", $name)).Output.Trim()
        if (Test-Path -LiteralPath $statePath) { throw "Git operation state '$name' is present. Finish or abort it before publishing." }
    }
    foreach ($name in @("rebase-merge", "rebase-apply")) {
        $statePath = (Invoke-Git -Arguments @("rev-parse", "--git-path", $name)).Output.Trim()
        if (Test-Path -LiteralPath $statePath) { throw "A rebase is in progress. Finish or abort it before publishing." }
    }
    # `git diff` can emit safe-CRLF warnings for otherwise clean working files; inspect the index directly.
    $unmerged = (Invoke-Git -Arguments @("ls-files", "--unmerged")).Output
    if (-not [string]::IsNullOrWhiteSpace($unmerged)) { throw "The index contains unresolved paths." }
}

function Invoke-Validation {
    param([object]$Validation)

    Assert-AllowedProperties -Value $Validation -Allowed @("kind", "editModeTests", "playModeTests", "reason") -Label "validation"
    switch ($Validation.kind) {
        "none" {
            if ([string]::IsNullOrWhiteSpace($Validation.reason)) {
                throw "validation.reason is required when validation.kind is 'none'."
            }
            return [pscustomobject]@{ kind = "none"; summary = $Validation.reason }
        }
        "powershellTests" {
            $scriptPath = Join-Path $script:RepoRoot "tools/pushup/tests/Invoke-Pushup.Tests.ps1"
            $result = Invoke-Native -Command "powershell" -Arguments @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $scriptPath)
            return [pscustomobject]@{ kind = "powershellTests"; summary = ($result.Output -split "`n" | Select-Object -Last 1) }
        }
        "unityVerification" {
            $editMode = @($Validation.editModeTests | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
            $playMode = @($Validation.playModeTests | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
            if ($editMode.Count -eq 0 -and $playMode.Count -eq 0) {
                throw "unityVerification requires at least one exact EditMode or PlayMode test."
            }
            $arguments = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", (Join-Path $script:RepoRoot "tools/unity-test-bridge/Invoke-UnityVerification.ps1"), "-ProjectRoot", $script:RepoRoot)
            if ($editMode.Count -gt 0) { $arguments += @("-EditModeTestName", ($editMode -join ",")) }
            if ($playMode.Count -gt 0) { $arguments += @("-PlayModeTestName", ($playMode -join ",")) }
            $result = Invoke-Native -Command "powershell" -Arguments $arguments
            return [pscustomobject]@{ kind = "unityVerification"; summary = ($result.Output -split "`n" | Select-Object -Last 1) }
        }
        default { throw "Unsupported validation kind '$($Validation.kind)'." }
    }
}

if ([string]::IsNullOrWhiteSpace($RepositoryRoot)) {
    $RepositoryRoot = (Invoke-Git -Arguments @("rev-parse", "--show-toplevel")).Output.Trim()
}
$script:RepoRoot = [IO.Path]::GetFullPath($RepositoryRoot).TrimEnd('\', '/')
Set-Location $script:RepoRoot

if ($Phase -eq "Inspect") {
    Invoke-Git -Arguments @(
        "fetch", "--no-tags", "--quiet", $Remote,
        "+refs/heads/$($BaseBranch):refs/remotes/$Remote/$BaseBranch"
    ) | Out-Null
    $headOid = (Invoke-Git -Arguments @("rev-parse", "HEAD")).Output.Trim()
    $branch = (Invoke-Git -Arguments @("branch", "--show-current")).Output.Trim()
    $baseRef = "refs/remotes/$Remote/$BaseBranch"
    $baseOid = (Invoke-Git -Arguments @("rev-parse", $baseRef)).Output.Trim()
    $ancestry = Invoke-Git -Arguments @("merge-base", "--is-ancestor", $baseOid, $headOid) -AllowFailure
    $prHistory = @(Get-PrHistory -Branch $branch)
    $classification = if ($SkipGitHub -and $branch -notin @($BaseBranch, "master", "main") -and -not [string]::IsNullOrWhiteSpace($branch)) { "unavailable" } else { Get-BranchClassification -Branch $branch -PrHistory $prHistory }
    $statusEntries = @(Get-StatusEntries)

    if ([string]::IsNullOrWhiteSpace($ArtifactDirectory)) {
        $shortHead = $headOid.Substring(0, [Math]::Min(8, $headOid.Length))
        $ArtifactDirectory = Join-Path $script:RepoRoot (".agent/pushup/{0}-{1}" -f ([DateTime]::UtcNow.ToString("yyyyMMddTHHmmssZ")), $shortHead)
    }
    elseif (-not [IO.Path]::IsPathRooted($ArtifactDirectory)) {
        $ArtifactDirectory = Join-Path $script:RepoRoot $ArtifactDirectory
    }
    $ArtifactDirectory = [IO.Path]::GetFullPath($ArtifactDirectory)
    New-Item -ItemType Directory -Path $ArtifactDirectory -Force | Out-Null

    $inspection = [ordered]@{
        schemaVersion = 1
        inspectionId = [guid]::NewGuid().ToString("N")
        createdUtc = [DateTime]::UtcNow.ToString("o")
        repositoryRoot = $script:RepoRoot
        headOid = $headOid
        branch = $branch
        remote = $Remote
        baseBranch = $BaseBranch
        baseRef = $baseRef
        baseOid = $baseOid
        headContainsBase = ($ancestry.ExitCode -eq 0)
        indexClean = (Test-IndexClean)
        worktreeFingerprint = (Get-WorktreeFingerprint)
        status = $statusEntries
        prHistory = $prHistory
        branchClassification = $classification
        unityVersion = (Get-UnityVersionState)
    }
    $inspectionPath = Join-Path $ArtifactDirectory "inspection.json"
    Set-Utf8NoBom -Path $inspectionPath -Text ($inspection | ConvertTo-Json -Depth 12)
    [pscustomobject]@{
        phase = "Inspect"
        inspectionPath = $inspectionPath
        branch = $branch
        classification = $classification
        dirtyPathCount = $statusEntries.Count
        indexClean = $inspection.indexClean
        headContainsBase = $inspection.headContainsBase
} | ConvertTo-Json -Compress
    exit 0
}

if ([string]::IsNullOrWhiteSpace($ManifestPath)) {
    throw "-ManifestPath is required for Publish."
}
$ManifestPath = Resolve-ManifestArtifactPath -Path $ManifestPath
$manifest = Get-Content -Raw -LiteralPath $ManifestPath | ConvertFrom-Json
Assert-AllowedProperties -Value $manifest -Allowed @("schemaVersion", "inspectionPath", "includePaths", "targetBranch", "commitMessage", "unityVersionPolicy", "unityVersionReason", "validation", "pullRequest") -Label "manifest"
if ($manifest.schemaVersion -ne 1) { throw "Unsupported manifest schemaVersion '$($manifest.schemaVersion)'." }

$inspectionPath = Resolve-ManifestArtifactPath -Path $manifest.inspectionPath
$inspection = Get-Content -Raw -LiteralPath $inspectionPath | ConvertFrom-Json
if ($inspection.schemaVersion -ne 1) { throw "Unsupported inspection schemaVersion '$($inspection.schemaVersion)'." }
if ($Remote -ne $inspection.remote -or $BaseBranch -ne $inspection.baseBranch) { throw "Publish remote/base must match the inspection. Run Publish with -Remote '$($inspection.remote)' -BaseBranch '$($inspection.baseBranch)'." }
if (-not $inspection.indexClean) { throw "The inspection began with a dirty index. Unstage it and run Inspect again." }
Assert-UnchangedInspection -Inspection $inspection
Assert-NoGitOperationInProgress

$includePaths = @($manifest.includePaths | ForEach-Object { Get-RepositoryRelativePath -Path "$_" } | Sort-Object -Unique)
if ($includePaths.Count -ne @($manifest.includePaths).Count) { throw "includePaths contains duplicates." }
$dirtyPaths = @($inspection.status | ForEach-Object { $_.path })
if ($includePaths.Count -eq 0 -and $dirtyPaths.Count -gt 0) { throw "includePaths may be empty only when the inspected worktree is clean." }
foreach ($path in $includePaths) {
    if ($path -notin $dirtyPaths) { throw "Selected path was not dirty at inspection: '$path'." }
    $entry = @($inspection.status | Where-Object { $_.path -eq $path })[0]
    if ($entry.status -match '[RC]') { throw "Renamed or copied paths require partial path-pair handling, which Pushup V1 does not support: '$path'." }
}
$excludedPaths = @($dirtyPaths | Where-Object { $_ -notin $includePaths })
if (-not $inspection.headContainsBase -and $excludedPaths.Count -gt 0) {
    throw "Updating a stale branch requires selecting every dirty path so the base merge starts from a clean worktree. Excluded: $($excludedPaths -join ', ')."
}

if ($inspection.unityVersion -and $inspection.unityVersion.changed) {
    if (-not $inspection.unityVersion.coordinated) { throw "Unity bundleVersion and AndroidBundleVersionCode did not change together." }
    $versionPathIncluded = $inspection.unityVersion.path -in $includePaths
    if ($manifest.unityVersionPolicy -eq "include" -and -not $versionPathIncluded) { throw "unityVersionPolicy is include, but ProjectSettings/ProjectSettings.asset is not selected." }
    if ($manifest.unityVersionPolicy -eq "excludeWithUserInstruction" -and $versionPathIncluded) { throw "unityVersionPolicy excludes the version change, but its file is selected." }
    if ($manifest.unityVersionPolicy -eq "excludeWithUserInstruction" -and [string]::IsNullOrWhiteSpace($manifest.unityVersionReason)) { throw "Excluding a coordinated Unity version change requires unityVersionReason containing the user's instruction." }
    if ($manifest.unityVersionPolicy -notin @("include", "excludeWithUserInstruction")) { throw "Choose unityVersionPolicy include or excludeWithUserInstruction." }
}

$targetBranch = "$($manifest.targetBranch)".Trim()
if ([string]::IsNullOrWhiteSpace($targetBranch) -or $targetBranch -notmatch '^[A-Za-z0-9._/-]+$' -or $targetBranch -match '(^|/)\.\.(/|$)') {
    throw "targetBranch is invalid."
}
$branchFormat = Invoke-Git -Arguments @("check-ref-format", "--branch", $targetBranch) -AllowFailure
if ($branchFormat.ExitCode -ne 0) { throw "targetBranch is not a valid Git branch name." }
$currentBranch = "$($inspection.branch)"
$classification = "$($inspection.branchClassification)"
$creatingBranch = $targetBranch -ne $currentBranch
if ($creatingBranch) {
    if ($classification -notin @("stale", "shared", "detached")) { throw "A fresh branch is only supported from stale, shared, or detached state in V1." }
    if (-not $targetBranch.StartsWith("codex/")) { throw "Fresh branches must use the codex/ prefix." }
    $targetHistory = @(Get-PrHistory -Branch $targetBranch)
    if ($targetHistory.Count -ne 0) { throw "Target branch '$targetBranch' already has PR history." }
    $remoteBranch = Invoke-Git -Arguments @("ls-remote", "--exit-code", "--heads", $Remote, "refs/heads/$targetBranch") -AllowFailure
    if ($remoteBranch.ExitCode -eq 0) { throw "Target branch '$targetBranch' already exists on $Remote." }
}
elseif ($classification -notin @("active", "unused")) {
    throw "Current branch classification '$classification' is unsafe for direct publication. Choose a fresh codex/ branch."
}

if ($null -eq $manifest.validation) { throw "validation is required." }
if ($null -eq $manifest.pullRequest) { throw "pullRequest is required." }
Assert-AllowedProperties -Value $manifest.pullRequest -Allowed @("title", "bodyMarkdown", "draft") -Label "pullRequest"
if ([string]::IsNullOrWhiteSpace($manifest.commitMessage)) { throw "commitMessage is required." }
if ([string]::IsNullOrWhiteSpace($manifest.pullRequest.title)) { throw "pullRequest.title is required." }
if ([string]::IsNullOrWhiteSpace($manifest.pullRequest.bodyMarkdown)) { throw "pullRequest.bodyMarkdown is required." }

if ($includePaths.Count -gt 0) {
    # Package-sized allowlists exceed Windows' command-line limit. Literal, NUL-delimited
    # pathspecs preserve exact filenames without expanding wildcard characters.
    $pathspecPath = Join-Path (Split-Path -Parent $inspectionPath) "selected-paths.nul"
    Set-Utf8NoBom -Path $pathspecPath -Text (($includePaths -join "`0") + "`0")
    Invoke-Git -Arguments @("--literal-pathspecs", "add", "--pathspec-from-file=$pathspecPath", "--pathspec-file-nul") | Out-Null
}
$stagedPathsOutput = (Invoke-Git -Arguments @("diff", "--cached", "--name-only", "-z", "--diff-filter=ACDMRTUXB", "--")).Output
$stagedPaths = @($stagedPathsOutput -split "`0" | ForEach-Object { $_.Replace('\', '/') } | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Sort-Object -Unique)
if (($stagedPaths -join "`n") -ne ($includePaths -join "`n")) { throw "Staged paths do not exactly match includePaths. Staged: $($stagedPaths -join ', ')." }
Invoke-Git -Arguments @("diff", "--cached", "--check") | Out-Null
$stagedTree = (Invoke-Git -Arguments @("write-tree")).Output.Trim()
$validatedHead = (Invoke-Git -Arguments @("rev-parse", "HEAD")).Output.Trim()
$gitAuthorName = (Invoke-Git -Arguments @("config", "--get", "user.name") -AllowFailure).Output.Trim()
$gitAuthorEmail = (Invoke-Git -Arguments @("config", "--get", "user.email") -AllowFailure).Output.Trim()
if ([string]::IsNullOrWhiteSpace($gitAuthorName) -or [string]::IsNullOrWhiteSpace($gitAuthorEmail)) { throw "Git user.name and user.email must be configured before publishing." }
$validatedFingerprint = Get-WorktreeFingerprint
$validationResult = Invoke-Validation -Validation $manifest.validation
if ((Invoke-Git -Arguments @("rev-parse", "HEAD")).Output.Trim() -ne $validatedHead) { throw "HEAD changed during validation." }
if ((Invoke-Git -Arguments @("write-tree")).Output.Trim() -ne $stagedTree) { throw "The staged tree changed during validation." }
if ((Get-WorktreeFingerprint) -ne $validatedFingerprint) { throw "Worktree content changed during validation." }
if ((Invoke-Git -Arguments @("rev-parse", $inspection.baseRef)).Output.Trim() -ne $inspection.baseOid) { throw "$($inspection.baseRef) changed during validation." }

$freshHistory = @(Get-PrHistory -Branch $targetBranch)
$freshOpenPrs = @($freshHistory | Where-Object { $_.state -eq "OPEN" })
if ($creatingBranch -and $freshHistory.Count -ne 0) { throw "Target branch PR state changed before publication." }
if (-not $creatingBranch -and $classification -eq "active" -and $freshOpenPrs.Count -ne 1) { throw "The expected open PR changed before publication." }
if (-not $creatingBranch -and $classification -eq "unused" -and $freshHistory.Count -ne 0) { throw "The branch acquired PR history before publication." }
if ($freshOpenPrs.Count -eq 1 -and $freshOpenPrs[0].baseRefName -ne $BaseBranch) { throw "The open PR targets '$($freshOpenPrs[0].baseRefName)', not '$BaseBranch'." }

$artifactRoot = Split-Path -Parent $inspectionPath
$messagePath = Join-Path $artifactRoot "commit-message.txt"
$bodyPath = Join-Path $artifactRoot "pr-body.md"
Set-Utf8NoBom -Path $messagePath -Text "$($manifest.commitMessage)"
Set-Utf8NoBom -Path $bodyPath -Text "$($manifest.pullRequest.bodyMarkdown)"

if ($creatingBranch) {
    Invoke-Git -Arguments @("switch", "-c", $targetBranch) | Out-Null
}
if ($includePaths.Count -gt 0) {
    Invoke-Git -Arguments @("commit", "-F", $messagePath) | Out-Null
    $commitOid = (Invoke-Git -Arguments @("rev-parse", "HEAD")).Output.Trim()
    $commitTree = (Invoke-Git -Arguments @("rev-parse", "$commitOid^{tree}")).Output.Trim()
    if ($commitTree -ne $stagedTree) { throw "Created commit tree does not match the validated staged tree." }
    $commitParent = (Invoke-Git -Arguments @("rev-parse", "$commitOid^" )).Output.Trim()
    if ($commitParent -ne $validatedHead) { throw "Created commit parent does not match the validated HEAD." }
}
else {
    $commitOid = $validatedHead
}
$publishedHeadOid = $commitOid
if (-not $inspection.headContainsBase) {
    $merge = Invoke-Git -Arguments @("merge", "--no-edit", $inspection.baseOid) -AllowFailure
    if ($merge.ExitCode -ne 0) {
        Invoke-Git -Arguments @("merge", "--abort") | Out-Null
        throw "The validated commit was created, but merging $($inspection.baseRef) produced conflicts and was aborted. Resolve the branch integration separately, then run Inspect again.`n$($merge.Output)"
    }
    $publishedHeadOid = (Invoke-Git -Arguments @("rev-parse", "HEAD")).Output.Trim()
    $containsBase = Invoke-Git -Arguments @("merge-base", "--is-ancestor", $inspection.baseOid, $publishedHeadOid) -AllowFailure
    if ($containsBase.ExitCode -ne 0) { throw "Published HEAD does not contain the inspected base after merge." }
}
Invoke-Git -Arguments @("push", "-u", $Remote, $targetBranch) | Out-Null

$prAction = "created"
if ($freshOpenPrs.Count -eq 1) {
    $pr = $freshOpenPrs[0]
    Invoke-Native -Command $GitHubCommand -Arguments @("pr", "edit", "$($pr.number)", "--title", "$($manifest.pullRequest.title)", "--body-file", $bodyPath) | Out-Null
    $prUrl = "$($pr.url)"
    $prAction = "updated"
}
else {
    $arguments = @("pr", "create", "--base", $BaseBranch, "--head", $targetBranch, "--title", "$($manifest.pullRequest.title)", "--body-file", $bodyPath)
    if ($manifest.pullRequest.draft -ne $false) { $arguments += "--draft" }
    $prUrl = (Invoke-Native -Command $GitHubCommand -Arguments $arguments).Output.Trim()
}

[pscustomobject]@{
    phase = "Publish"
    branch = $targetBranch
    commit = $commitOid
    publishedHead = $publishedHeadOid
    commitMessage = "$($manifest.commitMessage)"
    pullRequestUrl = $prUrl
    pullRequestAction = $prAction
    validation = $validationResult
    excludedPaths = $excludedPaths
} | ConvertTo-Json -Depth 6 -Compress
