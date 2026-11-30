import { useLayoutEffect, useRef } from "react";

/** Open each list at its selection; stop following once the user browses it. */
export function useSelectedListScroll(activationKey: string) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = ref.current;
    if (!list) return;
    const selected = list.querySelector<HTMLElement>('[aria-current="page"]');
    let following = true;
    const padding = getComputedStyle(list);
    const topPadding = parseFloat(padding.paddingTop) || 0;
    const align = () => {
      if (!following) return;
      if (!selected || selected.getAttribute("aria-current") !== "page") { following = false; return; }
      const item = selected.getBoundingClientRect();
      // The browser clamps at the natural end of the list; never add blank space.
      list.scrollTop += item.top - list.getBoundingClientRect().top - list.clientTop - topPadding;
    };
    const stopFollowing = () => { following = false; };
    for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) list.addEventListener(event, stopFollowing, {passive:true});
    // Lazy thumbnails can change preceding rows' heights after the first layout.
    list.addEventListener("load", align, true);
    const observer = new ResizeObserver(align);
    observer.observe(list);
    for (const child of list.children) observer.observe(child);
    align();
    return () => {
      observer.disconnect();
      list.removeEventListener("load", align, true);
      for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) list.removeEventListener(event, stopFollowing);
    };
  }, [activationKey]);
  return ref;
}
