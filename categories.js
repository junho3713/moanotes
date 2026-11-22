export function replaceCategory(tags, from, to) {
  return [...new Set(tags.map((tag) => categoryMatches(tag, from) ? to + tag.slice(from.length) : tag))];
}

export const categorySeparator = " / ";
export function categoryParent(name) {
  const parts = name.split(categorySeparator);
  return parts.length === 2 && parts.every(Boolean) ? parts[0] : null;
}
export function categoryLabel(name) { return categoryParent(name) ? name.split(categorySeparator)[1] : name; }
export function categoryMatches(tag, branch) { return tag === branch || categoryParent(tag) === branch; }
export function categoryCounts(notes, extra = []) {
  const counts = new Map();
  for (const name of extra) {
    counts.set(name, 0);
    const parent = categoryParent(name);
    if (parent) counts.set(parent, 0);
  }
  for (const note of notes) {
    const names = new Set(note.tags.flatMap((tag) => categoryParent(tag) ? [tag, categoryParent(tag)] : [tag]));
    for (const name of names) counts.set(name, (counts.get(name) || 0) + 1);
  }
  return [...counts];
}
export function makeCategoryName(value, parent, names, previous) {
  const label = value.trim().normalize("NFC");
  if (label.includes(categorySeparator)) throw new Error("대분류와 소분류, 두 단계까지 만들 수 있어요.");
  if (parent && categoryParent(parent)) throw new Error("소분류 안에는 분류를 더 만들 수 없어요.");
  const name = parent ? parent + categorySeparator + label : label;
  if (!label) throw new Error("분류 이름을 입력해 주세요.");
  if (name.length > 20) throw new Error("대분류와 소분류 이름을 합쳐 20자까지 입력할 수 있어요.");
  validateCategoryName(name, names, previous);
  // A parent rename changes every descendant path as one operation.
  for (const old of names.filter((tag) => categoryMatches(tag, previous ?? ""))) {
    validateCategoryName(name + old.slice(previous.length), names.filter((tag) => !categoryMatches(tag, previous)));
  }
  return name;
}

export function validateCategoryName(value, names, previous) {
  const name = value.trim().normalize("NFC");
  if (!name || name.length > 20) throw new Error("분류 이름은 1~20자로 입력해 주세요.");
  const normalized = (text) => text.normalize("NFKC").toLocaleLowerCase("ko-KR");
  if (names.some((tag) => tag !== previous && normalized(tag) === normalized(name))) {
    throw new Error("같은 이름의 분류가 있어요. 다른 이름을 입력해 주세요.");
  }
  return name;
}

export function createCategoryPreferences({ getStorage = () => localStorage, onError = () => {} } = {}) {
  let scope = null;
  const empty = () => ({ order: [], pinned: [], names: [], collapsed: [] });
  let data = empty();
  const clean = (value) => Array.isArray(value) ? [...new Set(value.filter((name) => typeof name === "string" && name.length > 0))] : [];
  function persist() {
    if (!scope) return;
    try { getStorage().setItem("moa.categories.v1:" + scope, JSON.stringify(data)); }
    catch { onError(); }
  }
  return {
    use(nextScope) {
      scope = nextScope;
      data = empty();
      if (!scope) return;
      try {
        const saved = JSON.parse(getStorage().getItem("moa.categories.v1:" + scope) || "null");
        if (saved && typeof saved === "object") data = { order: clean(saved.order), pinned: clean(saved.pinned), names: clean(saved.names).filter((name) => name.length <= 20), collapsed: clean(saved.collapsed) };
      } catch { onError(); }
    },
    isPinned(name) { return data.pinned.includes(name); },
    names() { return [...data.names]; },
    add(name) { data.names = [...new Set([...data.names, name])]; persist(); },
    forget(name) {
      for (const key of ["names", "order", "pinned", "collapsed"]) data[key] = data[key].filter((entry) => !categoryMatches(entry, name));
      persist();
    },
    isCollapsed(name) { return data.collapsed.includes(name); },
    toggleCollapsed(name) {
      data.collapsed = data.collapsed.includes(name) ? data.collapsed.filter((entry) => entry !== name) : [...data.collapsed, name];
      persist();
    },
    expand(name) { data.collapsed = data.collapsed.filter((entry) => entry !== name); persist(); },
    ordered(entries) {
      const positions = new Map(data.order.map((name, index) => [name, index]));
      return [...entries].sort(([a], [b]) =>
        Number(data.pinned.includes(b)) - Number(data.pinned.includes(a))
        || (positions.get(a) ?? Infinity) - (positions.get(b) ?? Infinity)
        || a.localeCompare(b, "ko"));
    },
    togglePin(name) {
      data.pinned = data.pinned.includes(name) ? data.pinned.filter((entry) => entry !== name) : [...data.pinned, name];
      persist();
    },
    move(entries, from, to) {
      if (from === to || categoryParent(from) !== categoryParent(to ?? "") || data.pinned.includes(from) !== data.pinned.includes(to)) return false;
      const names = this.ordered(entries).map(([name]) => name);
      const start = names.indexOf(from), end = names.indexOf(to);
      if (start < 0 || end < 0) return false;
      names.splice(start, 1);
      names.splice(end, 0, from);
      data.order = [...names, ...data.order.filter((name) => !names.includes(name))];
      persist();
      return true;
    },
    rename(from, to) {
      for (const key of ["order", "pinned", "names", "collapsed"]) data[key] = replaceCategory(data[key], from, to);
      persist();
    },
  };
}

// Read the latest tags inside each transaction to preserve concurrent tag edits.
export async function renameCloudCategory(db, sdk, collection, from, to, names = [from]) {
  const targets = [...new Set([from, ...names.filter((name) => categoryMatches(name, from))])];
  const found = new Set();
  for (let start = 0; start < targets.length; start += 30) {
    const group = targets.slice(start, start + 30);
    const filter = group.length === 1 ? sdk.where("tags", "array-contains", group[0]) : sdk.where("tags", "array-contains-any", group);
    const snapshot = await sdk.getDocsFromServer(sdk.query(collection, filter));
    for (const item of snapshot.docs) found.add(item.id);
  }
  const ids = [...found];
  let renamedCount = 0;
  try {
    for (let start = 0; start < ids.length; start += 100) {
      const refs = ids.slice(start, start + 100).map((id) => sdk.doc(collection, id));
      const count = await sdk.runTransaction(db, async (transaction) => {
        const current = await Promise.all(refs.map((ref) => transaction.get(ref)));
        let changed = 0;
        current.forEach((item, index) => {
          if (!item.exists() || !item.data().tags?.some((tag) => categoryMatches(tag, from))) return;
          const tags = replaceCategory(item.data().tags, from, to);
          if (tags.some((tag) => tag.length > 20)) throw new Error("분류 이름은 20자까지 저장할 수 있어요.");
          transaction.update(refs[index], { tags });
          changed++;
        });
        return changed;
      });
      renamedCount += count;
    }
    return renamedCount;
  } catch (error) {
    if (!renamedCount) throw error;
    throw Object.assign(new Error("Partial category rename", { cause: error }), { renamedCount });
  }
}

