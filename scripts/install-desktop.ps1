param(
  [string]$InstallRoot = (Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Programs\Kindle Cards'),
  [string]$ShortcutFolder = [Environment]::GetFolderPath('Desktop'),
  [switch]$NoOpen,
  [switch]$Repair
)
$ErrorActionPreference = 'Stop'
$Source = $PSScriptRoot
$Manifest = Get-Content -LiteralPath (Join-Path $Source 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$Version = $Manifest.version
if ($Manifest.name -ne 'kindle-cards' -or $Version -notmatch '^\d+\.\d+\.\d+(-[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*)?$') { throw 'Invalid Kindle Cards build.' }
$HomeDir = Join-Path $InstallRoot 'DesktopApp'
$Versions = Join-Path $HomeDir 'versions'
$Destination = Join-Path $Versions $Version
$Node = Join-Path $HomeDir 'node.exe'
$Launcher = Join-Path $HomeDir 'desktop.mjs'
$Library = Join-Path $HomeDir 'library'
$Shell = New-Object -ComObject WScript.Shell
$Link = Join-Path $ShortcutFolder 'Kindle Cards.lnk'
$Mutex = New-Object Threading.Mutex($false,'Local\KindleCardsDesktopSetup')
if (!$Mutex.WaitOne(60000)) { throw 'An update is already in progress.' }
try {
  [void][IO.Directory]::CreateDirectory($Versions)
  $Files = @('dist','node_modules','runtime','scripts','src','package.json','package-lock.json','server.mjs','desktop.mjs','kindle-cards-icon.ico')
  foreach($File in $Files) {
    if (!(Test-Path -LiteralPath (Join-Path $Source $File))) { throw "Package missing $File" }
  }
  if (!(Test-Path -LiteralPath $Destination) -or $Repair) {
    $Stage = Join-Path $Versions ('.install-'+[guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory($Stage)
    Write-Host "Installing Kindle Cards $Version..."
    foreach($File in $Files) {
      if($File -eq 'node_modules') {
        $Modules = Join-Path $Stage $File
        [void][IO.Directory]::CreateDirectory($Modules)
        Get-ChildItem -LiteralPath (Join-Path $Source $File) -Force | Where-Object { $_.Name -ne 'lucide-react' } | ForEach-Object {
          Copy-Item -LiteralPath $_.FullName -Destination $Modules -Recurse -Force
        }
      } else {
        Copy-Item -LiteralPath (Join-Path $Source $File) -Destination $Stage -Recurse -Force
      }
    }
    Push-Location $Stage
    try {
      & '.\runtime\node.exe' --input-type=module -e "import './server.mjs';import './desktop.mjs';import {readFileSync,existsSync} from 'node:fs';const html=readFileSync('dist/index.html','utf8');if(!html.includes('/assets/')||[...html.matchAll(/\/assets\/[A-Za-z0-9._-]+/g)].some(x=>!existsSync('dist'+x[0])))process.exit(2)"
      if ($LASTEXITCODE -ne 0) { throw 'Application preflight failed. Previous version kept.' }
    } finally { Pop-Location }
    if (Test-Path -LiteralPath $Destination) {
      $Prior = Join-Path $Versions ('.previous-'+[guid]::NewGuid().ToString('N'))
      [IO.Directory]::Move($Destination,$Prior)
      try { [IO.Directory]::Move($Stage,$Destination) } catch { [IO.Directory]::Move($Prior,$Destination); throw }
    } else { [IO.Directory]::Move($Stage,$Destination) }
  }
  if (!(Test-Path -LiteralPath $Library)) {
    $TempData = Join-Path $HomeDir ('.library-'+[guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory($TempData)
    $Legacy = Join-Path $InstallRoot 'bookshelf-20261024\data\screenshots'
    $Portable = Join-Path $Source 'data\screenshots'
    if (Test-Path -LiteralPath (Join-Path $Portable 'vault.sqlite')) {
      throw 'This portable folder already contains a database. Export a full backup, install from a fresh extraction, then import your ZIP.'
    }
    if (Test-Path -LiteralPath $Legacy) { Copy-Item -LiteralPath $Legacy -Destination (Join-Path $TempData 'screenshots') -Recurse }
    [IO.Directory]::Move($TempData,$Library)
  }
  Push-Location $Source
  try { $Highest = & (Join-Path $Destination 'runtime\node.exe') --input-type=module -e "import {installed} from './desktop.mjs';console.log((await installed(process.argv[1]))[0])" $HomeDir } finally { Pop-Location }
  if ($LASTEXITCODE -ne 0) {throw 'Could not resolve installed version.'}
  if ($Highest -eq $Version -or !(Test-Path -LiteralPath $Launcher)) {
    foreach($Entry in @('runtime\node.exe','kindle-cards-icon.ico','desktop.mjs','Open Kindle Cards.vbs')) {
      $From = Join-Path $Source $Entry
      $To = Join-Path $HomeDir ([IO.Path]::GetFileName($Entry))
      if ((Test-Path -LiteralPath $To) -and ((Get-FileHash -LiteralPath $To).Hash -eq (Get-FileHash -LiteralPath $From).Hash)) { continue }
      $New = "$To.$([guid]::NewGuid().ToString('N')).new"
      Copy-Item -LiteralPath $From -Destination $New
      if (Test-Path -LiteralPath $To) { [IO.File]::Replace($New,$To,"$To.previous") } else { [IO.File]::Move($New,$To) }
    }
  }
  $Shortcut = $Shell.CreateShortcut($Link)
  $Target = Join-Path $env:SystemRoot 'System32\wscript.exe'
  $ArgsText = '"' + (Join-Path $HomeDir 'Open Kindle Cards.vbs') + '"'
  if ($Shortcut.TargetPath -ne $Target -or $Shortcut.Arguments -ne $ArgsText -or $Repair) {
    if ((Test-Path -LiteralPath $Link) -and !(Test-Path -LiteralPath (Join-Path $HomeDir 'Previous shortcut.lnk'))) {
      Copy-Item -LiteralPath $Link -Destination (Join-Path $HomeDir 'Previous shortcut.lnk')
    }
    $Shortcut.TargetPath = $Target
    $Shortcut.Arguments = $ArgsText
    $Shortcut.WorkingDirectory = $HomeDir
    $Shortcut.IconLocation = Join-Path $HomeDir 'kindle-cards-icon.ico'
    $Shortcut.Description = 'Kindle Cards - latest installed version'
    $Shortcut.Save()
    if ($Shell.CreateShortcut($Link).Arguments -ne $ArgsText) {throw 'Desktop shortcut verification failed.'}
  }
  Write-Host "Kindle Cards $Highest | $Link"
} finally { $Mutex.ReleaseMutex(); $Mutex.Dispose() }
if (!$NoOpen) {
  & $Node $Launcher
  if ($LASTEXITCODE -ne 0) { throw 'Could not launch Kindle Cards.' }
}
