# deploy.ps1 —— 一键发布：提交所有改动并推送到 GitHub
#
# Cloudflare 连着 main 分支，推送后会自动重新构建并部署（约 2~4 分钟），
# 所以以后更新站点就三步：改文件 → 本地 pnpm dev 看效果 → 双击/运行这个脚本。
#
# 用法（在项目文件夹里打开 PowerShell）：
#   .\deploy.ps1                          # 自动生成提交信息（update: 日期 时间）
#   .\deploy.ps1 -Message "改了一下关于页"   # 自定义提交信息
#   .\deploy.ps1 -NoPush                  # 只提交到本地，先不推送
#
# 如果提示「禁止运行脚本」，用这条命令：
#   powershell -ExecutionPolicy Bypass -File .\deploy.ps1

param(
  [string]$Message = "",
  [switch]$NoPush
)

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

# 本机 Git 没加进 PATH，这里直接用全路径；以后把 C:\Program Files\Git\cmd 加进 PATH 就可以直接写 git
$git = 'C:\Program Files\Git\cmd\git.exe'
if (-not (Test-Path $git)) { $git = 'git' }

Write-Host '== 检查改动 ==' -ForegroundColor Cyan
$status = & $git status --porcelain
if (-not $status) {
  Write-Host '没有需要提交的改动，站点已是最新。' -ForegroundColor Yellow
  exit 0
}
$status | ForEach-Object { Write-Host "  $_" }

if ([string]::IsNullOrWhiteSpace($Message)) {
  $Message = 'update: ' + (Get-Date -Format 'yyyy-MM-dd HH:mm')
}

Write-Host ''
Write-Host '== 提交 ==' -ForegroundColor Cyan
Write-Host "提交信息：$Message"
& $git add -A
& $git -c core.autocrlf=false commit -m $Message | Out-Host

if ($NoPush) {
  Write-Host '已提交到本地（未推送）。' -ForegroundColor Yellow
  exit 0
}

Write-Host ''
Write-Host '== 推送到 GitHub ==' -ForegroundColor Cyan
# git 把进度信息写到 stderr，PowerShell 会把它当成错误；这里统一重定向到临时文件，只按退出码判断成败
$ErrorActionPreference = 'Continue'
$logFile = Join-Path $env:TEMP 'deploy-push.log'
for ($i = 1; $i -le 6; $i++) {
  & $git push origin main *> $logFile
  $code = $LASTEXITCODE
  $out = Get-Content -Raw $logFile -ErrorAction SilentlyContinue
  if ($code -eq 0 -or $out -match 'main -> main' -or $out -match 'Everything up-to-date') {
    Write-Host '推送成功。Cloudflare 会自动重新构建部署（约 2~4 分钟）。' -ForegroundColor Green
    exit 0
  }
  Write-Host "第 $i 次推送失败，5 秒后重试…" -ForegroundColor Yellow
  Write-Host ($out -replace '\s+', ' ').Trim() -ForegroundColor DarkGray
  Start-Sleep -Seconds 5
}

Write-Host '推送多次失败，请检查网络后重新运行：.\deploy.ps1' -ForegroundColor Red
exit 1