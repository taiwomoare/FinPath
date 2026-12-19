[CmdletBinding()]
param(
  [string] $AppBaseUrl = "https://your-app.example.com",
  [int] $Port = 4173
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$dataPath = Join-Path $root "data"
$configPath = Join-Path $dataPath "auth-config.local.json"

Write-Host ""
Write-Host "Configure FinPath Google sign-in" -ForegroundColor Cyan
Write-Host "Your Google authorized redirect URI must be:"
Write-Host "$AppBaseUrl/auth/google/callback" -ForegroundColor Yellow
Write-Host ""

$clientId = (Read-Host "Paste the Google Client ID").Trim()
if ($clientId -notmatch "^[^\s]+\.apps\.googleusercontent\.com$") {
  throw "That does not look like a Google web application Client ID."
}

$clientSecret = Read-Host "Paste the Google Client Secret (input is hidden)" -AsSecureString
$secretPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($clientSecret)
try {
  if ([string]::IsNullOrWhiteSpace([Runtime.InteropServices.Marshal]::PtrToStringBSTR($secretPointer))) {
    throw "The Google Client Secret cannot be blank."
  }
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($secretPointer)
}

$randomBytes = New-Object byte[] 48
$generator = [Security.Cryptography.RandomNumberGenerator]::Create()
try {
  $generator.GetBytes($randomBytes)
} finally {
  $generator.Dispose()
}
$sessionSecret = [Convert]::ToBase64String($randomBytes) | ConvertTo-SecureString -AsPlainText -Force

New-Item -ItemType Directory -Path $dataPath -Force | Out-Null
[ordered]@{
  googleClientId = $clientId
  googleClientSecret = ConvertFrom-SecureString $clientSecret
  sessionSecret = ConvertFrom-SecureString $sessionSecret
  appBaseUrl = $AppBaseUrl
  port = $Port
} | ConvertTo-Json | Set-Content -LiteralPath $configPath -Encoding ASCII

Write-Host ""
Write-Host "Credentials stored encrypted for your Windows account." -ForegroundColor Green
& (Join-Path $PSScriptRoot "Start-MobileAccess.ps1")
