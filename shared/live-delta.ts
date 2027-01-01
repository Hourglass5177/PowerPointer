export type Change = { path: (string | number)[]; value?: any; append?: string; remove?: boolean };
export function differences(old: any, next: any, path: (string | number)[] = [], out: Change[] = []): Change[] {
  if (old === next) return out;
  // A follow-up adds one turn. Keep earlier answers and sources on the client,
  // including when the previous turn received its final status in the same update.
  if (path.at(-1) === "turns" && Array.isArray(old) && Array.isArray(next) &&
      next.length === old.length + 1 && old.every((turn, i) => turn?.id && turn.id === next[i]?.id)) {
    for (let i = 0; i < old.length; i++) differences(old[i], next[i], [...path, i], out);
    out.push({ path: [...path, old.length], value: next[old.length] });
    return out;
  }
  if (typeof old === "string" && typeof next === "string" && old.length > 100 && next.startsWith(old)) out.push({path, append: next.slice(old.length)});
  else if (old && next && typeof old === "object" && typeof next === "object" && Array.isArray(old) === Array.isArray(next) && (!Array.isArray(old) || old.length === next.length)) {
    for (const key of Object.keys(old)) if (!(key in next)) out.push({path: [...path,key], remove:true});
    for (const key of Object.keys(next)) differences(old[key], next[key], [...path,key], out);
  } else out.push({path, value:next});
  return out;
}
export function applyChanges(old: any, changes: Change[]): any {
  let result = old;
  for (const change of changes) {
    const apply = (value: any, depth: number): any => {
      if (depth === change.path.length) return change.append !== undefined ? value + change.append : change.value;
      const key = change.path[depth];
      if (key === "__proto__" || key === "constructor" || key === "prototype") throw Error("Invalid update path");
      const next = Array.isArray(value) ? [...value] : {...value};
      if (change.remove && depth === change.path.length - 1) delete next[key as any]; else next[key as any] = apply(value?.[key], depth + 1);
      return next;
    };
    result = apply(result, 0);
  }
  return result;
}
