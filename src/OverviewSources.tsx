import { useEffect, useRef, useState } from "react";
import { chapterName } from "../shared/learning.ts";
import type { Reader } from "./useReader.ts";
import type { Overview } from "./useOverview.ts";
import { Icon } from "./controls.tsx";

export function OverviewSources({ r, overview: o, onNavigate }: { r: Reader; overview: Overview; onNavigate: () => void }) {
  const [query, setQuery] = useState("");
  const all = useRef<HTMLInputElement>(null);
  const disabled = o.busy || o.building || o.loading;
  const ids = o.documents.map(d => d.id);
  const visible = o.documents.filter(d => `${chapterName(o.course, d)} ${d.name}`.toLowerCase().includes(query.trim().toLowerCase()));
  useEffect(() => { if (all.current) all.current.indeterminate = o.selected.length > 0 && o.selected.length < ids.length; }, [o.selected.length, ids.length]);
  useEffect(() => setQuery(""), [o.course?.id]);
  const manage = () => { r.setWorkspaceView("materials"); onNavigate(); };
  return <section className="overview-sources" aria-label="课程来源">
    <div className="overview-sources-heading"><h2>课件来源</h2><span>{o.selected.length} / {ids.length}</span></div>
    <div className="overview-source-search"><Icon name="search" size={15} /><input aria-label="搜索课件来源" placeholder="搜索课件…" value={query} onChange={e => setQuery(e.target.value)} />{query && <button aria-label="清除课件搜索" onClick={() => setQuery("")}><Icon name="close" size={14} /></button>}</div>
    <div className="overview-source-selection">
      <label><input ref={all} type="checkbox" aria-label="选择全部课件" checked={!!ids.length && o.selected.length === ids.length} disabled={disabled || !ids.length} onChange={e => o.select(e.target.checked ? ids : [])} /><span>全部课件</span></label>
      <details className="popover"><summary aria-label="课件选择操作"><Icon name="more" size={18} /></summary><div className="popover-panel">
        <button disabled={disabled || !ids.length} onClick={e => { o.select(ids.filter(id => !o.selected.includes(id))); e.currentTarget.closest("details")?.removeAttribute("open"); }}>反选课件</button>
        <button disabled={disabled || !o.selected.length} onClick={e => { o.select([]); e.currentTarget.closest("details")?.removeAttribute("open"); }}>取消全部选择</button>
      </div></details>
    </div>
    <div className="overview-source-list">{visible.map(doc => {
      const name = chapterName(o.course, doc), checked = o.selected.includes(doc.id);
      return <div className="overview-source-row" data-selected={checked} key={doc.id}>
        <label className="overview-source-check"><input type="checkbox" aria-label={`选择 ${name}`} checked={checked} disabled={disabled} onChange={e => o.select(e.target.checked ? [...o.selected, doc.id] : o.selected.filter(id => id !== doc.id))} /></label>
        <button className="overview-source-open" title={`阅读 ${doc.name}`} aria-label={`阅读 ${name}`} onClick={() => { r.openDocument(doc.id); r.setWorkspaceView("reading"); onNavigate(); }}>
          <span><strong>{name}</strong><small>{doc.pages} 页{doc.indexStatus === "indexing" ? " · 准备中" : ""}</small></span><Icon name="right" size={14} />
        </button>
      </div>;
    })}{!visible.length && <p className="overview-source-empty">{ids.length ? "没有匹配的课件" : "添加课件后，在这里选择导读来源。"}</p>}</div>
    {o.building && <p className="overview-source-hint">生成期间暂不能更改来源</p>}
    <button className="overview-manage-sources" onClick={manage}><Icon name={ids.length ? "slides" : "plus"} size={16} />{ids.length ? "管理资料" : "添加课件"}</button>
  </section>;
}
