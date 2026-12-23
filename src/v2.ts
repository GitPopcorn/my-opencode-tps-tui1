/**
 * V2 事件到指标引擎的适配层
 * </br>把 OpenCode V2 公开事件流 (session.execution.* / session.step.* / session.text.* /
 * session.reasoning.* / session.tool.* / session.usage.* / session.status) 折算成
 * <code>src/metrics.ts</code> 的 note* 调用，保持与 V1 相同的读数口径。
 * </br>V1 → V2 关键映射：
 * <ul>
 *     <li>user 消息锚定 → session.execution.started 的 created 时间</li>
 *     <li>assistant 消息开始 → session.step.started 的 started 时间</li>
 *     <li>首字时延锚点 → session.step.first-token 的 created 时间 (delta 兜底)</li>
 *     <li>流式增量 → session.text.delta / session.reasoning.delta 的 data.delta 字节数</li>
 *     <li>工具边界 → session.tool.input.started / called / progress / success / failed</li>
 *     <li>消息完成 → session.step.ended 的 tokens / finish，失败走 session.step.failed</li>
 *     <li>会话状态 → session.status / session.idle / session.retry.scheduled</li>
 *     <li>会话释放 → session.deleted</li>
 * </ul>
 * </br>WARN 本文件只做纯字段适配，不注册任何宿主 API，也不做 duck-type 猜测：
 * 事件字段以 V2 类型声明为准 (阶段 0 未在 2.5.1 二进制逐项实测的项按方案记为假设)。
 * @author DeepSeek-V4.1-Flash
 * @date 2026-12-23
 * @note note
 */

import {
	forgetSession,
	noteAssistantFinished,
	noteAssistantStarted,
	noteError,
	noteFirstToken,
	noteIdle,
	noteStatus,
	noteTextDelta,
	noteToolBoundary,
	noteUsage,
	noteUserMessage,
	type MetricsState,
} from "./metrics.js";

// ===== ===== ===== ===== [常量与类型] ===== ===== ===== =====

/** VAR V2 状态事件的 status 字段 */
export type V2EventStatus = {
	type?: string;
	attempt?: number;
	[key: string]: unknown;
};

/** VAR V2 TokenUsageInfo 的最小字段集 */
export type V2EventTokens = {
	input?: number;
	output?: number;
	reasoning?: number;
	cache?: unknown;
	[key: string]: unknown;
};

/** VAR V2 事件 data 字段的最小字段集 */
export type V2EventData = {
	sessionID?: string;
	assistantMessageID?: string;
	status?: V2EventStatus;
	delta?: string;
	started?: number;
	finish?: string;
	tokens?: V2EventTokens;
	reason?: string;
	attempt?: number;
	[key: string]: unknown;
};

/** VAR V2 事件的最小形态：type 与 data 为公共字段，created 为毫秒时间戳 */
export type V2Event = {
	id?: string;
	created?: number;
	type: string;
	data?: V2EventData;
};

/** VAR 刷新强度：force=全字段强刷，throttle=只刷到期档位，none=无变化 */
export type V2Refresh = "force" | "throttle" | "none";

/** VAR 一次事件适配的结果，供 TUI 接线层执行副作用 */
export type V2EventResult = {
	sessionID?: string;
	refresh: V2Refresh;
	/** VAR 会话被删除：调用方需先广播一次再清理悬挂登记 */
	deleted?: boolean;
	/** VAR 完成消息产出的权威词元增量，供 toastOnComplete 判定 */
	completed?: {
		sessionID: string;
		tokens: number;
	};
};

/** CONST 需要订阅的 V2 事件类型清单，与 applyV2Event 的分支一一对应 */
export const V2_EVENT_TYPES = [
	"session.execution.started",
	"session.execution.succeeded",
	"session.execution.failed",
	"session.execution.interrupted",
	"session.status",
	"session.idle",
	"session.retry.scheduled",
	"session.step.started",
	"session.step.first-token",
	"session.step.ended",
	"session.step.failed",
	"session.text.delta",
	"session.reasoning.delta",
	"session.tool.input.started",
	"session.tool.called",
	"session.tool.progress",
	"session.tool.success",
	"session.tool.failed",
	"session.usage.updated",
	"session.deleted",
] as const;

/** CONST UTF-8 编码器：增量字节统计复用同一实例 */
const ENCODER = new TextEncoder();

// ===== ===== ===== ===== [内部方法] ===== ===== ===== =====

/**
 * 取事件观测时间：优先事件自带的 created，缺失时回落本地当前时间
 * @param {V2Event} event V2 事件
 * @return {number} at 毫秒时间戳
 * @author DeepSeek-V4.1-Flash
 * @date 2026-12-23
 * @note note
 */
function eventAt(event: V2Event): number {
	const created = event.created;
	// BRANCH created 非法时用本地时间兜底
	if (! (typeof created === "number") || ! Number.isFinite(created)) return Date.now();
	return created;
	
}

/**
 * 取事件所属会话 ID
 * @param {V2Event} event V2 事件
 * @return {string | undefined} sessionID 会话 ID，缺失或为空串时为 undefined
 * @author DeepSeek-V4.1-Flash
 * @date 2026-12-23
 * @note note
 */
function sessionIDOf(event: V2Event): string | undefined {
	const id = event.data === undefined ? undefined : event.data.sessionID;
	// BRANCH 非字符串或空串一律视为缺失
	if (! (typeof id === "string") || id.length === 0) return undefined;
	return id;
	
}

/**
 * 取事件所属 assistant 消息 ID
 * @param {V2Event} event V2 事件
 * @return {string | undefined} messageID 消息 ID，缺失或为空串时为 undefined
 * @author DeepSeek-V4.1-Flash
 * @date 2026-12-23
 * @note note
 */
function messageIDOf(event: V2Event): string | undefined {
	const id = event.data === undefined ? undefined : event.data.assistantMessageID;
	// BRANCH 非字符串或空串一律视为缺失
	if (! (typeof id === "string") || id.length === 0) return undefined;
	return id;
	
}

/**
 * 读取可选的数值字段
 * @param {unknown} raw 待检索的原始值
 * @param {number} fallback 非法或缺失时的回落值
 * @return {number} value 合法数值或回落值
 * @author DeepSeek-V4.1-Flash
 * @date 2026-12-23
 * @note note
 */
function numberOr(raw: unknown, fallback: number): number {
	// BRANCH 非有限数字回落默认值
	if (! (typeof raw === "number") || ! Number.isFinite(raw)) return fallback;
	return raw;
	
}

// ===== ===== ===== ===== [导出方法] ===== ===== ===== =====

/**
 * 把一个 V2 事件折算成指标状态更新与刷新强度
 * </br>不执行渲染、悬浮、存储或清理：调用方根据返回的 refresh / deleted / completed
 * 决定全量刷新、节流刷新、toast 与悬挂登记回收。
 * @param {MetricsState} state 指标状态容器
 * @param {V2Event} event V2 原始事件
 * @return {V2EventResult} result 适配结果
 * @author DeepSeek-V4.1-Flash
 * @date 2026-12-23
 * @note note
 */
export function applyV2Event(state: MetricsState, event: V2Event): V2EventResult {
	const data: V2EventData = event.data ?? {};
	const sessionID = sessionIDOf(event);
	const at = eventAt(event);
	
	// STEP 会话删除单独处理：只有会话 ID 存在时才释放状态
	if (event.type === "session.deleted") {
		// BRANCH 缺会话 ID 直接忽略
		if (sessionID === undefined) return { refresh: "none" };
		forgetSession(state, sessionID);
		return { sessionID, refresh: "force", deleted: true };
		
	}
	
	// BRANCH 其余事件都按会话 ID 归档，缺失即忽略
	if (sessionID === undefined) return { refresh: "none" };
	
	// STEP 按事件类型分派到对应 metrics note* 函数
	switch (event.type) {
		// PART 执行生命周期：开始 = user 锚定 + 忙，结束 = 空闲/错误结算
		case "session.execution.started": {
			noteUserMessage(state, sessionID, at, event.id);
			noteStatus(state, sessionID, { type: "busy" });
			return { sessionID, refresh: "force" };
		}
		case "session.execution.succeeded": {
			noteIdle(state, sessionID);
			return { sessionID, refresh: "force" };
		}
		case "session.execution.failed": {
			noteError(state, sessionID);
			noteIdle(state, sessionID);
			return { sessionID, refresh: "force" };
		}
		case "session.execution.interrupted": {
			// NOTE shutdown 保留执行声明供重启续跑，不当作失败；其余中断按错误结算
			if (data.reason === "shutdown") return { sessionID, refresh: "none" };
			noteError(state, sessionID);
			noteIdle(state, sessionID);
			return { sessionID, refresh: "force" };
		}
		
		// PART 会话状态：session.status 的 idle 同时冻结实时窗口 (等价 V1 session.idle)
		case "session.status": {
			const status = data.status ?? {};
			const type = typeof status.type === "string" ? status.type : "";
			const attempt = typeof status.attempt === "number" ? status.attempt : undefined;
			noteStatus(state, sessionID, { type, attempt });
			if (type === "idle") noteIdle(state, sessionID);
			return { sessionID, refresh: "force" };
		}
		case "session.idle": {
			noteIdle(state, sessionID);
			return { sessionID, refresh: "force" };
		}
		case "session.retry.scheduled": {
			noteStatus(state, sessionID, {
				type: "retry",
				attempt: typeof data.attempt === "number" ? data.attempt : undefined,
			});
			return { sessionID, refresh: "force" };
		}
		
		// PART 步骤开始：等价 V1 assistant 消息开始，同时表示本轮进入忙态
		case "session.step.started": {
			const messageID = messageIDOf(event);
			if (messageID === undefined) return { refresh: "none" };
			const started = numberOr(data.started, at);
			noteAssistantStarted(state, sessionID, messageID, started);
			noteStatus(state, sessionID, { type: "busy" });
			return { sessionID, refresh: "force" };
		}
		
		// PART 首字锚点：显式 first-token 事件优先于 delta 兜底
		case "session.step.first-token": {
			const messageID = messageIDOf(event);
			if (messageID === undefined) return { refresh: "none" };
			noteFirstToken(state, sessionID, messageID, at);
			return { sessionID, refresh: "throttle" };
		}
		
		// PART 流式增量：正文与思考都按 UTF-8 字节数计入实时窗口
		case "session.text.delta":
		case "session.reasoning.delta": {
			const messageID = messageIDOf(event);
			if (messageID === undefined) return { refresh: "none" };
			const delta = typeof data.delta === "string" ? data.delta : "";
			const bytes = ENCODER.encode(delta).length;
			noteTextDelta(state, sessionID, messageID, at, bytes);
			return { sessionID, refresh: "throttle" };
		}
		
		// PART 工具边界：丢弃实时窗口并记录收尾时间，progress 走节流刷新
		case "session.tool.input.started":
		case "session.tool.called":
		case "session.tool.success":
		case "session.tool.failed": {
			const messageID = messageIDOf(event);
			if (messageID === undefined) return { refresh: "none" };
			noteToolBoundary(state, sessionID, messageID, at);
			return { sessionID, refresh: "force" };
		}
		case "session.tool.progress": {
			const messageID = messageIDOf(event);
			if (messageID === undefined) return { refresh: "none" };
			noteToolBoundary(state, sessionID, messageID, at);
			return { sessionID, refresh: "throttle" };
		}
		
		// PART 步骤完成：权威词元与结束原因结算，返回增量供 toast 判定
		case "session.step.ended": {
			const messageID = messageIDOf(event);
			if (messageID === undefined) return { refresh: "none" };
			const tokens = data.tokens ?? {};
			const tokensTotal = noteAssistantFinished(state, sessionID, messageID, {
				completedAt: at,
				outputTokens: numberOr(tokens.output, 0),
				reasoningTokens: numberOr(tokens.reasoning, 0),
				finish: typeof data.finish === "string" ? data.finish : undefined,
				errored: false,
			});
			return { sessionID, refresh: "force", completed: { sessionID, tokens: tokensTotal } };
		}
		
		// PART 步骤失败：按错误结算；tokens 可选，缺失时按 0 词元结算
		case "session.step.failed": {
			const messageID = messageIDOf(event);
			if (messageID === undefined) return { refresh: "none" };
			const tokens = data.tokens;
			const hasTokens = (typeof tokens === "object") && (! (tokens === null));
			const tokensTotal = noteAssistantFinished(state, sessionID, messageID, {
				completedAt: at,
				outputTokens: hasTokens ? numberOr(tokens.output, 0) : 0,
				reasoningTokens: hasTokens ? numberOr(tokens.reasoning, 0) : 0,
				finish: typeof data.finish === "string" ? data.finish : "error",
				errored: true,
			});
			noteError(state, sessionID);
			return { sessionID, refresh: "force", completed: { sessionID, tokens: tokensTotal } };
		}
		
		// PART 会话累计用量：TOTAL_TK 展示口径的权威来源
		case "session.usage.updated": {
			const tokens = data.tokens;
			if ((typeof tokens === "object") && (! (tokens === null))) noteUsage(state, sessionID, tokens);
			return { sessionID, refresh: "force" };
		}
		default:
			return { sessionID, refresh: "none" };
		
	}
	
}
