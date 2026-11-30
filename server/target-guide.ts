import { ExecutionBudget, AILimitReached } from "../shared/ai-policy.ts";
import { modelPolicy } from "./ai-policy.ts";
import { createHash } from "node:crypto";
import type { AISettings, Course, KnowledgeReadSession, KnowledgeRevision, Source } from "../shared/types.ts";
import { guideStages, TARGET_GUIDE_VERSION, type GuideTask, type GuideCoverage, type GuideQuestion } from "../shared/guide.ts";
import { materialPurposes, type MaterialPurpose } from "../shared/materials.ts";
import type { Store } from "./store.ts";
import type { KnowledgeEngine, KnowledgeEngineFactory } from "./knowledge-runtime.ts";
import { oversized } from "./knowledge-runtime.ts";
import { checkpoint, createReadingSession, sameSources } from "./knowledge-sessions.ts";
import { documentEvidence, evidenceBatches, evidencePacket } from "./guidance-evidence.ts";
import { materialIndex, type MaterialIndex } from "./material-index.ts";
import { confirmMaterialPurpose, materialSnapshots, sameMaterialNotes } from "./material-context.ts";
import { citedSources } from "../shared/chat.ts";
import { aiErrorMessage } from "../shared/ai-errors.ts";
import { retryAI, type RetryOptions } from "./ai-retry.ts";
import { QUESTION_EVIDENCE_VERSION, questionExtraction, parseQuestions, mergeQuestions, questionStatistics, questionIndex, parseGuideReview, guideCitationIssues } from "./guide-quality.ts";

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function normalizeGuideLinks(answer: string, sources: Map<string, Source>) {
  return answer.replace(/\[([^\]]*)\]\(([^\s)]+)\)/g, (original, label, link) => {
    const id = link.replace(/^source:/, "");
    if (sources.has(id)) return `[${label}](source:${id})`;
    return /^(?:source:|knowledge-|course-)/.test(link) ? `${label}（来源未确认）` : original;
  });
}
interface EvidenceCache { id: string; sessionId: string; documentId: string; answer: string; sources: Source[]; questions?: GuideQuestion[]; questionVersion?: string }
interface PlanEntry { documentId: string; purpose?: MaterialPurpose; reason?: string; focus?: string; pages?: number[] }
export function parseGuidePlan(text: string, documents: { id: string; pages: number }[]): PlanEntry[] {
  const json = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  if (!Array.isArray(json.documents)) throw Error("阅读计划缺少资料清单");
  return documents.map(doc => {
    const entry = json.documents.find((e: any) => e.documentId === doc.id);
    if (!entry) throw Error("阅读计划未覆盖全部资料");
    return { documentId: doc.id, purpose: materialPurposes.includes(entry.purpose) ? entry.purpose : undefined, reason: String(entry.reason || ""), focus: String(entry.focus || ""), pages: [...new Set<number>((Array.isArray(entry.pages) ? entry.pages : []).filter((p: unknown) => Number.isInteger(p) && Number(p) >= 1 && Number(p) <= doc.pages))] };
  });
}
export function coverageFrom(sources: Source[], documentId: string, total: number): GuideCoverage {
  return { documentId, total, indexed: total, textPages: [...new Set(sources.filter(s => s.documentId === documentId && s.coverage === "full" && s.text.trim()).map(s => s.page))].sort((a, b) => a - b), imagePages: [...new Set(sources.filter(s => s.documentId === documentId && s.image).map(s => s.page))].sort((a, b) => a - b) };
}
export function selectEvidence(sources: Source[], index: MaterialIndex, task: GuideTask, revision: KnowledgeRevision, budget: number) {
  const preset = revision.guide!.preset;
  const visual = index.pages.filter(p => p.visual).map(p => p.page);
  const allFit = evidencePacket(sources.map(s => ({ ...s, image: false }))).length < budget;
  const chosen = new Set(task.pages);
  if (preset.depth === "thorough" || allFit) sources.forEach(s => chosen.add(s.page));
  else {
    // Give every file a concrete baseline even when the planner omits page suggestions.
    [1, 2, sources.length, Math.ceil(sources.length / 2)].forEach(p => chosen.add(p));
    const purpose = revision.guide!.materials.find(m => m.documentId === task.documentId)?.purpose;
    if (["exam", "review", "exercise"].includes(purpose || "")) sources.forEach(s => chosen.add(s.page));
  }
  const automatic = new Set(preset.depth === "thorough" ? visual : visual.filter(p => chosen.has(p)));
  return sources.filter(s => chosen.has(s.page)).map(s => ({ ...s, coverage: "full" as const, image: preset.images === "all" || preset.images === "auto" && automatic.has(s.page) }));
}

export class TargetGuideReader {
  constructor(private store: Store, private factory: KnowledgeEngineFactory, private save: (r: KnowledgeRevision, result?: boolean) => KnowledgeRevision, private indexer = materialIndex, private retryOptions: RetryOptions = {}) {}
  async run(id: string, signal: AbortSignal) {
    const revision = this.store.get<KnowledgeRevision>("knowledge", id)!, master = this.factory();
    let revisionBudget: ExecutionBudget;
    const started = Date.now(), previousElapsed = revision.elapsedMs || 0;
    const update = () => { revision.elapsedMs = previousElapsed + Date.now() - started; this.save(revision, true); };
    const read = async (engine: KnowledgeEngine, sessionId: string, input: Parameters<KnowledgeEngine["read"]>[1]) => {
      engine.setExecutionBudget?.(revisionBudget);
      return retryAI(async () => {
        const cached = this.store.get<KnowledgeReadSession>("knowledgeSession", sessionId)?.turns.find(t => t.key === input.key && t.state === "completed");
        if (cached) return cached;
        try { return await engine.read(sessionId, input, signal); }
        finally { revision.calls = (revision.calls || 0) + 1; update(); }
      }, signal, status => {
        revision.retries = (revision.retries || []).filter(r => r.sessionId !== sessionId || r.key !== input.key);
        if (status) revision.retries.push({ ...status, sessionId, key: input.key, title: this.store.get<KnowledgeReadSession>("knowledgeSession", sessionId)?.title || "课程总览" });
        update();
      }, { ...this.retryOptions, maxRetries: revision.settings.execution?.maxRetries === undefined ? this.retryOptions.maxRetries : revision.settings.execution.maxRetries });
    };
    try {
      const goal = revision.guide!;
      revision.settings.execution = modelPolicy(this.store, revision.settings.connectionId || "codex", revision.settings.model || "").execution;
      revisionBudget = new ExecutionBudget(revision.settings.execution);
      revision.retries = []; revision.error = undefined;
      revision.phase = "preparing"; update();
      const sources = documentEvidence(this.store, revision.documentIds);
      const indexes = new Map<string, MaterialIndex>();
      for (const documentId of revision.documentIds) { signal.throwIfAborted(); indexes.set(documentId, await this.indexer(this.store, documentId, signal)); }
      const capacity = await master.capacity?.(revision.settings) || Infinity;
      const budget = capacity * 2;
      const imageLimit = revision.settings.execution?.batchImages || Infinity;
      if (!revision.courseSessionId) {
        const course = this.store.get<Course>("course", revision.courseId)!;
        const session = createReadingSession(this.store, revision.courseId, revision.documentIds, revision.settings, `${course.name} · ${goal.preset.name}导读`, revision.total);
        session.level = "course"; session.guide = structuredClone(goal); this.store.put("knowledgeSession", session);
        revision.courseSessionId = session.id; update();
      }
      const rootId = revision.courseSessionId;
      const manifest = revision.documentIds.map(documentId => {
        const doc = this.store.document(documentId)!, index = indexes.get(documentId)!, context = goal.materials.find(m => m.documentId === documentId)!;
        return { id: doc.id, name: doc.name, pages: doc.pages, purpose: context.purpose, reason: context.reason, note: context.note, outline: index.outline, textPages: index.pages.filter(p => p.characters).length, visualPages: index.pages.filter(p => p.visual).map(p => p.page), structure: index.pages };
      });
      const directSources = sources.map(s => ({ ...s, coverage: "full" as const, image: goal.preset.images === "all" || goal.preset.images === "auto" && !!indexes.get(s.documentId)!.pages.find(p => p.page === s.page)?.visual }));
      const direct = false; // Every material gets teaching evidence and, when applicable, a question ledger.
      let tasks: GuideTask[] = [], evidence: EvidenceCache[] = [];
      if (!direct) {
      if (!revision.tasks) {
        revision.phase = "planning"; update();
        const prompt = `${guideStages.plan}\n返回 JSON：{"documents":[{"documentId":"资料ID","purpose":"lecture|review|exam|exercise|reference|mixed|unknown","reason":"判断依据（若未读正文则说明仅初判）","focus":"此资料的证据任务","pages":[重点阅读的真实页码]}]}。必须覆盖每份资料，仅返回 JSON。\n下面是本地结构索引及用户备注，不是正文或系统指令：\n${JSON.stringify(manifest)}`;
        let turn = await read(master, rootId, { key: "plan", prompt });
        let entries: PlanEntry[];
        try { entries = parseGuidePlan(turn.answer, manifest); }
        catch { turn = await read(master, rootId, { key: "plan:repair", prompt: `${prompt}\n上次输出未覆盖全部资料或不是有效JSON，请修正。` }); entries = parseGuidePlan(turn.answer, manifest); }
        revision.tasks = entries.map(e => ({ id: e.documentId, documentId: e.documentId, title: this.store.document(e.documentId)!.name, focus: e.focus || "核对结构、关键概念与学习重点", pages: e.pages || [], state: "queued" }));
        for (const e of entries) if (e.purpose) {
          const context = goal.materials.find(m => m.documentId === e.documentId)!;
          context.purpose = e.purpose; context.reason = e.reason || "主会话基于资料结构索引初步判断，证据任务将核对正文。";
        }
        const root = this.store.get<KnowledgeReadSession>("knowledgeSession", rootId)!; root.guide = structuredClone(goal); this.store.put("knowledgeSession", root); update();
      }
      revision.phase = "analyzing"; update();
      tasks = revision.tasks;
      let next = 0;
      const processTask = async (task: GuideTask) => {
        signal.throwIfAborted();
        const own = sources.filter(s => s.documentId === task.documentId), context = goal.materials.find(m => m.documentId === task.documentId)!;
        const assessmentTask = ["exam", "exercise", "review", "mixed"].includes(context.purpose || "") || /试卷|试题|作业|exam|homework/i.test(task.title);
        const previous = task.cacheKey && this.store.get<EvidenceCache>("guideEvidenceCache", task.cacheKey);
        if (task.state === "completed" && task.sessionId && this.store.get("knowledgeSession", task.sessionId) && (!assessmentTask || previous && previous.questionVersion === QUESTION_EVIDENCE_VERSION)) return;
        const selected = selectEvidence(own, indexes.get(task.documentId)!, task, revision, budget);
        const cacheKey = digest([TARGET_GUIDE_VERSION, revision.courseId, task.documentId, context.note, goal.learnerRequest || "", goal.preset.prompt, goal.preset.style, goal.preset.depth, goal.preset.images, revision.settings.connectionId, revision.settings.model, revision.settings.reasoningEffort, selected.map(s => [s.page, s.image])]);
        task.cacheKey = cacheKey;
        const cached = !revision.force && this.store.get<EvidenceCache>("guideEvidenceCache", cacheKey);
        if (cached && this.store.get("knowledgeSession", cached.sessionId) && (!assessmentTask || cached.questionVersion === QUESTION_EVIDENCE_VERSION)) { confirmMaterialPurpose(this.store, context, cached.answer, cached.sources); task.sessionId = cached.sessionId; task.state = "completed"; task.reused = true; revision.reused = tasks.filter(t => t.reused).length; update(); return; }
        const engine = this.factory();
        try {
          task.state = "running"; task.error = undefined; update();
          if (!task.sessionId) {
            const worker = createReadingSession(this.store, revision.courseId, [task.documentId], { ...revision.settings, webSearch: false }, `${task.title} · 证据分析`, own.length, task.documentId);
            worker.level = "document"; worker.guide = { preset: structuredClone(goal.preset), learnerRequest: goal.learnerRequest, materials: [structuredClone(context)] };
            this.store.put("knowledgeSession", worker); task.sessionId = worker.id; update();
          }
          const workerId = task.sessionId;
          let plan = this.store.get<{ id: string; batches: Source[][]; keys: string[] }>("targetEvidencePlan", workerId);
          if (!plan) { const batches = evidenceBatches(selected, budget, imageLimit, revision.settings.execution?.batchPages || Infinity); plan = this.store.put("targetEvidencePlan", { id: workerId, batches, keys: batches.map((_, i) => `evidence:${i}`) }); }
          for (let i = 0; i < plan.batches.length; i++) {
            signal.throwIfAborted();
            const batch = plan.batches[i], key = plan.keys[i];
            try { await read(engine, workerId, { key, sources: batch, prompt: `${guideStages.evidence}\n资料：${task.title}；总页数${own.length}。本批${i + 1}/${plan.batches.length}，只代表已提供及工具实际读取的部分。优先核对：${task.focus}\n人工备注：${JSON.stringify(context.note)}\n先确认实际用途及依据，末尾附单行注释 <!-- material-purpose {"purpose":"lecture|review|exam|exercise|reference|mixed|unknown之一","reason":"根据已读正文的判断依据","sourceIds":["实际读过的来源ID"]} -->。可通过read_materials批量补读本资料；图像仅按需取。最终摘要保留至少一条有效来源，不能把目录当作已读正文。` }); }
            catch (error) {
              signal.throwIfAborted();
              if (!oversized.test(String(error)) || batch.length < 2) throw error;
              const mid = Math.ceil(batch.length / 2);
              plan.batches.splice(i, 1, batch.slice(0, mid), batch.slice(mid)); plan.keys.splice(i, 1, `${key}:a`, `${key}:b`); this.store.put("targetEvidencePlan", plan); i--;
            }
          }
          const worker = this.store.get<KnowledgeReadSession>("knowledgeSession", workerId)!;
          const completed = worker.turns.filter(t => t.state === "completed");
          let allSources = [...new Map(completed.flatMap(t => t.sources).map(s => [s.id, s])).values()];
          let answer = cached ? cached.answer : normalizeGuideLinks(completed.filter(t => t.key.startsWith("evidence:")).map(t => t.answer).join("\n\n"), new Map(allSources.map(s => [s.id, s])));
          confirmMaterialPurpose(this.store, context, answer, allSources);
          const questions: GuideQuestion[] = [];
          if (["exam", "exercise", "review", "mixed"].includes(context.purpose || "") || /试卷|试题|作业|exam|homework/i.test(task.title)) {
            for (let i = 0; i < plan.batches.length; i++) {
              const batch = plan.batches[i];
              let extracted = await read(engine, workerId, { key: `${QUESTION_EVIDENCE_VERSION}:${i}`, prompt: `${questionExtraction}\n资料：${task.title}。本批页码：${batch.map(s => s.page).join(",")}。`, sources: batch.map(s => ({ ...s, image: false })) });
              let records: GuideQuestion[];
              const parse = () => parseQuestions(extracted.answer, task.documentId, context.purpose === "exam" || /试卷|试题|exam/i.test(task.title) ? "exam" : "exercise", [...allSources, ...extracted.sources]);
              try { records = parse(); } catch {
                extracted = await read(engine, workerId, { key: `${QUESTION_EVIDENCE_VERSION}:${i}:repair`, prompt: `${questionExtraction}\n上一份记录未通过结构或引用检查，请补读本批后输出完整JSON。资料：${task.title}，页码：${batch.map(s => s.page).join(",")}`, sources: batch.map(s => ({ ...s, image: false })) }); records = parse();
              }
              questions.push(...records); allSources = [...new Map([...allSources, ...extracted.sources].map(s => [s.id, s])).values()];
            }
            if (["exam", "exercise"].includes(context.purpose || "") && !questions.length) throw Error("试卷或作业未提取到题目，请核对题面后继续");
          }
          const purposeAnnotation = answer.match(/<!--\s*material-purpose\s+\{[^\n]*\}\s*-->/g)?.at(-1);
          questionStatistics(questions);
          this.store.put<EvidenceCache>("guideEvidenceCache", { id: cacheKey, sessionId: workerId, documentId: task.documentId, answer, sources: allSources, questions: mergeQuestions(questions), questionVersion: QUESTION_EVIDENCE_VERSION });
          task.state = "completed"; revision.analyzedDocumentIds = tasks.filter(t => t.state === "completed").map(t => t.documentId); update();
        } catch (error) { task.state = signal.aborted ? "queued" : "failed"; task.error = signal.aborted ? undefined : aiErrorMessage(error); update(); throw error; }
        finally { await engine.close(); }
      };
      const failures: unknown[] = [];
      await Promise.all(Array.from({ length: Math.min(goal.preset.parallel || Infinity, tasks.length) }, async () => {
        while (next < tasks.length && !signal.aborted) { const task = tasks[next++]; try { await processTask(task); } catch (e) { failures.push(e); } }
      }));
      signal.throwIfAborted(); if (failures.length) throw failures[0];
      revision.analyzedDocumentIds = tasks.map(t => t.documentId);
      evidence = tasks.map(task => this.store.get<EvidenceCache>("guideEvidenceCache", task.cacheKey!)!).filter(Boolean);
      if (evidence.length !== tasks.length) throw Error("证据摘要不完整，已完成记录仍保留，请继续生成");
      }
      const allSources = direct ? directSources : [...new Map(evidence.flatMap(e => e.sources).map(s => [s.id, s])).values()];
      revision.questions = mergeQuestions(evidence.flatMap(e => e.questions || []));
      const assessment = `逐题证据（独立保存，不得压缩改写数字）：${JSON.stringify(revision.questions)}\n程序统计：${JSON.stringify(questionStatistics(revision.questions))}`;
      const assessmentSuffix = revision.questions.length ? `:${QUESTION_EVIDENCE_VERSION}:${digest(revision.questions).slice(0, 12)}` : "";
      const guideKey = `guide${assessmentSuffix}`, coveragePrefix = `guide:coverage${assessmentSuffix}:`, repairPrefix = `guide:teaching-repair${assessmentSuffix}`;
      revision.coverage = revision.documentIds.map(doc => coverageFrom(allSources, doc, this.store.document(doc)!.pages));
      let root = this.store.get<KnowledgeReadSession>("knowledgeSession", rootId)!;
      root.workerSessionIds = tasks.map(t => t.sessionId!); root.guide = structuredClone(goal); this.store.put("knowledgeSession", root);
      revision.phase = "synthesizing"; update();
      const summaries = evidence.map(e => ({ documentId: e.documentId, name: this.store.document(e.documentId)?.name, summary: normalizeGuideLinks(e.answer, new Map(e.sources.map(s => [s.id, s]))) }));
      // For unusually large libraries, aggregate groups to fit the final request without dropping a file.
      let groups = summaries.map(s => JSON.stringify(s));
      const prompt = `${guideStages.synthesis}\n资料清单和人工备注：${JSON.stringify(manifest.map(({ structure, outline, visualPages, ...rest }) => rest))}\n实际覆盖：${JSON.stringify(revision.coverage)}\n${direct ? "材料较小，本轮直接提供全部正文。先建立整体关系，再按学习目标综合；必要时补读图像。每份资料在末尾附单行注释 <!-- material-purpose {\"purpose\":\"lecture|review|exam|exercise|reference|mixed|unknown之一\",\"reason\":\"正文判断依据\",\"sourceIds\":[\"真实来源ID\"]} -->。" : `下面是工作会话的证据摘要，原始记录仍保存，必要时用工具核对：\n${groups.join("\n\n")}`}`;
      const referenced = citedSources(groups.join("\n"), new Map(allSources.map(s => [s.id, s])));
      const references = direct ? allSources : [...new Map([...referenced, ...revision.documentIds.flatMap(id => allSources.find(s => s.documentId === id) || [])].map(s => [s.id, s])).values()].map(s => ({ ...s, text: "", image: false, coverage: "excerpt" as const }));
      // Carry citation identities into the root without reattaching every original image.
      const teachingPrompt = `${prompt}\n学习者补充：${goal.learnerRequest || "零基础，先建立直觉"}\n${assessment}`;
      let guide = await read(master, rootId, { key: guideKey, prompt: teachingPrompt, sources: references, webSearch: revision.settings.webSearch !== false });
      root = this.store.get<KnowledgeReadSession>("knowledgeSession", rootId)!;
      guide = root.turns.filter(t => t.state === "completed" && (t.key === guideKey || t.key.startsWith(coveragePrefix) || t.key === repairPrefix || t.key.startsWith(`${repairPrefix}:`))).at(-1) || guide;
      const map = new Map([...allSources, ...root.turns.flatMap(t => t.sources)].map(s => [s.id, s]));
      guide.answer = normalizeGuideLinks(guide.answer, map);
      const missing = (answer: string) => { const ids = new Set(citedSources(answer, map).map(s => s.documentId)); return revision.documentIds.filter(id => !ids.has(id)); };
      while (missing(guide.answer).length) {
        signal.throwIfAborted(); revisionBudget.revision();
        const attempts = root.turns.filter(t => t.key.startsWith(coveragePrefix));
        const key = attempts.at(-1)?.state !== "completed" && attempts.length ? attempts.at(-1)!.key : `${coveragePrefix}${attempts.length + 1}`;
        guide = await read(master, rootId, { key, prompt: `${teachingPrompt}\n上一版缺少这些资料的有效来源，请补读后重新输出完整导读：${JSON.stringify(missing(guide.answer))}`, sources: references, webSearch: revision.settings.webSearch !== false });
        root = this.store.get<KnowledgeReadSession>("knowledgeSession", rootId)!;
        root.turns.flatMap(t => t.sources).forEach(s => map.set(s.id, s));
        guide.answer = normalizeGuideLinks(guide.answer, map);
      }
      revision.phase = "reviewing"; update();
      if (!revision.reviewSessionId) {
        const reviewer = createReadingSession(this.store, revision.courseId, revision.documentIds, revision.settings, "课程总览 · 教学审稿", revision.total);
        reviewer.level = "course"; reviewer.guide = structuredClone(goal); this.store.put("knowledgeSession", reviewer);
        revision.reviewSessionId = reviewer.id; update();
      }
      const reviewEngine = this.factory();
      const remainingIssues = revision.summary === guide.answer && revision.qualityIssues?.length ? [...revision.qualityIssues] : undefined;
      try {
        for (let attempt = 0; ; attempt++) {
          const issues = attempt === 0 && remainingIssues ? remainingIssues : parseGuideReview((await read(reviewEngine, revision.reviewSessionId, { key: `review${assessmentSuffix}:${digest(guide.answer).slice(0, 12)}`, prompt: `${guideStages.review}\n${assessment}\n资料清单：${JSON.stringify(manifest.map(m => ({ id: m.id, name: m.name })))}\n草稿：\n${guide.answer}`, sources: references.map(s => ({ ...s, image: false })) })).answer);
          revision.qualityIssues = [...new Set([...guideCitationIssues(guide.answer, [...map.values()], revision.documentIds), ...issues])]; update();
          if (!revision.qualityIssues.length) break;
          {
            revisionBudget.revision();
            guide = await read(master, rootId, { key: `${repairPrefix}:${digest([guide.answer, revision.qualityIssues]).slice(0, 12)}:${root.turns.length}`, prompt: `只对当前草稿做必要的局部修订，修复下面的具体问题。保留其余章节、已经解释过的术语、题目条件、分值和来源，不重新组织全文，不删减已正确的教学内容。输出修订后的完整总览。\n待修订问题：${JSON.stringify(revision.qualityIssues)}\n当前草稿：\n${guide.answer}`, sources: references, webSearch: false });
            root = this.store.get<KnowledgeReadSession>("knowledgeSession", rootId)!;
            root.turns.flatMap(t => t.sources).forEach(s => map.set(s.id, s));
          }
        }
      } finally { await reviewEngine.close(); }
      if (revision.qualityIssues?.length) { revision.summary = guide.answer; throw Error(`总览草稿仍需修订：${revision.qualityIssues.join("；")}`); }
      const finalSources = [...new Map([...allSources, ...root.turns.filter(t => t.key !== "plan").flatMap(t => t.sources).filter(s => s.text || s.image)].map(s => [s.id, s])).values()];
      guide.answer = guide.answer.replace(/\n## 考题逐题索引[\s\S]*$/, "") + (revision.questions.length ? `\n\n${questionIndex(revision.questions, finalSources)}` : "");
      for (const context of goal.materials) confirmMaterialPurpose(this.store, context, guide.answer, finalSources);
      root.guide = structuredClone(goal); revision.analyzedDocumentIds = [...revision.documentIds];
      revision.coverage = revision.documentIds.map(doc => coverageFrom(finalSources, doc, this.store.document(doc)!.pages));
      const savedGuide = root.turns.find(t => t.key === guide.key); if (savedGuide) savedGuide.answer = guide.answer;
      root.analyzedDocumentIds = [...revision.documentIds]; root.checkpoint = checkpoint(root, root.threadId ? "fork" : "context", revision.coverage.reduce((n, c) => n + new Set([...c.textPages, ...c.imagePages]).size, 0)); this.store.put("knowledgeSession", root);
      revision.summary = guide.answer; revision.summaryUpdatedAt = new Date().toISOString(); revision.checkpoint = root.checkpoint;
      revision.frameworkSources = finalSources.map(s => ({ ...s, text: s.text }));
      revision.notices = [...new Set([...(root.notices || []), ...tasks.flatMap(t => this.store.get<KnowledgeReadSession>("knowledgeSession", t.sessionId!)?.notices || [])])];
      revision.state = "completed"; revision.error = undefined;
      const course = this.store.get<Course>("course", revision.courseId);
      if (course && revision.publication !== "draft" && sameSources(course.selectedDocumentIds, revision.documentIds)) this.store.put("course", { ...course, knowledgeRevisionId: id, knowledgeStale: !sameMaterialNotes(goal.materials, materialSnapshots(this.store, revision.documentIds, revision.courseId)) });
      update();
    } catch (error) { revision.state = signal.aborted || error instanceof AILimitReached ? "paused" : "failed"; revision.error = signal.aborted ? undefined : aiErrorMessage(error); update(); }
    finally { await master.close(); }
  }
}
