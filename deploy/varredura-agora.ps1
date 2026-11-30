# Dispara a varredura de highscores agora, dentro da VM (sem esperar as 09h).
# Usa a senha do painel que está na VM (lida na hora, sem mostrar nem guardar neste PC) e a conexão SSH "artemis-vm"
# (deploy\GUIA-VM.md). Pode levar até ~40 minutos (são 90 mundos). Não duplica o dia: a comparação é sempre com o último valor.
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

# 0.35.4: antes lia data\server.json deste PC, que não acompanha a troca da senha feita na VM
$linha = & ssh -o BatchMode=yes artemis-vm "cd 4rt3mi5 && docker compose exec -T server python -m artemis.server admin-token" |
    Where-Object { $_ -match '^Senha:\s+\S+' } | Select-Object -First 1
if (-not $linha) { throw "Não consegui ler a senha do painel na VM. Confira a conexão (deploy\GUIA-VM.md)." }
$tok = ($linha -replace '^Senha:\s+', '').Trim()

Write-Host "Disparando a varredura na VM (pode levar até ~40 minutos)..." -ForegroundColor Cyan
$remoto = "curl -fsS -m 3000 -X POST http://localhost:8000/api/admin/xp-snapshot -H 'X-Admin-Token: $tok'"
$b64 = [Convert]::ToBase64String((New-Object System.Text.UTF8Encoding($false)).GetBytes($remoto))
$saida = & ssh -o BatchMode=yes -o ServerAliveInterval=60 artemis-vm "echo $b64 | base64 -d | bash"
if ($LASTEXITCODE -ne 0) { throw "A varredura não respondeu. Confira a conexão com a VM (deploy\GUIA-VM.md)." }
Write-Host "Resposta da VM:" -ForegroundColor Green
$saida
