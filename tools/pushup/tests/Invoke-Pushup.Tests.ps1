$ErrorActionPreference = "Stop"

$testPath = Join-Path $PSScriptRoot "Invoke-Pushup.Integration.Tests.ps1"
$result = Invoke-Pester -Script $testPath -PassThru
if ($result.FailedCount -gt 0) {
    exit 1
}
Write-Host "Pushup tests passed: $($result.PassedCount)."
exit 0
