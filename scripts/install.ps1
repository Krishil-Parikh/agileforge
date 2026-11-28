# One-time install of `virtualpod` on Windows. From the repository folder:
#   powershell -ExecutionPolicy Bypass -File scripts\install.ps1
# Checks Bun and git, installs dependencies, links the `virtualpod` command, makes sure it is on PATH, then runs the
# guided setup (connect a Gemini key and/or a local Ollama). Safe to re-run.
# (ASCII only: Windows PowerShell 5.1 reads scripts without a BOM in the ANSI code page.)
$ErrorActionPreference = "Continue"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
function Say($m) { Write-Host "  $m" }
function Fail($m) { Write-Host $m -ForegroundColor Red; exit 1 }
Write-Host "virtualpod install" -ForegroundColor Cyan

# 1. Bun
if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
  Write-Host "Bun (the JavaScript runtime virtualpod runs on) is not installed." -ForegroundColor Yellow
  $ans = Read-Host "Install it now from https://bun.sh? [Y/n]"
  if ($ans -eq "" -or $ans -match "^[Yy]") {
    powershell -NoProfile -c "irm bun.sh/install.ps1 | iex"
    $env:Path = "$env:USERPROFILE\.bun\bin;$env:Path"
    if (-not (Get-Command bun -ErrorAction SilentlyContinue)) { Fail "Bun did not install; see https://bun.sh" }
  } else { Fail "Install Bun from https://bun.sh, then run this script again." }
}
Say ("bun " + (bun --version))

# 2. git
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Fail "git is required: install it from https://git-scm.com/download/win, then run this script again."
}
Say ((git --version) -replace "git version ", "git ")

# 3. dependencies + the command
Say "installing dependencies..."
bun install --silent | Out-Null
if ($LASTEXITCODE -ne 0) { Fail "bun install failed (run 'bun install' to see why)" }
Push-Location (Join-Path $root "apps\cli")
bun link --silent | Out-Null
$linked = $LASTEXITCODE
Pop-Location
if ($linked -ne 0) { Fail "could not link the virtualpod command (run 'bun link' in apps\cli to see why)" }

# 4. PATH (Bun's global bin folder)
$bin = Join-Path $env:USERPROFILE ".bun\bin"
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if (-not ($userPath -split ";" | Where-Object { $_ -ieq $bin })) {
  [Environment]::SetEnvironmentVariable("Path", "$bin;$userPath", "User")
  Say "added $bin to your PATH (new terminals pick it up)"
}
if (-not ($env:Path -split ";" | Where-Object { $_ -ieq $bin })) { $env:Path = "$bin;$env:Path" }
Say "virtualpod command installed"

# 5. guided setup
Write-Host ""
virtualpod setup
if ($LASTEXITCODE -eq 0) {
  Write-Host ""
  Write-Host "Done. Open a new terminal anywhere and type:  virtualpod" -ForegroundColor Green
}
