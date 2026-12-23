@ECHO OFF
SetLocal EnableExtensions
@REM ================================================================
@REM  重建 my-opencode-tps-tui1 的 V2 npm 缓存入口链接 (JUNCTION)
@REM
@REM  本文件由生成器产出，请勿手工修改
@REM      生成器  \gen_relink.ps1
@REM      模板    \relink2.cmd.tpl
@REM      改法    改模板或改生成器里的目标清单后重新生成
@REM
@REM  背景
@REM      OpenCode V2 解析包名 spec 时使用独立缓存布局：
@REM          %USERPROFILE%\.cache\opencode\npm\<spec>\<generation>\node_modules\<name>
@REM      与 V1 的 packages\<spec>\node_modules\<name> 不是同一路径
@REM      本脚本用 JUNCTION 把 V2 缓存入口指回插件源码本体
@REM      与 V1 的 scripts\relink.cmd 并存，互不替代
@REM
@REM  要点
@REM      V2 缓存侧必须存在数字 generation 目录，且 node_modules\<name> 存在
@REM      只链接 <spec> 目录无效，V2 仍会转去联网安装
@REM
@REM  行为
@REM      已就绪则直接返回，不做任何删除
@REM      仅在链接损坏时才移除旧链接，且不带 /S，不会递归进目标目录
@REM ================================================================

@REM STEP 插件参数 (由生成器写入)
SET "PLUGIN_NAME=my-opencode-tps-tui1"
SET "PLUGIN_SPEC=my-opencode-tps-tui1@latest"
SET "PLUGIN_DIR_REL=.."
SET "PLUGIN_ENTRY=tui.tsx"
SET "V2_GEN=1798029215361"

@REM STEP 帮助参数
IF /I "%~1"=="Help"   GOTO :USAGE
IF /I "%~1"=="-Help"  GOTO :USAGE
IF /I "%~1"=="--Help" GOTO :USAGE
IF /I "%~1"=="-H"     GOTO :USAGE
IF /I "%~1"=="/?"     GOTO :USAGE

@REM STEP 把包根解析成绝对路径
SET "PLUGIN_DIR=%~dp0%PLUGIN_DIR_REL%"
FOR %%a IN ("%PLUGIN_DIR%") DO SET "PLUGIN_DIR=%%~fa"

SET "PKG_JSON=%PLUGIN_DIR%\package.json"
SET "ENTRY_FILE=%PLUGIN_DIR%\%PLUGIN_ENTRY%"

@REM STEP 哨兵 1：包清单必须存在
IF NOT EXIST "%PKG_JSON%" (
	ECHO [中止] 未找到包清单：%PKG_JSON%
	ECHO        请确认 PLUGIN_DIR_REL=[%PLUGIN_DIR_REL%] 是否指向正确的包根
	EXIT /B 1
)

@REM STEP 哨兵 2：入口文件必须存在
IF NOT EXIST "%ENTRY_FILE%" (
	ECHO [中止] 未找到入口文件：%ENTRY_FILE%
	ECHO        宿主的入口解析依赖 main 或 exports 指向的文件真实存在
	EXIT /B 1
)

@REM STEP 哨兵 3：包名必须与脚本声明一致
SET "PKG_NAME="
FOR /F "tokens=2 delims=:, " %%a IN ('FINDSTR /I /C:"name" "%PKG_JSON%"') DO SET "PKG_NAME=%%~a"
IF DEFINED PKG_NAME (
	IF /I NOT "%PKG_NAME%"=="%PLUGIN_NAME%" (
		ECHO [中止] 包名与脚本声明不一致
		ECHO        包清单里的 name：[%PKG_NAME%]
		ECHO        脚本里的 PLUGIN_NAME：[%PLUGIN_NAME%]
		EXIT /B 4
	)
)

@REM STEP 组装 V2 缓存路径
@REM STEP 解析 V2 缓存根：优先遵循宿主 XDG_CACHE_HOME，其次显式覆盖，最后回退默认用户目录
SET "CACHE_BASE=%USERPROFILE%\.cache\opencode"
IF DEFINED XDG_CACHE_HOME SET "CACHE_BASE=%XDG_CACHE_HOME%\opencode"
IF DEFINED OPENCODE_V2_CACHE_ROOT SET "CACHE_BASE=%OPENCODE_V2_CACHE_ROOT%"
SET "CACHE_ROOT=%CACHE_BASE%\npm\%PLUGIN_SPEC%"
SET "GEN_DIR=%CACHE_ROOT%\%V2_GEN%"
SET "CACHE_NM=%GEN_DIR%\node_modules"
SET "LINK_PATH=%CACHE_NM%\%PLUGIN_NAME%"

@REM STEP 幂等短路：已就绪直接返回
IF EXIST "%LINK_PATH%\package.json" (
	ECHO [就绪] %LINK_PATH%
	ECHO        已指向 %PLUGIN_DIR%
	EXIT /B 0
)

@REM STEP 建目录
IF NOT EXIST "%CACHE_ROOT%" MKDIR "%CACHE_ROOT%"
IF NOT EXIST "%GEN_DIR%" MKDIR "%GEN_DIR%"
IF NOT EXIST "%CACHE_NM%" MKDIR "%CACHE_NM%"

@REM STEP 清理损坏的旧链接
@REM WARN 只用 RMDIR 不带 /S，只移除重解析点，不递归删除目标目录内容
IF EXIST "%LINK_PATH%\" (
	ECHO [提示] 检测到损坏或过期的旧链接，先移除
	RMDIR "%LINK_PATH%" 2>NUL
)
IF EXIST "%LINK_PATH%\" (
	ECHO [中止] 旧链接无法自动移除，请手工删除该目录后重试
	ECHO        %LINK_PATH%
	EXIT /B 2
)

@REM STEP 创建 JUNCTION
SET "MKLINK_TRIES=0"
:MKLINK_TRY
MKLINK /J "%LINK_PATH%" "%PLUGIN_DIR%"
IF NOT ERRORLEVEL 1 GOTO :MKLINK_OK
SET /A MKLINK_TRIES+=1
IF %MKLINK_TRIES% GEQ 3 GOTO :MKLINK_FAIL
ECHO [提示] 链接创建失败，重试第 %MKLINK_TRIES% 次
PING -n 2 127.0.0.1 >NUL
GOTO :MKLINK_TRY

:MKLINK_FAIL
ECHO [失败] JUNCTION 目录链接创建失败 ^(已重试 3 次^)
ECHO        %LINK_PATH%
EXIT /B 1

:MKLINK_OK
IF NOT EXIST "%LINK_PATH%\package.json" (
	ECHO [失败] 链接已建立但穿透校验不通过
	EXIT /B 1
)

ECHO [完成] %LINK_PATH%
ECHO        指向 %PLUGIN_DIR%
ECHO.
ECHO V2 生效方式：重启 opencode2 后，插件从该缓存入口加载
EXIT /B 0

:USAGE
ECHO 重建 my-opencode-tps-tui1 的 V2 npm 缓存入口链接 ^(JUNCTION^)
ECHO.
ECHO 用法：
ECHO     relink2.cmd                                执行重建
ECHO     relink2.cmd [--Help^|-Help^|Help^|-H^|/^?]  显示本帮助
ECHO.
ECHO 何时需要：
ECHO     opencode2 首次部署本插件
ECHO     手动清理过 %USERPROFILE%\.cache\opencode\npm
ECHO     插件仓库换了路径或改了目录名
ECHO.
ECHO 说明：
ECHO     V2 使用独立 npm 缓存布局，入口在 spec generation node_modules 下
ECHO     V1 的 scripts\relink.cmd 指向 packages 目录，两者互不替代
ECHO     已就绪时脚本直接返回，不做任何删除
EXIT /B 0
