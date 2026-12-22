#Requires -Version 7
# Signs an assembled helper ad hoc the way a release signs it: with the hardened runtime and only the
# entitlements in src-tauri/macos/<executable>.entitlements. The hardened runtime refuses what those do
# not allow, so a missing one shows in development and in host:smoke instead of in the released app:
#   node          allow-jit — V8 compiles at run time
#   textree-host  allow-jit — so does .NET; disable-library-validation — the native libraries it
#                 unpacks at launch and the model runtime it downloads are not signed by our team
param([Parameter(Mandatory)][string]$Path)
$ErrorActionPreference = 'Stop'
$name = Split-Path -Leaf $Path
$entitlements = Join-Path $PSScriptRoot '..' 'src-tauri' 'macos' "$name.entitlements"
if (-not (Test-Path $entitlements)) { throw "no entitlements for $name at $entitlements" }
& codesign --force --options runtime --entitlements $entitlements --sign - $Path
if ($LASTEXITCODE -ne 0) { throw "signing $name failed ($LASTEXITCODE)" }
