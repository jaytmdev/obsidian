# Exercise the actual NSIS binary on a disposable Windows CI runner, not a developer's PC.
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $Installer,
    [string] $PreviousInstaller,
    [string] $Unpacked = 'release/win-unpacked'
)

$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or -not $env:RUNNER_TEMP) {
    throw 'Run this install/uninstall test only on a disposable Windows Actions runner.'
}
$Installer = (Resolve-Path -LiteralPath $Installer).Path
if ($PreviousInstaller) { $PreviousInstaller = (Resolve-Path -LiteralPath $PreviousInstaller).Path }
$expectedArchive = (Get-FileHash -LiteralPath (Join-Path $Unpacked 'resources/app.asar')).Hash
$product = 'Obsidian Launcher'
$appId = 'app.obsidian.launcher'
$base = Join-Path $env:RUNNER_TEMP ("Obsidian installer smoke " + [guid]::NewGuid())
$installDir = Join-Path $base $product
$appExe = Join-Path $installDir "$product.exe"
$uninstaller = Join-Path $installDir "Uninstall $product.exe"
$appData = Join-Path $env:APPDATA $product
$desktop = [Environment]::GetFolderPath('DesktopDirectory')
$programs = [Environment]::GetFolderPath('Programs')
$desktopLink = if ($desktop) { Join-Path $desktop "$product.lnk" }
$startLink = if ($programs) { Join-Path $programs "$product.lnk" }
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$approvalKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run'
$uninstallRoots = @(
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
    'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'
)

function Find-Registration {
    Get-ItemProperty -Path ($uninstallRoots | ForEach-Object { "$_\*" }) -ErrorAction SilentlyContinue |
        Where-Object { $_.DisplayName -like "$product*" }
}
function Assert-That([bool] $Condition, [string] $Message) {
    if (-not $Condition) { throw $Message }
}
function Invoke-Setup([string] $File, [string] $Arguments) {
    # NSIS requires /D= to be the final, unquoted option,
    # even when the destination contains spaces. Do not pass --force-run in CI.
    Write-Host "Running $([IO.Path]::GetFileName($File)) $Arguments"
    $process = Start-Process -FilePath $File -ArgumentList $Arguments -PassThru
    try {
        if (-not $process.WaitForExit(180000)) {
            $process.Kill($true)
            throw "Timed out: $File"
        }
        Assert-That ($process.ExitCode -eq 0) "Setup exited with $($process.ExitCode): $File"
    } finally {
        $process.Dispose()
    }
}
function Assert-Installed([bool] $Candidate) {
    Assert-That (Test-Path -LiteralPath $appExe -PathType Leaf) 'Launcher executable is missing.'
    Assert-That (Test-Path -LiteralPath $uninstaller -PathType Leaf) 'Uninstaller is missing.'
    $registrations = @(Find-Registration)
    Assert-That ($registrations.Count -eq 1) "Expected one Windows uninstall registration; got $($registrations.Count)."
    $expectedCommand = '"' + $uninstaller + '" /currentuser'
    Assert-That ($registrations[0].UninstallString -eq $expectedCommand) 'Windows did not register the chosen per-user installation.'
    if ($startLink) { Assert-That (Test-Path -LiteralPath $startLink) 'Start menu shortcut is missing.' }
    if ($desktopLink) { Assert-That (Test-Path -LiteralPath $desktopLink) 'Desktop shortcut is missing.' }
    if ($Candidate) {
        $installedArchive = (Get-FileHash -LiteralPath (Join-Path $installDir 'resources/app.asar')).Hash
        Assert-That ($installedArchive -eq $expectedArchive) 'Setup did not install the candidate app archive.'
    }
}
function Installed-Processes {
    Get-Process -Name $product -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $appExe }
}
# Query the key, not a mandatory named value: a pristine runner and a clean uninstall
# are both expected to have no such value. Real access/provider errors still fail the gate.
function Read-OptionalRegistryValue([string] $Path, [string] $Name) {
    if (-not (Test-Path -LiteralPath $Path -ErrorAction Stop)) { return $null }
    $properties = Get-ItemProperty -LiteralPath $Path -ErrorAction Stop
    # RegistryProvider emits no object for a present key with zero values.
    if ($null -eq $properties) { return $null }
    $entry = $properties.PSObject.Properties[$Name]
    if ($null -eq $entry) { return $null }
    return $entry.Value
}

function Write-RemovalDiagnostics {
    $left = @(Get-ChildItem -LiteralPath $installDir -ErrorAction SilentlyContinue | Select-Object -First 20 -ExpandProperty Name)
    $running = @(Installed-Processes)
    $registered = @(Find-Registration).Count -ne 0
    Write-Host "Uninstall diagnostics: install files [$($left -join ', ')]; registration remains: $registered; app PIDs [$($running.Id -join ', ')]."
    $file = Get-Item -LiteralPath $appExe -ErrorAction SilentlyContinue
    if ($file) {
        Write-Host "Remaining executable: $($file.Length) bytes; attributes $($file.Attributes); version $($file.VersionInfo.FileVersion)."
        try { Write-Host "Remaining executable SHA-256: $((Get-FileHash -LiteralPath $appExe).Hash)." }
        catch { Write-Host "Executable hash unavailable: $($_.Exception.Message)" }
        try {
            $handle = [IO.File]::Open($appExe, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None)
            $handle.Dispose()
            Write-Host 'Executable can be opened exclusively now.'
        } catch {
            Write-Host "Exclusive open failed with 0x$('{0:X8}' -f $_.Exception.GetBaseException().HResult): $($_.Exception.GetBaseException().Message)"
        }
    }
    $pending = @(Read-OptionalRegistryValue 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager' 'PendingFileRenameOperations')
    $changesForExe = @($pending | Where-Object { $_ -and $_.EndsWith($appExe, [StringComparison]::OrdinalIgnoreCase) })
    Write-Host "Pending reboot file operations referencing this exact executable: $($changesForExe.Count)."
}

function Remove-Installed {
    $running = @(Installed-Processes)
    Assert-That ($running.Count -eq 0) "Silent setup unexpectedly started Obsidian (PIDs: $($running.Id -join ', '))."

    # Use the silent form of Windows' registered command. NSIS launches a
    # temporary uninstaller and the launcher process can return before that child ends.
    try { Invoke-Setup $uninstaller '/currentuser /S' }
    catch {
        Write-RemovalDiagnostics
        throw
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    do {
        $filesRemain = (Test-Path -LiteralPath $appExe) -or (Test-Path -LiteralPath $uninstaller)
        $registrationRemains = @(Find-Registration).Count -ne 0
        $linksRemain = ($startLink -and (Test-Path -LiteralPath $startLink)) -or ($desktopLink -and (Test-Path -LiteralPath $desktopLink))
        if (-not ($filesRemain -or $registrationRemains -or $linksRemain)) { break }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $deadline)

    if ($filesRemain -or $registrationRemains -or $linksRemain) {
        Write-RemovalDiagnostics
        Write-Host "Shortcuts remain: $linksRemain."
    }
    Assert-That (-not (Test-Path -LiteralPath $appExe)) 'Launcher was not removed.'
    Assert-That (-not (Test-Path -LiteralPath $uninstaller)) 'Uninstaller was not removed.'
    Assert-That (@(Find-Registration).Count -eq 0) 'Windows uninstall registration remains.'
    if ($startLink) { Assert-That (-not (Test-Path -LiteralPath $startLink)) 'Start menu shortcut remains.' }
    if ($desktopLink) { Assert-That (-not (Test-Path -LiteralPath $desktopLink)) 'Desktop shortcut remains.' }
}
function Assert-Data {
    foreach ($entry in $sentinels.GetEnumerator()) {
        Assert-That (Test-Path -LiteralPath $entry.Key -PathType Leaf) "Data removed: $($entry.Key)"
        Assert-That ((Get-Content -LiteralPath $entry.Key -Raw) -ceq $entry.Value) "Data changed: $($entry.Key)"
    }
}
function Get-StartupEntry([string] $Path) {
    Read-OptionalRegistryValue $Path $appId
}

Assert-That (@(Find-Registration).Count -eq 0) 'Existing Obsidian installation detected; refusing to test.'
Assert-That (-not (Test-Path -LiteralPath $appData)) 'Existing Obsidian user data detected; refusing to test.'
Assert-That ((-not $desktopLink) -or (-not (Test-Path -LiteralPath $desktopLink))) 'Existing Obsidian desktop shortcut detected.'
Assert-That ((-not $startLink) -or (-not (Test-Path -LiteralPath $startLink))) 'Existing Obsidian Start menu shortcut detected.'
Assert-That ($null -eq (Get-StartupEntry $runKey)) 'Existing Obsidian startup setting detected.'
Assert-That ($null -eq (Get-StartupEntry $approvalKey)) 'Existing Obsidian startup approval detected.'

$backup = Join-Path $base 'Save backup location\game-a\slot.sav'
$save = Join-Path $base 'Installed game location\slot.sav'
$sentinels = [ordered]@{}
$sentinels[(Join-Path $appData 'obsidian.json')] = '{"settings":{"theme":"aurora"},"games":{"game-a":{"name":"Installer test"}}}'
$sentinels[(Join-Path $appData 'history.json')] = '{"game-a":[{"elapsedSeconds":120}]}'
$sentinels[(Join-Path $appData 'covers\game-a.png')] = 'fixture artwork bytes'
$sentinels[(Join-Path $appData 'backups\obsidian.json')] = 'fixture library recovery copy'
$sentinels[$backup] = 'fixture save backup contents'
$sentinels[$save] = 'fixture game save contents'

[void] (New-Item -Path $base -ItemType Directory)
try {
    # First verify the candidate can start from a clean machine.
    Invoke-Setup $Installer "/S /currentuser /D=$installDir"
    Assert-Installed $true
    if ($PreviousInstaller) {
        Remove-Installed
        Invoke-Setup $PreviousInstaller "/S /currentuser /D=$installDir"
        Assert-Installed $false
    }

    foreach ($entry in $sentinels.GetEnumerator()) {
        [void] (New-Item -Path (Split-Path -Parent $entry.Key) -ItemType Directory -Force)
        Set-Content -LiteralPath $entry.Key -Value $entry.Value -NoNewline
    }
    $startup = '"' + $appExe + '" --start-hidden'
    if (-not (Test-Path -LiteralPath $runKey)) { [void] (New-Item -Path $runKey -Force) }
    if (-not (Test-Path -LiteralPath $approvalKey)) { [void] (New-Item -Path $approvalKey -Force) }
    New-ItemProperty -LiteralPath $runKey -Name $appId -Value $startup -PropertyType String -Force | Out-Null
    New-ItemProperty -LiteralPath $approvalKey -Name $appId -Value ([byte[]]@(2,0,0,0,0,0,0,0,0,0,0,0)) -PropertyType Binary -Force | Out-Null

    # Same update-mode arguments as the updater, minus its optional relaunch flag.
    # No /D on upgrade: the existing registration must determine the directory.
    Invoke-Setup $Installer '/S --updated'
    Assert-Installed $true
    Assert-Data
    Assert-That ((Get-StartupEntry $runKey) -eq $startup) 'Updating removed the startup setting.'
    Assert-That ($null -ne (Get-StartupEntry $approvalKey)) 'Updating removed the startup approval.'
    Remove-Installed
    Assert-Data
    Assert-That ($null -eq (Get-StartupEntry $runKey)) 'Removing Obsidian left a startup command.'
    Assert-That ($null -eq (Get-StartupEntry $approvalKey)) 'Removing Obsidian left a startup approval.'
    $from = if ($PreviousInstaller) { 'the previous release' } else { 'the candidate itself' }
    Write-Host "PASS: clean install, update-mode replacement of $from, data preservation and uninstall."
} finally {
    if (Test-Path -LiteralPath $uninstaller) {
        try { Remove-Installed } catch { Write-Warning "Cleanup failed: $_" }
    }
    foreach ($keyPath in @($runKey, $approvalKey)) {
        if ($null -ne (Get-StartupEntry $keyPath)) {
            Remove-ItemProperty -LiteralPath $keyPath -Name $appId -ErrorAction Stop
        }
    }
    if (Test-Path -LiteralPath $appData) { Remove-Item -LiteralPath $appData -Recurse -Force }
    if (Test-Path -LiteralPath $base) { Remove-Item -LiteralPath $base -Recurse -Force }
}
