param(
  [string]$ProjectDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
)

$desktop = [Environment]::GetFolderPath("Desktop")
$shell = New-Object -ComObject WScript.Shell

$inName = ([string][char]0xCD9C) + ([string][char]0xADFC) + ".lnk"
$outName = ([string][char]0xD1F4) + ([string][char]0xADFC) + ".lnk"

$inBat = Join-Path $ProjectDir "in.bat"
$outBat = Join-Path $ProjectDir "out.bat"
$inIcon = Join-Path $ProjectDir "assets\icons\punch-in.ico"
$outIcon = Join-Path $ProjectDir "assets\icons\punch-out.ico"

$inShortcut = $shell.CreateShortcut((Join-Path $desktop $inName))
$inShortcut.TargetPath = $inBat
$inShortcut.WorkingDirectory = $ProjectDir
$inShortcut.IconLocation = "$inIcon,0"
$inShortcut.Save()

$outShortcut = $shell.CreateShortcut((Join-Path $desktop $outName))
$outShortcut.TargetPath = $outBat
$outShortcut.WorkingDirectory = $ProjectDir
$outShortcut.IconLocation = "$outIcon,0"
$outShortcut.Save()

Write-Host "Created shortcuts:"
Write-Host " - $($inShortcut.FullName)"
Write-Host " - $($outShortcut.FullName)"
