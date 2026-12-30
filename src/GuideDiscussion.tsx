import { useEffect, useLayoutEffect, useRef, useState, memo, type RefObject } from "react";
import type { Reader } from "./useReader.ts";
import type { Overview } from "./useOverview.ts";
import type { GuideChat } from "./useGuideChat.ts";
import { maxReviewLimit } from "../shared/guide.ts";
import { guideStyles, type GuideStyle } from "../shared/guide-view.ts";
import { effortLabel, modelEfforts } from "../shared/ai.ts";
import { aiErrorMessage } from "../shared/ai-errors.ts";
import type { KnowledgeRevision, Turn } from "../shared/types.ts";
import { BufferedTextarea } from "./BufferedInput.tsx";
import { ModelSelect } from "./AIControls.tsx";
import { Icon } from "./controls.tsx";
import { GuideText, useLocation, jumpTo } from "./GuideText.tsx";
import { TurnStatus } from "./chat/TurnStatus.tsx";

export type GuideProps = { r: Reader; o: Overview; chat: GuideChat };
export function GuideModelControls({ r, o }: Pick<GuideProps, "r" | "o">) {
  const efforts = modelEfforts(o.model);
  return (
    <div className="guide-models" role="group" aria-label="模型设置">
      <ModelSelect models={r.models} value={o.settings} ai={r.ai} onChange={o.changeSettings} />
      <label className="guide-effort">
        思考强度
        <select
          aria-label="思考强度"
          disabled={!efforts.length}
          value={o.settings.reasoningEffort || ""}
          onChange={(e) => o.changeSettings({ reasoningEffort: e.target.value })}
        >
          {!efforts.length && <option value="">默认</option>}
          {efforts.map((v) => (
            <option key={v} value={v}>{effortLabel(v)}</option>
          ))}
        </select>
      </label>
      <label className="guide-web" title={o.settings.webSearch ? "允许联网补充资料" : "仅使用所选资料"}>
        <input
          type="checkbox"
          checked={!!o.settings.webSearch}
          onChange={(e) => o.changeSettings({ webSearch: e.target.checked })}
        />
        联网
      </label>
    </div>
  );
}

export function GuideInput({
  r,
  o,
  chat: c,
  input,
  onSent,
}: { input: RefObject<HTMLTextAreaElement | null>; onSent: () => void } & GuideProps) {
  const { draft, generateMode: gen } = c;
  const need = !o.model || (o.settings.connectionId === "codex" && !r.auth.authenticated);
  const [scopeOpen, setScopeOpen] = useState(false);
  const lastRequest = o.task?.guide?.learnerRequest || o.current?.guide?.learnerRequest;
  useEffect(() => {
    setScopeOpen(false);
  }, [gen, c.conversationId]);
  const invalid = draft.scope?.some((id) => !o.selected.includes(id));
  const blocked =
    c.busy ||
    (!gen && c.loading) ||
    o.busy ||
    need ||
    !o.selected.length ||
    (gen ? !o.readyToGenerate : !!c.active || !draft.text.trim() || !!invalid || draft.scope?.length === 0);
  useLayoutEffect(() => {
    const el = input.current;
    if (el) {
      el.style.height = "auto";
      el.style.height = Math.min(el.scrollHeight, 150) + "px";
    }
  }, [draft.text, c.draftKey]);
  return (
    <form
      className={gen ? "guide-composer guide-setup" : "guide-composer"}
      onSubmit={(e) => {
        e.preventDefault();
        if (!blocked) {
          setScopeOpen(false);
          onSent();
          void c.send();
        }
      }}
    >
      {need && (
        <button
          type="button"
          className="guide-connect"
          onClick={() => window.dispatchEvent(new CustomEvent("pointer:connect"))}
        >
          连接模型后即可{gen ? "生成总览" : "提问"}
        </button>
      )}
      {c.error && (
        <p className="guide-error" role="alert">
          {aiErrorMessage(c.error)}
        </p>
      )}
      {invalid && <p className="guide-error">所选资料已有变化，请重新选择本次提问范围。</p>}
      {gen && (
        <div className="guide-options">
          <label>
            学习目标
            <select aria-label="学习预设" value={o.preset.id} onChange={(e) => o.choosePreset(e.target.value)}>
              {o.presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent("pointer:connect", { detail: "guide-presets" }))}
          >
            管理预设
          </button>
        </div>
      )}
      {gen && (
        <div className="guide-request-heading">
          <label htmlFor="guide-requirements">生成要求 <span>选填</span></label>
          {lastRequest && !draft.text && (
            <button
              type="button"
              title={lastRequest}
              onClick={() => {
                c.change({ text: lastRequest });
                input.current?.focus();
              }}
            >
              沿用上次要求
            </button>
          )}
        </div>
      )}
      {scopeOpen && !gen && (
        <div className="guide-scope">
          <div>
            <b>仅限这次提问</b>
            <button type="button" onClick={() => c.change({ scope: undefined })}>
              全部
            </button>
            <button type="button" onClick={() => c.change({ scope: [] })}>
              清空
            </button>
          </div>
          {o.documents
            .filter((doc) => o.selected.includes(doc.id))
            .map((doc) => (
              <label key={doc.id}>
                <input
                  type="checkbox"
                  checked={(draft.scope || o.selected).includes(doc.id)}
                  onChange={(e) => {
                    const ids = draft.scope || o.selected;
                    const next = e.target.checked ? [...ids, doc.id] : ids.filter((x) => x !== doc.id);
                    c.change({ scope: next.length === o.selected.length ? undefined : next });
                  }}
                />
                {doc.name}
              </label>
            ))}
        </div>
      )}
      {draft.quote && (
        <div className="guide-quote">
          <span title={draft.quote}>{draft.quote}</span>
          <button type="button" aria-label="移除引用" onClick={() => c.change({ quote: undefined })}>
            ×
          </button>
        </div>
      )}
      <BufferedTextarea
        key={c.draftKey}
        ref={input}
        id={gen ? "guide-requirements" : undefined}
        rows={gen ? 5 : 1}
        aria-label={gen ? "总览补充要求" : "总览对话输入"}
        placeholder={
          gen
            ? "例如，我有两天时间复习。请先梳理章节之间的联系，再标出最值得精读的课件和页码。"
            : draft.quote
              ? "想了解这段话的哪一点？"
              : "提问，或告诉我想怎样修改总览…"
        }
        value={draft.text}
        onChange={(e) => c.change({ text: e.target.value })}
        onInput={(e) => {
          const el = e.currentTarget;
          el.style.height = "auto";
          el.style.height = Math.min(el.scrollHeight, 150) + "px";
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && (!gen || e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            e.currentTarget.form?.requestSubmit();
          }
        }}
      />
      <GuideModelControls r={r} o={o} />
      {gen && (
        <div className="guide-review-setting">
          <label>
            审稿上限
            <select
              aria-label="审稿轮数"
              aria-describedby="guide-review-help"
              value={o.reviewLimit}
              onChange={(e) => o.changeReviewLimit(Number(e.target.value))}
            >
              {Array.from({ length: maxReviewLimit + 1 }, (_, n) => (
                <option key={n} value={n}>{n ? `${n} 轮` : "关闭"}</option>
              ))}
            </select>
          </label>
          <span id="guide-review-help">
            {o.reviewLimit === 0 ? "生成后仅在本地检查引用。"
              : o.reviewLimit === 1 ? "通读全文，直接修正有问题的段落。"
              : "首轮通读，后续只复核改动。通过即结束。"}
          </span>
        </div>
      )}
      <div className="guide-actions">
        {gen && <span>Ctrl + Enter 生成</span>}
        {!gen && (
          <>
            <select
              aria-label="回答方式"
              value={c.style}
              onChange={(e) => c.chooseStyle(e.target.value as GuideStyle)}
            >
              {Object.entries(guideStyles).map(([key, v]) => (
                <option key={key} value={key}>
                  {v}
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-expanded={scopeOpen}
              onClick={() => setScopeOpen(!scopeOpen)}
            >
              {draft.scope ? draft.scope.length + " 份资料" : "全部资料"}
            </button>
          </>
        )}
        {!gen && c.active ? (
          <button type="button" className="primary" disabled={c.busy} onClick={() => void c.stop()}>
            <Icon name="stop" size={14} />
            停止
          </button>
        ) : (
          <button type="submit" className="primary" disabled={blocked}>
            {gen ? (o.current ? "生成新稿" : "生成总览") : "发送"}
            <Icon name="send" size={14} />
          </button>
        )}
      </div>
    </form>
  );
}
type MessageProps = {
  turn: Turn;
  revision?: KnowledgeRevision;
  r: Reader;
  busy: boolean;
  star: boolean;
  act: (name: string, t: Turn) => void;
  attach: (text: string) => void;
};
const Message = memo(
  function Message({ turn: t, revision: v, r, busy, star, act, attach }: MessageProps) {
    const generated = v && (t.id === v.requestTurnId || v.summary === t.answer);
    const [copied, setCopied] = useState(false);
    if (generated)
      return (
        <button className="guide-snapshot" data-anchor={"guide-" + t.id + "-0"} onClick={() => act("version", t)}>
          <Icon name="file" size={15} />
          {v.id === r.course?.knowledgeRevisionId
            ? "当前总览"
            : v.publication === "draft"
              ? "总览草稿"
              : "历史总览"}{" "}
          · {v.guide?.preset.name} <Icon name="right" size={14} />
        </button>
      );
    return (
      <article className="guide-chat-turn" id={"guide-message-" + t.id}>
        <div className="guide-user-message" data-anchor={"question-" + t.id}>
          <div>
            {t.snapshot.guideQuote && <blockquote>{t.snapshot.guideQuote}</blockquote>}
            {t.question}
          </div>
        </div>
        <div className="guide-question-actions">
          {t.snapshot.guideScope && <small>仅用 {t.snapshot.guideScope.length} 份资料</small>}
          <button disabled={busy} title="编辑问题并另开分支" onClick={() => act("edit", t)}>
            <Icon name="edit" size={14} />
            编辑
          </button>
        </div>
        {t.answer && <GuideText id={"guide-" + t.id} turn={t} reader={r} attach={attach} />}
        {v && (
          <button className="guide-snapshot" onClick={() => act("version", t)}>
            查看修改 · {v.qualityIssues?.length ? "待修订" : "对照当前稿"} <Icon name="right" size={14} />
          </button>
        )}
        <TurnStatus turn={t} />
        {t.error && <p className="guide-error">{aiErrorMessage(t.error)}</p>}
        <div className="guide-reply-actions">
          {t.answer && (
            <>
              <button
                onClick={() =>
                  void navigator.clipboard
                    .writeText(t.answer)
                    .then(() => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1500);
                    })
                    .catch(() => act("copyError", t))
                }
              >
                <Icon name="copy" size={14} />
                {copied ? "已复制" : "复制"}
              </button>
              <button aria-pressed={star} onClick={() => act("star", t)}>
                <Icon name="pin" size={14} />
                {star ? "已收藏" : "收藏"}
              </button>
              {t.state === "completed" && <button onClick={() => act("note", t)}>存为笔记</button>}
            </>
          )}
          {t.state === "completed" && (
            <button disabled={busy} onClick={() => act("after", t)}>
              <Icon name="branch" size={14} />
              另开分支
            </button>
          )}
          {t.state === "paused" ? (
            <button disabled={busy} onClick={() => act("resume", t)}>
              继续
            </button>
          ) : (
            ["completed", "failed", "stopped", "unknown"].includes(t.state) && (
              <button disabled={busy} onClick={() => act("retry", t)}>
                {t.state === "completed" ? "重新回答" : "在新分支重试"}
              </button>
            )
          )}
        </div>
      </article>
    );
  },
  (a, b) =>
    a.turn === b.turn &&
    a.revision === b.revision &&
    a.busy === b.busy &&
    a.star === b.star &&
    a.r.pointerMode === b.r.pointerMode &&
    a.r.course === b.r.course,
);

export function Dialogue({
  r,
  o,
  chat: c,
  input,
  stars,
  act,
  attach,
  locate,
  visible,
}: GuideProps & {
  input: RefObject<HTMLTextAreaElement | null>;
  stars: string[];
  act: MessageProps["act"];
  attach: MessageProps["attach"];
  locate?: { anchor: string; query: string };
  visible: boolean;
}) {
  const name = "chat:" + c.conversationId;
  const root = useLocation(name, visible && !c.loading);
  const content = useRef<HTMLDivElement>(null),
    follow = useRef(false),
    [away, setAway] = useState(false);
  const callback = useRef({ act, attach });
  callback.current = { act, attach };
  const stable = useRef({
    act: (op: string, t: Turn) => callback.current.act(op, t),
    attach: (text: string) => callback.current.attach(text),
  });
  const end = () => {
    const el = root.current;
    if (el) {
      follow.current = true;
      el.scrollTop = el.scrollHeight;
      setAway(false);
    }
  };
  useLayoutEffect(() => {
    if (c.loading || !visible) return;
    follow.current = false;
    if (!localStorage.getItem("guide-location:" + name)) end();
    else if (root.current)
      setAway(root.current.scrollHeight - root.current.scrollTop - root.current.clientHeight >= 35);
    const observer = new ResizeObserver(() => {
      if (follow.current && root.current?.clientHeight) end();
    });
    if (content.current) observer.observe(content.current);
    return () => observer.disconnect();
  }, [name, c.loading, visible]);
  useLayoutEffect(() => {
    if (locate && root.current && !c.loading && visible) {
      follow.current = false;
      jumpTo(root.current, locate.anchor, 0, locate.query);
    }
  }, [locate, c.loading]);
  const last = c.turns.at(-1);
  return (
    <>
      <div
        className="guide-dialogue guide-scroll"
        ref={root}
        aria-label="总览对话记录"
        onWheel={(e) => {
          if (e.deltaY < 0) follow.current = false;
        }}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (!visible || !el.clientHeight) return;
          const near = el.scrollHeight - el.scrollTop - el.clientHeight < 35;
          follow.current = near;
          setAway(!near);
        }}
      >
        <div ref={content}>
          {c.loading ? (
            <p role="status">读取对话中…</p>
          ) : (
            c.turns.map((t) => (
              <Message
                key={t.id}
                r={r}
                turn={t}
                revision={t.guideRevisionId ? o.revisions.find((k) => k.id === t.guideRevisionId) : undefined}
                busy={c.busy}
                star={stars.includes(t.id)}
                {...stable.current}
              />
            ))
          )}
          {!c.loading && (!last || (c.turns.length === 1 && last.guideRevisionId)) && (
            <div className="guide-intro">
              <Icon name="chat" size={22} />
              <h3>{c.conversation?.branchTurnId ? "从这里继续讨论" : "从总览开始提问"}</h3>
              <p>
                {c.conversation?.branchTurnId
                  ? "已继承分支起点之前的讨论。"
                  : "可以直接提问，或选中正文中的一段话引用到这里。"}
              </p>
            </div>
          )}
        </div>
      </div>
      {away && (
        <button className="guide-latest" onClick={end}>
          <Icon name="down" size={14} />
          回到最新
        </button>
      )}
      {c.connectionLost && <small role="status">连接中断，正在重连…</small>}
      <GuideInput r={r} o={o} chat={c} input={input} onSent={end} />
    </>
  );
}
