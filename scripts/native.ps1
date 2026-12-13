param(
  [ValidateSet('up','down','status')][string]$Action = 'up',
  [int]$ApiPort = 3001
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$runtimeRoot = Join-Path $projectRoot '.runtime'
Set-Location -LiteralPath $projectRoot

function Test-Port([int]$Port) {
  $client = New-Object System.Net.Sockets.TcpClient
  try { $pending = $client.BeginConnect('127.0.0.1', $Port, $null, $null); if (!$pending.AsyncWaitHandle.WaitOne(800)) { return $false }; $client.EndConnect($pending); return $true } catch { return $false } finally { $client.Close() }
}
function Wait-Port([int]$Port) {
  for ($i=0; $i -lt 60; $i++) { if (Test-Port $Port) { return }; Start-Sleep -Seconds 1 }
  throw "Service on port $Port did not start; see .runtime/logs."
}
function Run-Node([string[]]$Arguments) {
  & node @Arguments
  if ($LASTEXITCODE -ne 0) { throw 'Node command failed; see the output above.' }
}
if ($Action -eq 'status') { Run-Node @('scripts/native-status.mjs'); exit }
if (!(Test-Path -LiteralPath (Join-Path $runtimeRoot 'credentials.json'))) { Run-Node @('scripts/native-env.mjs') }
$credentials = Get-Content -Raw -LiteralPath (Join-Path $runtimeRoot 'credentials.json') | ConvertFrom-Json
$env:DOTENV_CONFIG_PATH = Join-Path $projectRoot '.env.native.local'
$env:ERLANG_HOME = Join-Path $runtimeRoot 'erlang'
$env:RABBITMQ_BASE = Join-Path $runtimeRoot 'rabbitmq-data'
$env:RABBITMQ_CONFIG_FILE = Join-Path $env:RABBITMQ_BASE 'rabbitmq'
$env:RABBITMQ_ENABLED_PLUGINS_FILE = Join-Path $env:RABBITMQ_BASE 'enabled_plugins'
$env:RABBITMQ_ERLANG_COOKIE = $credentials.cookie
$env:RABBITMQ_NODENAME = 'rabbit@localhost'
$env:ERL_EPMD_ADDRESS = '127.0.0.1'
$env:RABBITMQ_SERVER_ADDITIONAL_ERL_ARGS = '+S 2:2 +A 4 -kernel inet_dist_use_interface {127,0,0,1}'
$env:PGPASSWORD = $credentials.postgres
$postgresBin = Join-Path $runtimeRoot 'postgres\pgsql\bin'
$postgresData = Join-Path $runtimeRoot 'postgres-data'
$rabbitBin = Join-Path $runtimeRoot 'rabbitmq\rabbitmq_server-4.1.8\sbin'
$registryFile = Join-Path $runtimeRoot 'processes.json'
$tracked = @{}
if (Test-Path -LiteralPath $registryFile) {
  $saved = Get-Content -Raw -LiteralPath $registryFile | ConvertFrom-Json
  foreach ($entry in $saved.PSObject.Properties) { $tracked[$entry.Name] = $entry.Value }
}
function Is-OurProcess($Record) {
  if (!$Record) { return $false }
  $process = Get-CimInstance Win32_Process -Filter "ProcessId=$($Record.id)" -ErrorAction SilentlyContinue
  return ($process -and $process.CommandLine -and $process.CommandLine.Contains($projectRoot) -and $process.CreationDate.ToUniversalTime().ToString('o') -eq $Record.created)
}
function Start-NodeProcess([string]$Name, [string]$Script, [string]$Extra = '') {
  if (Is-OurProcess $tracked[$Name]) { Write-Output "$Name is already running"; return }
  $arguments = @((Join-Path $projectRoot $Script))
  if ($Extra) { $arguments += $Extra }
  $logStamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $process = Start-Process -FilePath (Get-Command node).Source -ArgumentList $arguments -WorkingDirectory $projectRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $runtimeRoot "logs\$Name-$logStamp.stdout.log") -RedirectStandardError (Join-Path $runtimeRoot "logs\$Name-$logStamp.stderr.log") -PassThru
  $info = Get-CimInstance Win32_Process -Filter "ProcessId=$($process.Id)"
  $tracked[$Name] = @{id=$process.Id;created=$info.CreationDate.ToUniversalTime().ToString('o')}
  $tracked | ConvertTo-Json | Set-Content -LiteralPath $registryFile -Encoding UTF8
  Write-Output "$Name started (PID $($process.Id))"
}

if ($Action -eq 'down') {
  foreach ($name in @('api','dispatcher','index-worker','agent-worker','quant-worker','breadth-collector')) {
    if (Is-OurProcess $tracked[$name]) { Stop-Process -Id $tracked[$name].id; Write-Output "$name stopped" }
  }
  # Control commands authenticate against this project's dedicated service directories.
  if (Test-Port 5672) { & (Join-Path $rabbitBin 'rabbitmqctl.bat') stop }
  if (Test-Port 5432) { & (Join-Path $postgresBin 'pg_ctl.exe') -D $postgresData -m fast -w stop }
  if (Test-Port 6379) {
    $redisOwner = Get-NetTCPConnection -LocalPort 6379 -State Listen | Select-Object -First 1 -ExpandProperty OwningProcess
    $redisProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$redisOwner"
    if (!$redisProcess.ExecutablePath.StartsWith((Join-Path $runtimeRoot 'redis'), [StringComparison]::OrdinalIgnoreCase)) { throw 'Redis port belongs to another installation; it was not stopped.' }
    $redisCli = (Get-ChildItem (Join-Path $runtimeRoot 'redis') -Filter redis-cli.exe -Recurse | Select-Object -First 1).FullName
    & $redisCli -h 127.0.0.1 -p 6379 shutdown save
  }
  Write-Output 'Native stack stopped. Data directories were preserved.'
  exit
}

foreach ($required in @((Join-Path $postgresBin 'pg_ctl.exe'),(Join-Path $env:ERLANG_HOME 'bin\erl.exe'),(Join-Path $rabbitBin 'rabbitmq-server.bat'))) {
  if (!(Test-Path -LiteralPath $required)) { throw 'Native binaries are missing. Run python scripts/setup-native.py first.' }
}
if (!(Test-Path -LiteralPath (Join-Path $postgresData 'PG_VERSION'))) {
  & (Join-Path $postgresBin 'initdb.exe') -D $postgresData -U stock --encoding=UTF8 --locale=C --auth-host=scram-sha-256 --auth-local=scram-sha-256 "--pwfile=$(Join-Path $runtimeRoot 'pg-password.txt')"
  if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL initialization failed.' }
}
if (!(Test-Port 5432)) {
  & (Join-Path $postgresBin 'pg_ctl.exe') -D $postgresData -l (Join-Path $runtimeRoot 'logs\postgres.log') -o '-h 127.0.0.1 -p 5432 -c shared_buffers=64MB -c max_connections=60' -w start
  if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL startup failed.' }
}
$exists = & (Join-Path $postgresBin 'psql.exe') -h 127.0.0.1 -U stock -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='stock'"
if ($LASTEXITCODE -ne 0) { throw 'Cannot authenticate to the local PostgreSQL instance.' }
if ($exists -ne '1') { & (Join-Path $postgresBin 'createdb.exe') -h 127.0.0.1 -U stock stock; if ($LASTEXITCODE -ne 0) { throw 'Database creation failed.' } }
if (!(Test-Port 6379)) {
  $redisExe = (Get-ChildItem (Join-Path $runtimeRoot 'redis') -Filter redis-server.exe -Recurse | Select-Object -First 1).FullName
  Start-Process -FilePath $redisExe -ArgumentList 'redis.conf' -WorkingDirectory (Join-Path $runtimeRoot 'redis-data') -WindowStyle Hidden -RedirectStandardOutput (Join-Path $runtimeRoot 'logs\redis.stdout.log') -RedirectStandardError (Join-Path $runtimeRoot 'logs\redis.stderr.log') | Out-Null
}
if (!(Test-Port 5672)) {
  Start-Process -FilePath $env:ComSpec -ArgumentList '/d','/c',(Join-Path $rabbitBin 'rabbitmq-server.bat') -WorkingDirectory $projectRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $runtimeRoot 'logs\rabbitmq.stdout.log') -RedirectStandardError (Join-Path $runtimeRoot 'logs\rabbitmq.stderr.log') | Out-Null
}
Wait-Port 5432; Wait-Port 6379; Wait-Port 5672
Run-Node @('scripts/native-status.mjs')
Run-Node @('server/platform/migrate.mjs')
Start-NodeProcess 'dispatcher' 'server/platform/dispatcher.mjs'
Start-NodeProcess 'index-worker' 'server/platform/worker.mjs' 'index'
Start-NodeProcess 'agent-worker' 'server/platform/worker.mjs' 'analysis'
Start-NodeProcess 'quant-worker' 'server/platform/worker.mjs' 'backtest'
Start-NodeProcess 'breadth-collector' 'scripts/breadth-scheduler.mjs'
$env:PORT = [string]$ApiPort
if (!(Test-Port $ApiPort)) { Start-NodeProcess 'api' 'server/index.mjs' } elseif (!(Is-OurProcess $tracked['api'])) { throw "Port $ApiPort is occupied by another process. Existing API was not stopped." }
Wait-Port $ApiPort
Write-Output "Native stack started. API: http://localhost:$ApiPort / RabbitMQ: http://localhost:15672"
