/** Classify before translating: a localized message must not change retry decisions. */
export function aiFailure(error: unknown): { retryable: boolean; message: string } {
  const detail = error instanceof Error ? error.message : String(error || "");
  const text = detail.replace(/^(?:Error:\s*)+/i, "").trim();
  if (/自动重试 \d+ 次后仍未恢复/.test(text)) return { retryable: false, message: text };
  if (/insufficient_quota|usage.?limit|quota.{0,20}(exceeded|exhausted)|额度(不足|耗尽)|用量.{0,10}(上限|限额)/i.test(text))
    return { retryable: false, message: "模型使用额度不足，请检查账户额度后继续。" };
  if (/HTTP\s*(401|403)\b|unauthorized|forbidden|invalid.?api.?key|authentication|permission denied/i.test(text))
    return { retryable: false, message: "模型身份验证或访问权限失败，请检查登录状态和连接设置。" };
  if (/context.{0,20}(length|window|limit)|too many tokens|input.{0,20}(large|long)|HTTP\s*413/i.test(text))
    return { retryable: false, message: "本批资料超出模型上下文容量，请缩小范围或选择更大上下文的模型。" };
  if (/workspace routing discovery timed out/i.test(text))
    return { retryable: true, message: "Codex 建立分析会话超时。" };
  if (/仍在模型端处理|上次阅读结果尚未确认/.test(text))
    return { retryable: true, message: text };
  if (/timed?\s*out|timeout|ETIMEDOUT|超时|生成等待超过/i.test(text))
    return { retryable: true, message: "模型响应超时。" };
  if (/HTTP\s*429\b|too many requests|rate.?limit|请求限流|请求过于频繁/i.test(text))
    return { retryable: true, message: "模型服务请求过于频繁，请稍后继续。" };
  if (/HTTP\s*(408|500|502|503|504)\b|\b(500|502|503|504)\b.{0,30}(error|unavailable)|overloaded|server.?error|service unavailable|服务器繁忙/i.test(text))
    return { retryable: true, message: "模型服务暂时不可用。" };
  if (/ECONNRESET|ECONNREFUSED|EAI_AGAIN|EPIPE|fetch failed|network error|connection.{0,20}(lost|closed|reset|failed)|stream.{0,30}(disconnect|closed)|连接(失败|已断开)|响应流提前断开|模型服务中断了生成/i.test(text))
    return { retryable: true, message: "模型连接暂时中断。" };
  return { retryable: false, message: /[\u3400-\u9fff]/.test(text) ? text : "模型请求失败，请检查连接与模型设置后继续。" };
}

export const aiErrorMessage = (error: unknown) => aiFailure(error).message;

export interface AIRetryStatus {
  attempt: number;
  maxRetries: number | null;
  nextRetryAt: string;
  message: string;
}
