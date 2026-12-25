<#
.SYNOPSIS
  一键安装 dsh-travel-contract 插件与配套 Skill 到当前 Windows 电脑的 DeepSeek Harness (DSH)。
  所有路径均基于当前脚本相对解析，把整个 dsh-travel-contract 文件夹复制到任意 Windows 机器均可直接运行。
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
#>
param(
  [string]$Profile = "desktop",
  [string]$DshCmd = ""
)

$ErrorActionPreference = "Stop"

# 基于当前脚本位置动态解析插件根目录（零写死绝对路径）
$PluginDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$SkillSrc = Join-Path $PluginDir "skills\travel-contract\SKILL.md"
$DshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE ".dsh" }
$SkillDstDir = Join-Path $DshHome "skills\travel-contract"
$SkillDst = Join-Path $SkillDstDir "SKILL.md"

function Find-DshCmd {
  param([string]$Hint)
  if ($Hint -and (Test-Path $Hint)) { return (Resolve-Path $Hint).Path }

  $inPath = Get-Command dsh.cmd, dsh -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($inPath) { return $inPath.Source }

  # 从正在运行的 DeepSeek Harness 进程动态定位
  $proc = Get-Process | Where-Object { $_.Name -match 'DeepSeek' -and $_.Path } | Select-Object -First 1
  if ($proc) {
    $appDir = Split-Path $proc.Path -Parent
    $cand = Join-Path $appDir "resources\runtime\cli\bin\dsh.cmd"
    if (Test-Path $cand) { return $cand }
  }

  # 常见安装位置兜底探测
  $roots = @($env:LOCALAPPDATA, $env:ProgramFiles, ${env:ProgramFiles(x86)}) | Where-Object { $_ }
  foreach ($r in $roots) {
    foreach ($sub in @("Programs\DeepSeek Harness", "DeepSeek Harness", "DeepSeekHarness", "deepseek_harness")) {
      $cand = Join-Path $r "$sub\resources\runtime\cli\bin\dsh.cmd"
      if (Test-Path $cand) { return $cand }
    }
  }
  return $null
}

$dsh = Find-DshCmd -Hint $DshCmd
if (-not $dsh) {
  Write-Error "未自动找到 dsh.cmd。请先启动一次 DeepSeek Harness，或通过 -DshCmd 传入 dsh.cmd 路径后重试。"
  exit 1
}

Write-Host "[1/2] 挂载插件到 DSH profile ($Profile)..." -ForegroundColor Cyan
$linkTarget = "link:" + ($PluginDir -replace '\\', '/')
& $dsh plugin --profile $Profile add $linkTarget
if ($LASTEXITCODE -ne 0) {
  Write-Error "挂载插件失败 (exit=$LASTEXITCODE)"
  exit $LASTEXITCODE
}

Write-Host "[2/2] 安装配套 Skill 到 $SkillDst ..." -ForegroundColor Cyan
if (-not (Test-Path $SkillSrc)) {
  Write-Error "未找到 Skill 文件：$SkillSrc"
  exit 1
}
New-Item -ItemType Directory -Force -Path $SkillDstDir | Out-Null
Copy-Item -Force -Path $SkillSrc -Destination $SkillDst

Write-Host ""
Write-Host "✅ 安装完成！" -ForegroundColor Green
Write-Host "   插件目录：$PluginDir"
Write-Host "   Skill位置：$SkillDst"
Write-Host "   下一步：请从系统托盘彻底退出并重新打开 DeepSeek Harness 即可使用。"
