param([string]$PackageDirectory, [switch]$Force)
$ErrorActionPreference="Stop"
if(!$PackageDirectory){throw 'Specify -PackageDirectory pointing to an extracted desktop-capable package.'}
$Script=Join-Path $PackageDirectory 'install-desktop.ps1'
& $Script -NoOpen -Repair:$Force
