@echo off
chcp 936 >nul
title 行动代号 Codenames - 局域网服务器（游戏期间请勿关闭）
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 goto NO_NODE

if not exist "node_modules\qrcode-generator\package.json" goto NEED_INSTALL
goto START

:NEED_INSTALL
echo [初始化] 正在安装二维码依赖（首次启动需要联网）...
call npm install --no-audit --no-fund
if errorlevel 1 goto NPM_FAIL
goto START

:START
echo 正在启动行动代号中文局域网服务器...
echo 本窗口会显示局域网地址和两队密码，游戏过程中请勿关闭；按 Ctrl+C 可安全退出并自动保存。
echo.
node server.js %*
if errorlevel 1 goto NODE_FAIL
goto END

:NO_NODE
echo ============================================================
echo  [错误] 未找到 Node.js！
echo  请先安装 Node.js 18 或更高版本：https://nodejs.org/
echo  安装完成后重新双击本文件即可。
echo ============================================================
pause
exit /b 1

:NPM_FAIL
echo [错误] npm install 失败，请检查网络或代理设置后重试。
pause
exit /b 1

:NODE_FAIL
echo.
echo [服务器异常退出] 请查看上方错误信息（例如端口冲突可在 config.json 修改 port）。
pause

:END
