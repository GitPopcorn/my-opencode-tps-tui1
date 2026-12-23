/**
 * 自检：验证格式化分档、耗时冻结口径与整行渲染结果
 * </br>运行：bun run scripts/selftest.ts
 * @author DeepSeek_V4_Flash
 * @date 2026-09-11
 * @note note
 */

import { EMPTY, formatCount, formatDuration, formatRate } from "../src/format.js";
import { resolveConfig } from "../src/config.js";
import {
	buildReadout,
	freshState,
	noteAssistantFinished,
	noteAssistantStarted,
	noteIdle,
	noteStatus,
	noteTextDelta,
	noteUserMessage,
} from "../src/metrics.js";
import { composeSidebarLines, buildLine, displayValue, displayWidth, fieldValue } from "../src/render.js";
import type { FieldEntry } from "../src/render.js";
import { applyV2Event, V2_EVENT_TYPES } from "../src/v2.js";

// ===== ===== ===== ===== [常量] ===== ===== ===== =====

/** CONST 断言失败计数，最终以此决定退出码 */
let failures = 0;

// ===== ===== ===== ===== [测试辅助方法] ===== ===== ===== =====

/**
 * 单条断言：实际值与期望值严格相等才算通过
 * @param {string} label 断言说明，输出在行首便于定位
 * @param {unknown} actual 实际值
 * @param {unknown} expected 期望值
 * @return {void} 无返回值，失败时累加 failures
 * @author DeepSeek_V4_Flash
 * @date 2026-09-11
 * @note 实际值与期望值均以 JSON 序列化输出，便于肉眼比对
 */
function check(label: string, actual: unknown, expected: unknown): void {
	// STEP 判定并计数
	const ok = actual === expected;
	if (! ok) failures = failures + 1;
	
	// STEP 输出断言结果行
	const mark = ok ? "PASS " : "FAIL ";
	console.log(`[${mark}] ${label}: ${JSON.stringify(actual)}${ok ? "" : ` (期望 ${JSON.stringify(expected)})`}`);
	
}

// ===== ===== ===== ===== [区段一：格式化函数自检] ===== ===== ===== =====

// STEP 计数缩写：整数量级、k/m/b 量级与无数据占位

console.log("== 计数缩写 ==");
check("560", formatCount(560), "560");
check("999", formatCount(999), "999");
check("27450", formatCount(27450), "27.45k");
check("1234567", formatCount(1234567), "1.2346m");
check("2500000000", formatCount(2500000000), "2.5b");
check("undefined", formatCount(undefined), "-");

// STEP 时长分档：ms / s / m+s / h+m+s 四种模式与精度钳制

console.log("== 时长分档 ==");
check("850ms", formatDuration(850), "850ms");
check("8.5s", formatDuration(8500), "8.50s");
check("2m57s", formatDuration(177000), "2m57s");
check("26m45s", formatDuration(1605000), "26m45s");
check("1h1m1s", formatDuration(3661000), "1h1m1s");
check("1 位小数", formatDuration(8500, 1), "8.5s");
check("0 位小数取整秒", formatDuration(8500, 0), "9s");

// STEP 速率分档：按数量级取 0/1/2 位小数

console.log("== 速率分档 ==");
check("60.3", formatRate(60.3), "60.3");
check("104", formatRate(104), "104");
check("9.5", formatRate(9.5), "9.50");

// ===== ===== ===== ===== [区段二：事件流模拟与读数校验] ===== ===== ===== =====

// STEP 构造四轮合成事件的时间表

console.log("== 事件流模拟 ==");
/** CONST 合成事件轮次表：每轮给出起点偏移、TTFT、wall 耗时、输出词元 */
const TURNS: Array<{ start: number; ttft: number; wall: number; tokens: number }> = [
	{ start: 0, ttft: 10000, wall: 500000, tokens: 9000 },
	{ start: 600000, ttft: 9500, wall: 400000, tokens: 8890 },
	{ start: 1100000, ttft: 10000, wall: 528000, tokens: 9000 },
	{ start: 1800000, ttft: 8500, wall: 177000, tokens: 560 },
];
// NOTE 四轮合计 TTFT 均值 9.5s、词元 27450、wall 1605000ms (26m45s)，末轮 560 词元 / 177000ms

/** CONST 指标状态容器，承载全部合成事件的结果 */
const state = freshState();
/** CONST 固定会话 ID，全部事件都投到这个会话上 */
const session = "ses_selftest";

// SUBSTEP 逐轮回放事件：user 锚定 → assistant 开始 → 首增量锚定 TTFT → 完成

for (const turn of TURNS) {
	const messageID = `msg_${turn.start}`;
	noteUserMessage(state, session, turn.start, `usr_${turn.start}`);
	noteAssistantStarted(state, session, session && messageID, turn.start);
	// PART 首条增量落在 start+ttft，即 TTFT 锚点 (按 5 字节/词元喂数据)
	noteTextDelta(state, session, messageID, turn.start + turn.ttft, turn.tokens * 5);
	noteAssistantFinished(state, session, messageID, {
		completedAt: turn.start + turn.wall,
		outputTokens: turn.tokens,
		reasoningTokens: 0,
		finish: "stop",
		errored: false,
	});
	
}

// STEP 末轮结束进入 busy：耗时走实时口径，按当前时间逐秒增长

noteStatus(state, session, { type: "busy" });

/** CONST 解析后的默认配置，后续全部断言共用 */
const config = resolveConfig(undefined);
/** CONST busy 断言的观测时刻：末轮起点 + wall + 额外 60s，用于验证逐秒增长 */
const BUSY_NOW = 1800000 + 177000 + 60000;
const busyReadout = buildReadout(state, session, BUSY_NOW, config);

// SUBSTEP busy 期断言：耗时增长、状态与活动高亮

console.log("--- busy (进行中) ---");
check("busy 时 DUR 逐秒增长", fieldValue("DUR", busyReadout, config), "3m57s");
check("busy 时 TOTAL_DUR 逐秒增长", fieldValue("TOTAL_DUR", busyReadout, config), "27m45s");
check("busy 时 STS Waiting...", fieldValue("STS", busyReadout, config), "Waiting...");
check("busy 即活动", busyReadout.active, true);

// STEP idle 后耗时冻结在结算值，累计读数全部保留

noteIdle(state, session);
const readout = buildReadout(state, session, BUSY_NOW + 600000, config);

// SUBSTEP idle 断言：挂机回来读到完整摘要而非占位符

console.log("--- idle (挂机回来) ---");
check("idle 后 DUR 冻结在结算值", fieldValue("DUR", readout, config), "2m57s");
check("idle 后 TOTAL_DUR 冻结在结算值", fieldValue("TOTAL_DUR", readout, config), "26m45s");
check("idle 后 TOKEN 保留", fieldValue("TOKEN", readout, config), "560");
check("idle 后 TOTAL_TK 保留", fieldValue("TOTAL_TK", readout, config), "27.45k");
check("idle 后 TTFT 保留", fieldValue("TTFT", readout, config), "9s");
check("idle 后 AVG_TTFT 保留", fieldValue("AVG_TTFT", readout, config), "10s");
check("idle 后 STS Ready", fieldValue("STS", readout, config), "Ready");
check("idle 即静止", readout.active, false);
check("TPS 回落本轮均值", fieldValue("TPS", readout, config), "3.32");

// SUBSTEP 整行渲染断言：全部字段拼成单块文本

console.log("--- 整行 (单块文本) ---");
const line = buildLine(readout, config);
console.log(line);
check(
	"整行内容",
	line,
	"TPS 3.32 | AVG_TPS 17.5 | TOKEN 560 | TOTAL_TK 27.45k | TTFT 9s | AVG_TTFT 10s | DUR 2m57s | TOTAL_DUR 26m45s | STS Ready",
);

// ===== ===== ===== ===== [区段三：空值占位与配置行为] ===== ===== ===== =====

// STEP 空会话读数：占位文本撑住结构，hideEmpty 开启时整段隐藏

console.log("== 空值占位 ==");
const emptyReadout = buildReadout(freshState(), "ses_none", 0, config);
check(
	"空会话全字段占位 (hideEmpty 默认关)",
	buildLine(emptyReadout, config),
	"TPS 0 | AVG_TPS 0 | TOKEN 0 | TOTAL_TK 0 | TTFT 0 | AVG_TTFT 0 | DUR 0 | TOTAL_DUR 0 | STS -",
);
check("hideEmpty 开启时空段隐藏", buildLine(emptyReadout, resolveConfig({ hideEmpty: true })), "STS -");
check("emptyText 可覆盖", buildLine(emptyReadout, resolveConfig({ emptyText: "1" })).includes("TTFT 1"), true);
check("displayValue 占位替换", displayValue("TPS", "-", config), "0");
check("displayValue 原样透传", displayValue("TPS", "560", config), "560");
check("displayValue 不动 STS 文案", displayValue("STS", "-", config), "-");

// STEP 配置归一化：去重、未知字段、回落、钳制与开关默认值

console.log("== 配置行为 ==");
check("去重与未知字段", resolveConfig({ items: ["TPS", "TPS", "NOPE", "STS"] }).items.join(","), "TPS,STS");
check("空数组回落全展示", resolveConfig({ items: [] }).items.length, 9);
check("STS 文案覆盖", resolveConfig({ sts: { waiting: "排队中..." } }).sts.waiting, "排队中...");
check("scope=message 生效", resolveConfig({ scope: "message" }).scope, "message");
check("刷新档位解析", JSON.stringify(resolveConfig({ refreshCountMs: 3000 }).refresh), '{"live":500,"count":3000,"clock":1000}');
check("刷新间隔下限钳制", resolveConfig({ refreshLiveMs: 10 }).refresh.live, 100);
check("刷新间隔上限钳制", resolveConfig({ refreshClockMs: 999999 }).refresh.clock, 60000);
check("hideEmpty 默认关", resolveConfig(undefined).hideEmpty, false);
check("colorize 默认开", resolveConfig(undefined).colorize, true);
check("colorize 可关闭", resolveConfig({ colorize: false }).colorize, false);
check("旧字段名 CST 已移除", resolveConfig({ items: ["CST"] }).items.length, 9);

// STEP labels 显示名：覆盖生效、未知键忽略、空串与非对象回落默认、整行前缀替换

console.log("== labels 显示名 ==");
check("labels 未配置时默认为字段名", resolveConfig(undefined).labels.TOKEN, "TOKEN");
check("labels 合法覆盖生效", resolveConfig({ labels: { TOKEN: "✪" } }).labels.TOKEN, "✪");
check("labels 未提及的字段保留默认", resolveConfig({ labels: { TOKEN: "词" } }).labels.TPS, "TPS");
check("labels 未知键被忽略", resolveConfig({ labels: { NOPE: "x" } }).labels.TPS, "TPS");
check("labels 空串回落默认", resolveConfig({ labels: { TOKEN: "" } }).labels.TOKEN, "TOKEN");
check("labels 非字符串回落默认", resolveConfig({ labels: { TOKEN: 123 } }).labels.TOKEN, "TOKEN");
check("labels 非对象回落默认", resolveConfig({ labels: "x" }).labels.DUR, "DUR");
/** CONST 配了自定义显示名的配置：英文缩写、符号、Emoji 各覆盖一项 */
const labeled = resolveConfig({ labels: { TPS: "✦", AVG_TPS: "AVG", DUR: "⏱️" } });
/** CONST 配置显示名后的整行文本 */
const labeledLine = buildLine(readout, labeled);
check("整行前缀使用自定义显示名", labeledLine.startsWith("✦ 3.32 | AVG 17.5"), true);
check("Emoji 前缀生效", labeledLine.includes("⏱️ 2m57s"), true);
check("未覆盖字段仍用字段名", labeledLine.includes("TOKEN 560"), true);
check("labels 不影响 hideEmpty 行为", buildLine(emptyReadout, resolveConfig({ hideEmpty: true, labels: { STS: "态" } })), "态 -");

// ===== ===== ===== ===== [区段四：轮次裁决与幂等] ===== ===== ===== =====

// STEP 轮进行中收到任何 user 消息都不得清轮

console.log("== 轮进行中收到任何 user 消息都不得清轮 ==");
// NOTE OpenCode 会发重复投递、也会发平台合成的"新"user 消息 (ID 不同)，
// 把清轮寄托在 user 事件上会导致流式中的 TOKEN 出现 350 -> 0 -> 100 -> 0 的锯齿

/** CONST 轮进行中场景的独立状态容器 */
const mid = freshState();
noteUserMessage(mid, "ses_t", 0, "usr_a");
noteAssistantStarted(mid, "ses_t", "msg_a", 0);
noteTextDelta(mid, "ses_t", "msg_a", 100, 2500);
const midBefore = buildReadout(mid, "ses_t", 500, config);
check("流式中 TOKEN 估算", fieldValue("TOKEN", midBefore, config), "500");

// SUBSTEP 注入两条全新的 user 消息 (合成消息 / 换皮重发)，断言读数不被清零

noteUserMessage(mid, "ses_t", 200, "usr_b");
noteUserMessage(mid, "ses_t", 300, "usr_c");
const midAfter = buildReadout(mid, "ses_t", 700, config);
check("轮进行中 user 消息不清零 TOKEN", fieldValue("TOKEN", midAfter, config), "500");
check("轮进行中 user 消息不影响 TTFT", fieldValue("TTFT", midAfter, config), "100ms");

// SUBSTEP 工具续跑 (finish=tool-calls) 后的下一条消息不开启新轮

noteAssistantFinished(mid, "ses_t", "msg_a", { completedAt: 800, outputTokens: 450, reasoningTokens: 0, finish: "tool-calls", errored: false });
noteAssistantStarted(mid, "ses_t", "msg_b", 900);
const continued = buildReadout(mid, "ses_t", 1000, config);
check("工具续跑不拆轮 (TOKEN 累计保留)", fieldValue("TOKEN", continued, config), "450");
check("工具续跑不拆轮 (TOTAL_TK 不重复结算)", fieldValue("TOTAL_TK", continued, config), "450");

// STEP 幂等与清零时机：重复投递不清零，真正的新一轮才重置单会话字段

console.log("== 幂等与清零时机 ==");
// SUBSTEP 重复投递同一条 user 消息 (实测 OpenCode 会重复发 updated) 不得清空本轮读数

// STEP 重复投递同一条 user 消息 (实测 OpenCode 会重复发 updated) 不得清空本轮读数
noteUserMessage(state, session, BUSY_NOW + 500000, "usr_1800000");
const afterDup = buildReadout(state, session, BUSY_NOW + 500000, config);
check("重复 user 事件不清零 TOKEN", fieldValue("TOKEN", afterDup, config), "560");
check("重复 user 事件不清零 DUR", fieldValue("DUR", afterDup, config), "2m57s");
check("重复 user 事件不清零 TOTAL_TK", fieldValue("TOTAL_TK", afterDup, config), "27.45k");

// SUBSTEP 真正的新一轮开始才重置单会话字段，累计值保留

noteUserMessage(state, session, BUSY_NOW + 600000, "usr_next");
const nextTurn = buildReadout(state, session, BUSY_NOW + 600000, config);
check("新 user 消息清零 TOKEN", displayValue("TOKEN", fieldValue("TOKEN", nextTurn, config), config), "0");
check("新 user 消息清零 TTFT", displayValue("TTFT", fieldValue("TTFT", nextTurn, config), config), "0");
check("新 user 消息清零 DUR", displayValue("DUR", fieldValue("DUR", nextTurn, config), config), "0");
check("新 user 消息保留 TOTAL_TK", fieldValue("TOTAL_TK", nextTurn, config), "27.45k");

// STEP 流式中的 TOKEN 实时估算：按字节估算单调增长，完成后权威值接管

console.log("== 流式中的 TOKEN 实时估算 ==");
/** CONST 流式估算场景的独立状态容器 */
const live = freshState();
noteUserMessage(live, "ses_live", 0, "usr_0");
noteAssistantStarted(live, "ses_live", "msg_0", 0);
noteTextDelta(live, "ses_live", "msg_0", 100, 2000);
const streamingReadout = buildReadout(live, "ses_live", 500, config);
check("流式中 TOKEN 按字节估算", fieldValue("TOKEN", streamingReadout, config), "400");

// SUBSTEP 追加增量后估算随之增长

noteTextDelta(live, "ses_live", "msg_0", 300, 500);
const streamingGrow = buildReadout(live, "ses_live", 700, config);
check("估算随流式增长", fieldValue("TOKEN", streamingGrow, config), "500");

// SUBSTEP 完成后权威值接管，不被估算峰值顶住

noteAssistantFinished(live, "ses_live", "msg_0", {
	completedAt: 900,
	outputTokens: 380,
	reasoningTokens: 0,
	finish: "stop",
	errored: false,
});
const settledReadout = buildReadout(live, "ses_live", 1000, config);
check("完成后权威值接管 (不被估算峰值顶住)", fieldValue("TOKEN", settledReadout, config), "380");

// ===== ===== ===== ===== [区段五：侧边栏区块与展示位置] ===== ===== ===== =====

// STEP 显示宽度：ASCII 按 1 列，CJK / 全角 / 代理对按 2 列

console.log("== displayWidth 显示宽度 ==");
check("ascii 单列", displayWidth("abc"), 3);
check("中文双列", displayWidth("指标"), 4);
check("时钟符号双列", displayWidth("⏱️"), 2);
check("中西混排", displayWidth("a中b"), 4);
check("Emoji 代理对双列", displayWidth("😀"), 2);

// STEP 展示位置归一化：去重、丢弃未知位置、保持顺序、空结果回落默认全开

console.log("== locations 展示位置 ==");
check("locations 默认全开", resolveConfig(undefined).locations.join(","), "prompt,sidebar");
check("locations 单选生效", resolveConfig({ locations: ["sidebar"] }).locations.join(","), "sidebar");
check("locations 空数组回落默认", resolveConfig({ locations: [] }).locations.join(","), "prompt,sidebar");
check("locations 未知位置回落默认", resolveConfig({ locations: ["nope"] }).locations.join(","), "prompt,sidebar");
check("locations 去重", resolveConfig({ locations: ["prompt", "prompt"] }).locations.join(","), "prompt");
check("locations 保持用户顺序", resolveConfig({ locations: ["sidebar", "prompt"] }).locations.join(","), "sidebar,prompt");
check("locations 非数组回落默认", resolveConfig({ locations: "prompt" }).locations.join(","), "prompt,sidebar");

// STEP 侧边栏区块选项：默认值、合法覆盖与非法回落

console.log("== 侧边栏区块配置 ==");
check("sidebarSlot 默认 content", resolveConfig(undefined).sidebarSlot, "content");
check("sidebarSlot=footer 生效", resolveConfig({ sidebarSlot: "footer" }).sidebarSlot, "footer");
check("sidebarSlot 非法回落 content", resolveConfig({ sidebarSlot: "nope" }).sidebarSlot, "content");
check("sidebarCollapsed 默认不折叠", resolveConfig(undefined).sidebarCollapsed, false);
check("sidebarCollapsed=true 生效", resolveConfig({ sidebarCollapsed: true }).sidebarCollapsed, true);
check("sidebarCollapsed 非布尔回落", resolveConfig({ sidebarCollapsed: 1 }).sidebarCollapsed, false);
check("sidebarTitle 默认", resolveConfig(undefined).sidebarTitle, "METRICS");
check("sidebarTitle 覆盖生效", resolveConfig({ sidebarTitle: "指标" }).sidebarTitle, "指标");
check("sidebarTitle 空串回落", resolveConfig({ sidebarTitle: "" }).sidebarTitle, "METRICS");
check("sidebarTitle 非字符串回落", resolveConfig({ sidebarTitle: 123 }).sidebarTitle, "METRICS");
check("sidebarIndent 默认两空格", JSON.stringify(resolveConfig(undefined).sidebarIndent), '"  "');
check("sidebarIndent 覆盖生效", resolveConfig({ sidebarIndent: "····" }).sidebarIndent, "····");
check("sidebarIndent 空串表示不缩进", resolveConfig({ sidebarIndent: "" }).sidebarIndent, "");
check("sidebarIndent 非字符串回落", resolveConfig({ sidebarIndent: 4 }).sidebarIndent, "  ");
check("sidebarAlign 默认开", resolveConfig(undefined).sidebarAlign, true);
check("sidebarAlign=false 生效", resolveConfig({ sidebarAlign: false }).sidebarAlign, false);
check("sidebarAlign 非布尔回落开启", resolveConfig({ sidebarAlign: "no" }).sidebarAlign, true);
check("sidebarSpinner 默认开", resolveConfig(undefined).sidebarSpinner, true);
check("sidebarSpinner=false 生效", resolveConfig({ sidebarSpinner: false }).sidebarSpinner, false);
check("sidebarSpinner 非布尔 0 回落开启", resolveConfig({ sidebarSpinner: 0 }).sidebarSpinner, true);
check("sidebarSpinner 非布尔字符串回落开启", resolveConfig({ sidebarSpinner: "no" }).sidebarSpinner, true);
check("sidebarSpinner null 回落开启", resolveConfig({ sidebarSpinner: null }).sidebarSpinner, true);

// STEP 侧边栏多行渲染：关对齐单空格分隔，开对齐按显示宽度右对齐值列

console.log("== composeSidebarLines 侧边栏区块 ==");
/** CONST 侧边栏区块自检用的字段项：宽度不一致的显示名由 labeled 配置提供 */
const sideEntries: FieldEntry[] = [
	{ field: "TPS", value: "3.32" },
	{ field: "TOKEN", value: "560" },
];
/** CONST 中文显示名配置：TOKEN 显示名只有 2 列宽，与 TPS 的 3 列不一致 */
const sideConfig = resolveConfig({ labels: { TOKEN: "词" } });
/** CONST 排版参数：两个空格缩进并开启值列对齐 */
const sideLayout = { indent: "  ", align: true };

// SUBSTEP 关对齐：每行形如 缩进 + 显示名 + 单空格 + 值

const plainLines = composeSidebarLines(sideEntries, sideConfig, { indent: "  ", align: false });
check("关对齐首行", plainLines[0], "  TPS 3.32");
check("关对齐次行", plainLines[1], "  词 560");
check("关对齐行数与字段数一致", plainLines.length, 2);

// SUBSTEP 开对齐：中文显示名的 value 视觉起始列与 ASCII 显示名一致

const alignedLines = composeSidebarLines(sideEntries, sideConfig, sideLayout);
check("开对齐首行", alignedLines[0], "  TPS 3.32");
check("开对齐次行补白", alignedLines[1], "  词  560");
check("首行 value 起始列", displayWidth(alignedLines[0].slice(0, alignedLines[0].indexOf("3.32"))), 6);
check("中文行 value 起始列与首行相同", displayWidth(alignedLines[1].slice(0, alignedLines[1].indexOf("560"))), 6);

// SUBSTEP hideEmpty：无数据字段整行不出现，全过滤时返回空数组

/** CONST 无数据字段项：EMPTY 即占位符 */
const emptyEntries: FieldEntry[] = [
	{ field: "TPS", value: "3.32" },
	{ field: "TTFT", value: EMPTY },
];
check("hideEmpty 滤掉无数据行", composeSidebarLines(emptyEntries, resolveConfig({ hideEmpty: true }), sideLayout).join("|"), "  TPS 3.32");
check("hideEmpty 关闭时用占位文本", composeSidebarLines(emptyEntries, resolveConfig({ emptyText: "0" }), sideLayout).join("|"), "  TPS  3.32|  TTFT 0");
check("全字段被过滤返回空数组", composeSidebarLines([{ field: "TTFT", value: EMPTY }], resolveConfig({ hideEmpty: true }), sideLayout).length, 0);
check("STS 不参与无数据过滤", composeSidebarLines([{ field: "STS", value: EMPTY }], resolveConfig({ hideEmpty: true }), sideLayout).join("|"), "  STS -");

// ===== ===== ===== ===== [区段六：V2 事件适配层] ===== ===== ===== =====

// STEP 事件清单覆盖与去重：subscription 列表与 applyV2Event 分支一一对应

console.log("== V2 事件清单 ==");
check(
	"清单包含关键事件",
	V2_EVENT_TYPES.includes("session.step.ended")
		&& V2_EVENT_TYPES.includes("session.text.delta")
		&& V2_EVENT_TYPES.includes("session.usage.updated")
		&& V2_EVENT_TYPES.includes("session.deleted"),
	true,
);
check("清单无重复", new Set(V2_EVENT_TYPES).size, V2_EVENT_TYPES.length);

// STEP 单会话完整回放：execution.started → step.started → first-token → delta → tool → ended → usage → succeeded

console.log("== V2 单轮事件回放 ==");
const v2state = freshState();
const v2sid = "ses_v2";
let v2r = applyV2Event(v2state, { id: "e1", created: 500, type: "session.execution.started", data: { sessionID: v2sid } });
check("execution.started 强刷", v2r.refresh, "force");
check("execution.started 锚定请求起点", v2state.sessions[v2sid].turn.requestStartAt, 500);
check("execution.started 进入 busy", v2state.sessions[v2sid].status, "busy");

v2r = applyV2Event(v2state, {
	id: "e2",
	created: 600,
	type: "session.step.started",
	data: { sessionID: v2sid, assistantMessageID: "m1", started: 1000 },
});
check("step.started 登记消息计时起点", v2state.sessions[v2sid].timing.m1.requestStartAt, 1000);
check("step.started 保持 busy", v2state.sessions[v2sid].status, "busy");

v2r = applyV2Event(v2state, {
	id: "e3",
	created: 1500,
	type: "session.step.first-token",
	data: { sessionID: v2sid, assistantMessageID: "m1" },
});
check("first-token 锚定 TTFT", v2state.sessions[v2sid].turn.ttftMs, 500);
check("first-token 节流刷新", v2r.refresh, "throttle");

v2r = applyV2Event(v2state, {
	id: "e4",
	created: 1600,
	type: "session.text.delta",
	data: { sessionID: v2sid, assistantMessageID: "m1", ordinal: 0, delta: "x".repeat(50) },
});
check("text.delta 节流刷新", v2r.refresh, "throttle");
applyV2Event(v2state, {
	id: "e5",
	created: 1700,
	type: "session.reasoning.delta",
	data: { sessionID: v2sid, assistantMessageID: "m1", ordinal: 0, delta: "y".repeat(10) },
});
check("delta 累计在飞字节", v2state.sessions[v2sid].turn.pendingBytes, 60);
check("delta 不改写首字时刻", v2state.sessions[v2sid].timing.m1.firstTextAt, 1500);
const v2stream = buildReadout(v2state, v2sid, 3100, config);
check("V2 流式中实时 TPS", fieldValue("TPS", v2stream, config), "8.00");

v2r = applyV2Event(v2state, {
	id: "e6",
	created: 1800,
	type: "session.tool.called",
	data: { sessionID: v2sid, assistantMessageID: "m1", id: "t1" },
});
check("tool.called 丢弃实时窗口", v2state.sessions[v2sid].live, undefined);
check("tool.called 记录工具收尾时间", v2state.sessions[v2sid].timing.m1.lastToolCallAt, 1800);

v2r = applyV2Event(v2state, {
	id: "e7",
	created: 2500,
	type: "session.step.ended",
	data: {
		sessionID: v2sid,
		assistantMessageID: "m1",
		finish: "stop",
		tokens: { input: 10, output: 300, reasoning: 20, cache: { read: 0, write: 0 } },
		cost: 0,
	},
});
check("step.ended 返回词元增量", v2r.completed?.tokens, 320);
check("step.ended 结算本轮词元", v2state.sessions[v2sid].turn.tokens, 320);
check("step.ended 结算生成时长", v2state.sessions[v2sid].turn.activeMs, 1000);
check("step.ended 清理计时明细", v2state.sessions[v2sid].timing.m1, undefined);

v2r = applyV2Event(v2state, {
	id: "e8",
	created: 2900,
	type: "session.usage.updated",
	data: { sessionID: v2sid, cost: 1, tokens: { input: 10, output: 3000, reasoning: 500, cache: { read: 0, write: 0 } } },
});
check("usage.updated 写入权威累计", v2state.sessions[v2sid].usageTokens, 3500);

v2r = applyV2Event(v2state, {
	id: "e9",
	created: 3000,
	type: "session.execution.succeeded",
	data: { sessionID: v2sid },
});
check("execution.succeeded 进入 idle", v2state.sessions[v2sid].status, "idle");
const v2idle = buildReadout(v2state, v2sid, 9000, config);
check("V2 idle 后 TOTAL_TK 取 usage 权威值", fieldValue("TOTAL_TK", v2idle, config), "3.5k");
check("V2 idle 后 AVG_TPS 用本地追踪词元", fieldValue("AVG_TPS", v2idle, config), "320");
check("V2 idle 后 TOKEN 取本轮", fieldValue("TOKEN", v2idle, config), "320");
check("V2 idle 后 TTFT", fieldValue("TTFT", v2idle, config), "500ms");
check("V2 idle 后 DUR 冻结", fieldValue("DUR", v2idle, config), "2s");
check("V2 idle 后 STS Ready", fieldValue("STS", v2idle, config), "Ready");
check("V2 idle 后 active=false", v2idle.active, false);

// STEP 幂等与新一轮：重复 execution.started 不清轮，重复 step.ended 不重复计数

console.log("== V2 幂等与新一轮 ==");
v2r = applyV2Event(v2state, { id: "e1", created: 6000, type: "session.execution.started", data: { sessionID: v2sid } });
check("重复 execution.started 不改请求起点", v2state.sessions[v2sid].turn.requestStartAt, 500);
check("重复 execution.started 不清 TOKEN", v2state.sessions[v2sid].turn.tokens, 320);
v2r = applyV2Event(v2state, {
	id: "e10",
	created: 2500,
	type: "session.step.ended",
	data: { sessionID: v2sid, assistantMessageID: "m1", finish: "stop", tokens: { output: 300, reasoning: 20 } },
});
check("重复 step.ended 不重复计数", v2r.completed?.tokens, 0);
check("重复 step.ended 后 TOKEN 不变", v2state.sessions[v2sid].turn.tokens, 320);

v2r = applyV2Event(v2state, { id: "e11", created: 7000, type: "session.execution.started", data: { sessionID: v2sid } });
check("新一轮结算累计词元", v2state.sessions[v2sid].committed.tokens, 320);
check("新一轮重置本轮词元", v2state.sessions[v2sid].turn.tokens, 0);
check("新一轮锚定新起点", v2state.sessions[v2sid].turn.requestStartAt, 7000);
check("新一轮 TOTAL_TK 保留", fieldValue("TOTAL_TK", buildReadout(v2state, v2sid, 7100, config), config), "3.5k");

// STEP 状态机：retry.scheduled / session.status busy / status idle 冻结窗口 / session.idle

console.log("== V2 状态机 ==");
const v2s2 = freshState();
const s2 = "ses_v2_state";
applyV2Event(v2s2, { id: "s1", created: 0, type: "session.execution.started", data: { sessionID: s2 } });
applyV2Event(v2s2, {
	id: "s2",
	created: 100,
	type: "session.retry.scheduled",
	data: { sessionID: s2, assistantMessageID: "mr", attempt: 3 },
});
check("retry.scheduled 进入 retry", v2s2.sessions[s2].status, "retry");
check("retry.scheduled 记录次数", v2s2.sessions[s2].retryAttempt, 3);
check("retry 文案", fieldValue("STS", buildReadout(v2s2, s2, 200, config), config), "Retrying #3...");
applyV2Event(v2s2, { id: "s3", created: 300, type: "session.status", data: { sessionID: s2, status: { type: "busy" } } });
check("session.status busy 文案", fieldValue("STS", buildReadout(v2s2, s2, 400, config), config), "Waiting...");
applyV2Event(v2s2, {
	id: "s4",
	created: 500,
	type: "session.step.started",
	data: { sessionID: s2, assistantMessageID: "mr", started: 500 },
});
applyV2Event(v2s2, {
	id: "s5",
	created: 700,
	type: "session.text.delta",
	data: { sessionID: s2, assistantMessageID: "mr", delta: "hello" },
});
check("流式窗口已建立", v2s2.sessions[s2].live === undefined, false);
applyV2Event(v2s2, { id: "s6", created: 800, type: "session.status", data: { sessionID: s2, status: { type: "idle" } } });
check("session.status idle 冻结实时窗口", v2s2.sessions[s2].live, undefined);
check("session.status idle 文案", fieldValue("STS", buildReadout(v2s2, s2, 900, config), config), "Ready");
const v2s2b = freshState();
applyV2Event(v2s2b, { id: "s7", created: 0, type: "session.execution.started", data: { sessionID: "ses_v2_idle" } });
applyV2Event(v2s2b, { id: "s8", created: 10, type: "session.idle", data: { sessionID: "ses_v2_idle" } });
check("session.idle 兼容监听", v2s2b.sessions["ses_v2_idle"].status, "idle");

// STEP 错误路径：step.failed 有/无 tokens、execution.failed、execution.interrupted 的 shutdown 豁免

console.log("== V2 错误与中断 ==");
const v2e = freshState();
const se = "ses_v2_err";
applyV2Event(v2e, { id: "err1", created: 0, type: "session.execution.started", data: { sessionID: se } });
applyV2Event(v2e, {
	id: "err2",
	created: 10,
	type: "session.step.started",
	data: { sessionID: se, assistantMessageID: "me", started: 100 },
});
applyV2Event(v2e, { id: "err3", created: 200, type: "session.step.first-token", data: { sessionID: se, assistantMessageID: "me" } });
const v2fail = applyV2Event(v2e, {
	id: "err4",
	created: 600,
	type: "session.step.failed",
	data: { sessionID: se, assistantMessageID: "me", error: { type: "x", message: "boom" }, tokens: { output: 42, reasoning: 0 } },
});
check("step.failed 返回词元增量", v2fail.completed?.tokens, 42);
check("step.failed 结算词元", v2e.sessions[se].turn.tokens, 42);
check("step.failed 标记错误", v2e.sessions[se].errored, true);
v2r = applyV2Event(v2e, { id: "err5", created: 700, type: "session.execution.failed", data: { sessionID: se, error: { type: "x", message: "boom" } } });
const v2errout = buildReadout(v2e, se, 800, config);
check("execution.failed 后 STS Error", fieldValue("STS", v2errout, config), "Error");
check("step.failed 后 TOKEN 保留", fieldValue("TOKEN", v2errout, config), "42");
check("execution.failed 后 active=false", v2errout.active, false);

const v2e2 = freshState();
const se2 = "ses_v2_err2";
applyV2Event(v2e2, { id: "err6", created: 0, type: "session.execution.started", data: { sessionID: se2 } });
applyV2Event(v2e2, {
	id: "err7",
	created: 1,
	type: "session.step.started",
	data: { sessionID: se2, assistantMessageID: "me2", started: 0 },
});
const v2fail2 = applyV2Event(v2e2, {
	id: "err8",
	created: 100,
	type: "session.step.failed",
	data: { sessionID: se2, assistantMessageID: "me2", error: { type: "x", message: "boom" } },
});
check("step.failed 无 tokens 增量为 0", v2fail2.completed?.tokens, 0);
check("step.failed 无 tokens 仍标记错误", v2e2.sessions[se2].errored, true);
check("step.failed 无 tokens 结束原因 error", v2e2.sessions[se2].turn.lastFinish, "error");

const v2i = freshState();
const si = "ses_v2_int";
applyV2Event(v2i, { id: "int1", created: 0, type: "session.execution.started", data: { sessionID: si } });
const v2shutdown = applyV2Event(v2i, {
	id: "int2",
	created: 10,
	type: "session.execution.interrupted",
	data: { sessionID: si, reason: "shutdown" },
});
check("interrupted shutdown 不改指标", v2shutdown.refresh, "none");
check("interrupted shutdown 不标错误", v2i.sessions[si].errored, false);
const v2user = applyV2Event(v2i, {
	id: "int3",
	created: 20,
	type: "session.execution.interrupted",
	data: { sessionID: si, reason: "user" },
});
check("interrupted user 强刷", v2user.refresh, "force");
check("interrupted user 标记错误", v2i.sessions[si].errored, true);
check("interrupted user 后 active=false", buildReadout(v2i, si, 30, config).active, false);

// STEP usage.updated 可在没有 step.ended 时撑起 TOTAL_TK；delta 兜底 TTFT

console.log("== V2 兜底路径 ==");
const v2u = freshState();
applyV2Event(v2u, { id: "u1", created: 0, type: "session.execution.started", data: { sessionID: "ses_v2_usage" } });
applyV2Event(v2u, {
	id: "u2",
	created: 50,
	type: "session.usage.updated",
	data: { sessionID: "ses_v2_usage", cost: 0, tokens: { output: 1234, reasoning: 66 } },
});
check("usage.updated 兜底 TOTAL_TK", fieldValue("TOTAL_TK", buildReadout(v2u, "ses_v2_usage", 100, config), config), "1.3k");

const v2d = freshState();
applyV2Event(v2d, { id: "d1", created: 0, type: "session.execution.started", data: { sessionID: "ses_v2_delta" } });
applyV2Event(v2d, {
	id: "d2",
	created: 10,
	type: "session.step.started",
	data: { sessionID: "ses_v2_delta", assistantMessageID: "md", started: 0 },
});
applyV2Event(v2d, {
	id: "d3",
	created: 700,
	type: "session.text.delta",
	data: { sessionID: "ses_v2_delta", assistantMessageID: "md", delta: "hello" },
});
check("无 first-token 时 delta 兜底 TTFT", v2d.sessions["ses_v2_delta"].turn.ttftMs, 700);

// STEP 工具边界刷新强度、未知事件、缺失 sessionID 与 session.deleted

console.log("== V2 边界与释放 ==");
const v2b = freshState();
const sb = "ses_v2_bound";
applyV2Event(v2b, { id: "b1", created: 0, type: "session.execution.started", data: { sessionID: sb } });
applyV2Event(v2b, {
	id: "b2",
	created: 1,
	type: "session.step.started",
	data: { sessionID: sb, assistantMessageID: "mb", started: 0 },
});
check("tool.input.started 强刷", applyV2Event(v2b, {
	id: "b3",
	created: 2,
	type: "session.tool.input.started",
	data: { sessionID: sb, assistantMessageID: "mb", id: "t1", name: "shell" },
}).refresh, "force");
check("tool.progress 节流", applyV2Event(v2b, {
	id: "b4",
	created: 3,
	type: "session.tool.progress",
	data: { sessionID: sb, assistantMessageID: "mb", id: "t1", metadata: {} },
}).refresh, "throttle");
check("tool.called 缺消息 ID 忽略", applyV2Event(v2b, {
	id: "b5",
	created: 4,
	type: "session.tool.called",
	data: { sessionID: sb, id: "t1" },
}).refresh, "none");
check("未知事件忽略", applyV2Event(v2b, { created: 5, type: "unknown.event", data: { sessionID: sb } }).refresh, "none");
check("缺 sessionID 忽略", applyV2Event(v2b, {
	created: 6,
	type: "session.text.delta",
	data: { assistantMessageID: "mb", delta: "x" },
}).refresh, "none");
check("缺消息 ID 的 step.started 忽略", applyV2Event(v2b, {
	created: 7,
	type: "session.step.started",
	data: { sessionID: sb },
}).refresh, "none");
check("session.deleted 缺 ID 忽略", applyV2Event(v2b, { created: 8, type: "session.deleted", data: {} }).refresh, "none");

const v2del = applyV2Event(v2b, { id: "b6", created: 9, type: "session.deleted", data: { sessionID: sb } });
check("session.deleted 标记 deleted", v2del.deleted, true);
check("session.deleted 释放会话", v2b.sessions[sb], undefined);

// ===== ===== ===== ===== [结果汇总] ===== ===== ===== =====

// STEP 输出失败总数并以退出码报告

console.log(`\n共 ${failures} 项失败`);
process.exit(failures === 0 ? 0 : 1);
