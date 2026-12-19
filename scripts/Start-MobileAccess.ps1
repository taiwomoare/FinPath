[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$configPath = Join-Path $root "data\auth-config.local.json"

if (-not (Test-Path -LiteralPath $configPath)) {
  throw "Mobile access is not configured. Run scripts\Configure-MobileAccess.ps1 first."
}

$config = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json

function Unprotect-Value([string] $protectedValue) {
  if ([string]::IsNullOrWhiteSpace($protectedValue)) {
    return ""
  }

  try {
    $protectedBytes = [System.Convert]::FromBase64String($protectedValue)
    $unprotectedBytes = [System.Security.Cryptography.ProtectedData]::Unprotect(
      $protectedBytes,
      $null,
      [System.Security.Cryptography.DataProtectionScope]::CurrentUser
    )
    return [System.Text.Encoding]::UTF8.GetString($unprotectedBytes)
  } catch {
    throw "Unable to decrypt the stored mobile-access config for this Windows user profile. Re-run this on the same Windows account that created the config file."
  }
}

$clientSecret = Unprotect-Value $config.googleClientSecret
$sessionSecret = Unprotect-Value $config.sessionSecret

$listener = Get-NetTCPConnection -LocalPort $config.port -State Listen -ErrorAction SilentlyContinue
if ($listener) {
  $process = Get-Process -Id $listener.OwningProcess -ErrorAction Stop
  if ($process.ProcessName -ne "node") {
    throw "Port $($config.port) is already in use by $($process.ProcessName); FinPath was not restarted."
  }
  Stop-Process -Id $listener.OwningProcess -Force
  Start-Sleep -Milliseconds 400
}

$env:GOOGLE_CLIENT_ID = $config.googleClientId
$env:GOOGLE_CLIENT_SECRET = $clientSecret
$env:SESSION_SECRET = $sessionSecret
$env:APP_BASE_URL = $config.appBaseUrl
$env:PORT = [string] $config.port
$env:NODE_ENV = "production"

$node = Start-Process -FilePath "node" -ArgumentList "server.js" -WorkingDirectory $root -WindowStyle Hidden -PassThru
Start-Sleep -Seconds 1

try {
  $response = Invoke-WebRequest -Uri "http://localhost:$($config.port)/login" -UseBasicParsing -TimeoutSec 5
  if ($response.Content -notmatch "Continue with Google") {
    throw "The login page did not indicate Google sign-in was configured."
  }
} catch {
  Stop-Process -Id $node.Id -Force -ErrorAction SilentlyContinue
  throw
}

$clientSecret = $null
$sessionSecret = $null
Write-Host ""
Write-Host "FinPath mobile access is running." -ForegroundColor Green
Write-Host "Open on your phone: $($config.appBaseUrl)"
Write-Host "Google callback: $($config.appBaseUrl)/auth/google/callback"
