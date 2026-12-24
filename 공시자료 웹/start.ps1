$ErrorActionPreference = 'Stop'
$nodeRuntime = Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe'
if (-not (Test-Path -LiteralPath $nodeRuntime)) {
  $nodeCommand = Get-Command node -ErrorAction SilentlyContinue
  if (-not $nodeCommand) { throw 'Node.js 실행 파일을 찾을 수 없습니다. README의 실행 환경을 확인하세요.' }
  $nodeRuntime = $nodeCommand.Source
}
$appDirectory = $PSScriptRoot
$url = 'http://127.0.0.1:8765'
$running = $false
try { $health = Invoke-RestMethod -Uri ($url + '/api/health') -TimeoutSec 2; $running = $health.app -eq 'energy-disclosure-local' } catch {}
if (-not $running) {
  $runtimeData = Join-Path $appDirectory '.data'
  New-Item -ItemType Directory -Path $runtimeData -Force | Out-Null
  $entryScript = Join-Path $appDirectory 'server.mjs'
  Start-Process -FilePath $nodeRuntime -ArgumentList @('"' + $entryScript + '"') -WorkingDirectory $appDirectory -WindowStyle Hidden -RedirectStandardOutput (Join-Path $runtimeData 'server.log') -RedirectStandardError (Join-Path $runtimeData 'server.error.log') | Out-Null
  for ($attempt = 0; $attempt -lt 40; $attempt++) {
    Start-Sleep -Milliseconds 300
    try { $health = Invoke-RestMethod -Uri ($url + '/api/health') -TimeoutSec 1; if ($health.app -eq 'energy-disclosure-local') { $running = $true; break } } catch {}
  }
}
if (-not $running) { throw '웹 화면을 시작하지 못했습니다. .data\server.error.log를 확인하세요. 포트 8765 충돌일 수 있습니다.' }
# This is the interactive browser the user asked to see, not a background helper.
Start-Process $url
Write-Host '로컬 웹 화면을 열었습니다. 자료는 이 PC에서만 처리됩니다.'
