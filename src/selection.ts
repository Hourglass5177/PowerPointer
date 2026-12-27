import type { SelectionRef } from "../shared/types.ts";
export type PointerRequest = {
  selection: SelectionRef;
  parentId?: string;
  conversationId?:string;
  onReference?:()=>void;
  position: { x: number; y: number };
  imageOnly?: boolean;
};
export function selectedOrBlock(event: React.MouseEvent, root: HTMLElement) {
  const selected = window.getSelection();
  if (
    selected?.toString().trim() &&
    selected.anchorNode &&
    selected.focusNode &&
    root.contains(selected.anchorNode) &&
    root.contains(selected.focusNode)
  )
    return selected.toString();
  const target = event.target as HTMLElement;
  const block = target.closest(
    "p,li,td,th,h1,h2,h3,h4,pre,blockquote,.textLayer span",
  );
  if (!block || !root.contains(block)) return "";
  const text = block.textContent?.trim() || "";
  if (text) {
    const range = document.createRange();
    range.selectNodeContents(block);
    selected?.removeAllRanges();
    selected?.addRange(range);
  }
  return text;
}

export function returnToGuide(r:import("./useReader.ts").Reader,selection:SelectionRef) {
  const target={revision:selection.guideRevisionId,chat:selection.guideConversationId,turn:selection.turnId,
    anchor:selection.guideAnchor,query:selection.text.slice(0,55).split("\n")[0]};
  sessionStorage.setItem("guide-return:"+r.courseId,JSON.stringify(target));
  r.setWorkspaceView("overview");
  window.dispatchEvent(new Event("guide:return"));
}
export function requestPointer(detail: PointerRequest) {
  window.dispatchEvent(new CustomEvent("pointer:request", { detail }));
}
