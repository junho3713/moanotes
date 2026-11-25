import {
  emptyStructure, encodeStructure, decodeStructure, structureHasContent,
  addStructureNode, removeStructureNodes, swipeDirection,
} from "./structure-model.js?v=28";

export function createStructureEditor({ root, onChange = () => {}, onSubmit = () => {} }) {
  root.innerHTML = `<div class="structure-toolbar">
      <div class="structure-format"><label>크기 <select class="structure-font-size" aria-label="선택한 칸 글자 크기"><option value="" disabled>혼합</option><option>10</option><option>11</option><option>12</option><option>13</option><option>14</option><option>16</option><option>18</option><option>20</option><option>24</option><option>28</option></select></label><button type="button" class="structure-bold" aria-label="선택한 칸 굵게" aria-pressed="false" title="굵게">B</button></div>
      <div class="structure-actions"><button type="button" class="plain-btn structure-undo" disabled>실행 취소</button><button type="button" class="plain-btn structure-select-all">전체 선택</button><button type="button" class="plain-btn structure-select-toggle" aria-pressed="false">일부 선택</button><button type="button" class="plain-btn structure-delete-toggle" aria-pressed="false">칸 삭제</button><button type="button" class="danger structure-delete-confirm" hidden disabled>선택 삭제</button></div>
    </div>
    <p class="structure-selection-bar" role="status" hidden></p>
    <p class="structure-help">빈 공간을 드래그하거나 일부 선택으로 칸을 고른 뒤 글자 크기·굵기를 바꿔보세요.</p>
    <p class="structure-touch-help">칸을 선택한 뒤 오른쪽·아래로 밀어도 추가돼요. 한 번 더 누르면 글을 쓸 수 있어요.</p>
    <div class="structure-scroll" tabindex="0" aria-label="구조 메모 작업 공간"><div class="structure-stage"><svg class="structure-links" aria-hidden="true"></svg><div class="structure-nodes"></div><div class="structure-preview" hidden></div><div class="structure-marquee" hidden></div></div></div>
    <p class="structure-status" role="status" aria-live="polite"></p>`;
  const scroll = root.querySelector(".structure-scroll");
  const stage = root.querySelector(".structure-stage");
  const layer = root.querySelector(".structure-nodes");
  const svg = root.querySelector(".structure-links");
  const ghost = root.querySelector(".structure-preview");
  const undo = root.querySelector(".structure-undo");
  const fontSize = root.querySelector(".structure-font-size");
  const bold = root.querySelector(".structure-bold");
  const deleteToggle = root.querySelector(".structure-delete-toggle");
  const deleteConfirm = root.querySelector(".structure-delete-confirm");
  const selectionBar = root.querySelector(".structure-selection-bar");
  const selectAll = root.querySelector(".structure-select-all");
  const selectToggle = root.querySelector(".structure-select-toggle");
  const marquee = root.querySelector(".structure-marquee");
  const status = root.querySelector(".structure-status");
  const ns = "http://www.w3.org/2000/svg";
  let documentValue = emptyStructure();
  let history = [];
  let selected = null;
  let editing = null;
  let textGroup = null;
  let gesture = null;
  let firstTouch = null;
  let ignoreClickUntil = 0;
  let disabled = false;
  let readOnly = false;
  let deleteMode = false;
  let selectMode = false;
  const selection = new Set();
  let boxGesture = null;
  let metrics;

  function message(text = "") { status.textContent = text; }
  function syncControls() {
    const nodes = documentValue.nodes.filter(({ id }) => selection.has(id));
    const defaultSize = window.matchMedia("(max-width: 740px)").matches ? 12 : 13;
    const sizes = new Set(nodes.map((node) => node.fontSize ?? defaultSize));
    const allBold = nodes.length > 0 && nodes.every((node) => node.bold);
    undo.disabled = disabled || !history.length;
    fontSize.disabled = bold.disabled = disabled || deleteMode || !nodes.length;
    fontSize.value = sizes.size > 1 ? "" : String([...sizes][0] ?? defaultSize);
    bold.setAttribute("aria-pressed", allBold ? "true" : nodes.some((node) => node.bold) ? "mixed" : "false");
    selectAll.disabled = selectToggle.disabled = disabled;
    selectAll.textContent = selection.size === documentValue.nodes.length ? "전체 해제" : "전체 선택";
    selectToggle.setAttribute("aria-pressed", String(selectMode));
    deleteToggle.disabled = disabled;
    deleteToggle.setAttribute("aria-pressed", String(deleteMode));
    deleteToggle.textContent = deleteMode ? "삭제 취소" : "칸 삭제";
    deleteConfirm.hidden = !deleteMode;
    deleteConfirm.disabled = disabled || !selection.size;
    deleteConfirm.textContent = "선택 삭제" + (selection.size ? " (" + selection.size + ")" : "");
    selectionBar.hidden = false;
    selectionBar.textContent = selection.size ? selection.size + "개 선택" + (deleteMode ? " · 선택 삭제로 지워요." : " · 크기·B를 함께 적용해요.") : "선택된 칸 없음";
    root.classList.toggle("is-delete-mode", deleteMode);
    root.classList.toggle("is-select-mode", selectMode);
    root.classList.toggle("is-multi-selected", selection.size > 1);
  }
  function changed() { syncControls(); onChange(); }
  function remember() {
    history.push(structuredClone(documentValue));
    if (history.length > 40) history.shift();
    textGroup = null;
  }
  function measure() {
    const compact = window.matchMedia("(max-width: 740px)").matches;
    metrics = { w: compact ? 60 : 100, h: (compact ? 110 : 120) / 2, x: (compact ? 48 : 64) * 2 / 3, y: 56 * 2 / 3, pad: 36 };
    return metrics;
  }
  function position(node) {
    return { x: metrics.pad + node.col * (metrics.w + metrics.x), y: metrics.pad + node.row * (metrics.h + metrics.y) };
  }
  function connector(from, to, direction) {
    const a = position(from), b = position(to);
    if (direction === "right") {
      const x1 = a.x + metrics.w, y1 = a.y + metrics.h / 2, x2 = b.x, y2 = b.y + metrics.h / 2;
      const mid = (x1 + x2) / 2;
      return `M ${x1} ${y1} H ${mid} V ${y2} H ${x2}`;
    }
    const x1 = a.x + metrics.w / 2, y1 = a.y + metrics.h, x2 = b.x + metrics.w / 2, y2 = b.y;
    const mid = (y1 + y2) / 2;
    return `M ${x1} ${y1} V ${mid} H ${x2} V ${y2}`;
  }
  function layout(extra = null) {
    measure();
    const nodes = extra ? [...documentValue.nodes, extra] : documentValue.nodes;
    const width = Math.max(scroll.clientWidth || 0, ...nodes.map((node) => position(node).x + metrics.w + metrics.pad));
    const height = Math.max(380, ...nodes.map((node) => position(node).y + metrics.h + metrics.pad));
    stage.style.width = width + "px";
    stage.style.height = height + "px";
    stage.style.setProperty("--structure-node-width", metrics.w + "px");
    stage.style.setProperty("--structure-node-height", metrics.h + "px");
    svg.setAttribute("width", width);
    svg.setAttribute("height", height);
    for (const node of documentValue.nodes) {
      const card = [...layer.children].find((card) => card.dataset.id === node.id);
      if (!card) continue;
      const p = position(node);
      card.style.left = p.x + "px";
      card.style.top = p.y + "px";
    }
    svg.replaceChildren();
    for (const edge of documentValue.edges) {
      const from = documentValue.nodes.find(({ id }) => id === edge.from);
      const to = documentValue.nodes.find(({ id }) => id === edge.to);
      if (edge.direction === "right" && from.row === 0 && to.row === 0) continue;
      const path = document.createElementNS(ns, "path");
      path.setAttribute("d", connector(from, to, edge.direction));
      svg.append(path);
    }
  }
  function preview(id, direction) {
    if (!direction) { ghost.hidden = true; layout(); return; }
    const from = documentValue.nodes.find((node) => node.id === id);
    const next = { ...from, col: from.col + (direction === "right" ? 1 : 0), row: from.row + (direction === "down" ? 1 : 0) };
    layout(next);
    const p = position(next);
    ghost.style.left = p.x + "px";
    ghost.style.top = p.y + "px";
    ghost.hidden = false;
    if (direction === "right" && from.row === 0) return;
    const path = document.createElementNS(ns, "path");
    path.classList.add("structure-preview-link");
    path.setAttribute("d", connector(from, next, direction));
    svg.append(path);
  }
  function select(id) {
    selected = id;
    selection.clear();
    if (id) selection.add(id);
    syncSelection();
  }
  function syncSelection() {
    for (const card of layer.children) {
      const checked = selection.has(card.dataset.id);
      card.classList.toggle("is-selected", checked);
      card.classList.toggle("is-delete-selected", checked && deleteMode);
      card.querySelector(".structure-text").setAttribute("aria-pressed", String(checked));
      const check = card.querySelector(".structure-selection-check");
      check.checked = checked;
      check.hidden = !selectMode;
    }
    syncControls();
  }
  function finishEdit(id) {
    const card = [...layer.children].find((card) => card.dataset.id === id);
    if (!card) return;
    const read = card.querySelector(".structure-text");
    const node = documentValue.nodes.find((node) => node.id === id);
    read.querySelector(".structure-read-label").textContent = node.text || "내용을 적어보세요";
    read.hidden = false;
    card.querySelector("textarea").hidden = true;
    card.classList.remove("is-editing");
    if (editing === id) editing = null;
    textGroup = null;
  }
  function beginEdit(id) {
    if (disabled || selectMode) return;
    if (editing && editing !== id) finishEdit(editing);
    select(id);
    const card = [...layer.children].find((card) => card.dataset.id === id);
    card.querySelector(".structure-text").hidden = true;
    const input = card.querySelector("textarea");
    input.hidden = false;
    card.classList.add("is-editing");
    editing = id;
    input.focus({ preventScroll: true });
  }
  function add(id, direction) {
    if (disabled || selectMode || selection.size > 1) return;
    try {
      const result = addStructureNode(documentValue, id, direction);
      remember();
      documentValue = result.document;
      selected = result.addedId;
      selection.clear(); selection.add(selected);
      render();
      const card = [...layer.children].find((card) => card.dataset.id === selected);
      card.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
      card.querySelector(".structure-text").focus({ preventScroll: true });
      changed();
      message(direction === "right" ? "오른쪽에 칸을 추가했어요." : "아래에 칸을 추가했어요.");
    } catch (error) { message(error.message); }
  }
  function removeSelected() {
    if (disabled || !deleteMode || !selection.size) return;
    const count = selection.size;
    const next = removeStructureNodes(documentValue, selection);
    remember();
    documentValue = next;
    selected = null;
    deleteMode = false;
    selectMode = false;
    selection.clear();
    render();
    changed();
    message(count + "개 칸을 삭제했어요. 실행 취소로 되돌릴 수 있어요.");
    undo.focus({ preventScroll: true });
  }
  function action(label, className, handler, symbol) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.dataset.structureAction = "true";
    button.setAttribute("aria-label", label);
    button.title = label;
    if (symbol) {
      const icon = document.createElementNS(ns, "svg");
      icon.setAttribute("class", "icon"); icon.setAttribute("aria-hidden", "true");
      const use = document.createElementNS(ns, "use"); use.setAttribute("href", "#i-" + symbol);
      icon.append(use); button.append(icon);
    }
    button.addEventListener("click", (event) => { event.stopPropagation(); if (!disabled) handler(); });
    return button;
  }
  function render() {
    editing = null; gesture = null; firstTouch = null; ghost.hidden = true; boxGesture = null; marquee.hidden = true;
    layer.replaceChildren(...documentValue.nodes.map((node, index) => {
      const card = document.createElement("div");
      card.className = "structure-node" + (node.row === 0 ? " is-main" : "");
      card.dataset.id = node.id;
      if (node.fontSize !== undefined) card.style.setProperty("--structure-font-size", node.fontSize + "px");
      card.style.setProperty("--structure-font-weight", node.bold ? "700" : "400");
      card.setAttribute("role", "group"); card.setAttribute("aria-label", (index + 1) + "번째 칸");
      if (readOnly) {
        const content = document.createElement("div");
        content.className = "structure-view-text";
        content.textContent = node.text;
        if (node.text) content.tabIndex = 0;
        card.append(content);
        return card;
      }
      const read = document.createElement("button");
      read.type = "button"; read.className = "structure-text";
      const label = document.createElement("span");
      label.className = "structure-read-label";
      label.textContent = node.text || "내용을 적어보세요";
      read.append(label);
      read.setAttribute("aria-label", "칸 편집: " + (node.text.slice(0, 80) || "빈 칸"));
      read.addEventListener("click", (event) => {
        if (disabled) return;
        if (selectMode || event.ctrlKey || event.metaKey || event.shiftKey) { toggleSelection(node.id); return; }
        if (Date.now() < ignoreClickUntil) return;
        if (firstTouch === node.id) { firstTouch = null; select(node.id); return; }
        beginEdit(node.id);
      });
      const input = document.createElement("textarea");
      input.className = "structure-input"; input.value = node.text;
      input.maxLength = 1000; input.hidden = true; input.setAttribute("aria-label", (index + 1) + "번째 칸 내용");
      input.addEventListener("input", () => {
        const current = documentValue.nodes.find(({ id }) => id === node.id);
        const next = structuredClone(documentValue);
        next.nodes.find(({ id }) => id === node.id).text = input.value;
        try { encodeStructure(next); } catch (error) { input.value = current.text; message(error.message); return; }
        if (textGroup !== node.id) { remember(); textGroup = node.id; }
        documentValue = next;
        read.setAttribute("aria-label", "칸 편집: " + (input.value.slice(0, 80) || "빈 칸"));
        changed(); message();
      });
      input.addEventListener("blur", () => finishEdit(node.id));
      input.addEventListener("keydown", (event) => {
        if (event.key === "Escape") { event.preventDefault(); finishEdit(node.id); read.focus(); }
        if (!event.isComposing && (event.ctrlKey || event.metaKey) && event.key === "Enter") { event.preventDefault(); onSubmit(); }
      });
      const right = action("오른쪽 칸 추가", "structure-arrow structure-right", () => add(node.id, "right"));
      const down = action("아래 칸 추가", "structure-arrow structure-down", () => add(node.id, "down"));
      const check = document.createElement("input");
      check.type = "checkbox"; check.className = "structure-selection-check";
      check.checked = selection.has(node.id); check.hidden = !selectMode;
      check.setAttribute("aria-label", (index + 1) + "번째 칸 선택");
      check.addEventListener("change", () => toggleSelection(node.id, check.checked));
      card.append(read, input, right, down, check);
      card.addEventListener("pointerdown", (event) => {
        if (event.pointerType !== "touch" || disabled || selectMode || selection.size > 1 || editing || event.target.closest("[data-structure-action]") || event.target.tagName === "TEXTAREA") return;
        const wasSelected = selected === node.id;
        firstTouch = wasSelected ? null : node.id;
        select(node.id);
        if (wasSelected) gesture = { id: node.id, pointer: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, dy: 0 };
      });
      card.addEventListener("pointermove", (event) => {
        if (!gesture || gesture.pointer !== event.pointerId) return;
        gesture.dx = event.clientX - gesture.x; gesture.dy = event.clientY - gesture.y;
        if (Math.hypot(gesture.dx, gesture.dy) < 12) return;
        event.preventDefault();
        try { card.setPointerCapture(event.pointerId); } catch {}
        preview(node.id, swipeDirection(gesture.dx, gesture.dy, 20));
      }, { passive: false });
      card.addEventListener("pointerup", (event) => {
        if (!gesture || gesture.pointer !== event.pointerId) return;
        const direction = swipeDirection(gesture.dx, gesture.dy);
        if (Math.hypot(gesture.dx, gesture.dy) >= 12) ignoreClickUntil = Date.now() + 500;
        gesture = null; preview(node.id, null);
        if (direction) add(node.id, direction);
      });
      card.addEventListener("pointercancel", () => { gesture = null; preview(node.id, null); });
      return card;
    }));
    if (!readOnly) syncSelection();
    layout();
    syncControls();
  }
  function toggleSelection(id, checked = !selection.has(id)) {
    if (disabled) return;
    if (editing) finishEdit(editing);
    if (checked) selection.add(id); else selection.delete(id);
    selected = [...selection].at(-1) ?? null;
    syncSelection();
  }
  function setDeleteMode(value) {
    if (disabled) return;
    if (editing) finishEdit(editing);
    deleteMode = value;
    selectMode = true;
    render();
    message(value ? "삭제할 칸을 체크한 뒤 선택 삭제를 눌러 주세요." : "");
  }
  function applyFormat(patch) {
    if (disabled || deleteMode || !selection.size) return;
    if (editing) finishEdit(editing);
    const next = structuredClone(documentValue);
    for (const node of next.nodes) if (selection.has(node.id)) Object.assign(node, patch);
    try { encodeStructure(next); } catch (error) { message(error.message); syncControls(); return; }
    remember(); documentValue = next;
    render(); changed(); message(selection.size + "개 칸의 글자 모양을 바꿨어요.");
  }
  fontSize.addEventListener("change", () => applyFormat({ fontSize: Number(fontSize.value) }));
  bold.addEventListener("click", () => {
    const nodes = documentValue.nodes.filter(({ id }) => selection.has(id));
    if (nodes.length) applyFormat({ bold: !nodes.every((node) => node.bold) });
  });
  deleteToggle.addEventListener("click", () => setDeleteMode(!deleteMode));
  deleteConfirm.addEventListener("click", removeSelected);
  selectAll.addEventListener("click", () => {
    if (disabled) return;
    if (editing) finishEdit(editing);
    const allSelected = selection.size === documentValue.nodes.length;
    selection.clear();
    if (!allSelected) for (const node of documentValue.nodes) selection.add(node.id);
    selected = [...selection].at(-1) ?? null;
    selectMode = true; render();
  });
  selectToggle.addEventListener("click", () => {
    if (disabled) return;
    if (editing) finishEdit(editing);
    selectMode = !selectMode; deleteMode = false;
    if (!selectMode) { selection.clear(); selected = null; }
    render(); message(selectMode ? "체크하거나 빈 공간을 드래그해 칸을 선택하세요." : "");
  });
  undo.addEventListener("click", () => {
    if (disabled || !history.length) return;
    documentValue = history.pop(); textGroup = null; selected = null; deleteMode = false; selectMode = false; selection.clear();
    render(); changed(); message("이전 상태로 되돌렸어요.");
  });
  function boxPoint(event) {
    const rect = stage.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }
  function updateBox(event) {
    if (!boxGesture || event.pointerId !== boxGesture.pointer) return;
    const point = boxPoint(event);
    if (!boxGesture.moved && Math.hypot(point.x - boxGesture.x, point.y - boxGesture.y) < 5) return;
    boxGesture.moved = true;
    selectMode = true;
    const left = Math.min(boxGesture.x, point.x), top = Math.min(boxGesture.y, point.y);
    const right = Math.max(boxGesture.x, point.x), bottom = Math.max(boxGesture.y, point.y);
    Object.assign(marquee.style, { left: left + "px", top: top + "px", width: right - left + "px", height: bottom - top + "px" });
    marquee.hidden = false;
    selection.clear();
    if (boxGesture.additive) for (const id of boxGesture.previous) selection.add(id);
    for (const node of documentValue.nodes) {
      const p = position(node);
      if (p.x < right && p.x + metrics.w > left && p.y < bottom && p.y + metrics.h > top) selection.add(node.id);
    }
    selected = [...selection].at(-1) ?? null;
    syncSelection();
  }
  stage.addEventListener("pointerdown", (event) => {
    if (disabled || readOnly || event.button !== 0 || event.target.closest(".structure-node") || (event.pointerType === "touch" && !selectMode)) return;
    if (editing) finishEdit(editing);
    event.preventDefault();
    const point = boxPoint(event);
    boxGesture = { ...point, pointer: event.pointerId, moved: false, previous: new Set(selection), previousMode: selectMode, additive: event.ctrlKey || event.metaKey || event.shiftKey };
    try { stage.setPointerCapture(event.pointerId); } catch {}
  });
  stage.addEventListener("pointermove", (event) => {
    if (!boxGesture || event.pointerId !== boxGesture.pointer) return;
    event.preventDefault();
    const rect = scroll.getBoundingClientRect();
    if (event.clientX < rect.left + 20) scroll.scrollLeft -= 14;
    else if (event.clientX > rect.right - 20) scroll.scrollLeft += 14;
    if (event.clientY < rect.top + 20) scroll.scrollTop -= 14;
    else if (event.clientY > rect.bottom - 20) scroll.scrollTop += 14;
    updateBox(event);
  }, { passive: false });
  stage.addEventListener("pointerup", (event) => {
    if (!boxGesture || event.pointerId !== boxGesture.pointer) return;
    updateBox(event);
    if (!boxGesture.moved && !boxGesture.additive) { selection.clear(); selected = null; }
    boxGesture = null; marquee.hidden = true;
    try { stage.releasePointerCapture(event.pointerId); } catch {}
    syncSelection();
    message(selection.size ? selection.size + "개 칸을 선택했어요." : "");
  });
  stage.addEventListener("pointercancel", (event) => {
    if (!boxGesture || event.pointerId !== boxGesture.pointer) return;
    selection.clear(); for (const id of boxGesture.previous) selection.add(id);
    selected = [...selection].at(-1) ?? null;
    selectMode = boxGesture.previousMode;
    boxGesture = null; marquee.hidden = true; syncSelection();
  });
  scroll.addEventListener("keydown", (event) => {
    if (readOnly || event.target.tagName === "TEXTAREA") return;
    if (event.key === "Delete" && selection.size) { event.preventDefault(); setDeleteMode(true); }
    if (event.key === "Escape") { event.preventDefault(); selectMode = false; deleteMode = false; selection.clear(); selected = null; render(); }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") { event.preventDefault(); selection.clear(); selectAll.click(); }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") { event.preventDefault(); undo.click(); }
  });
  window.addEventListener("resize", () => { if (!root.hidden) { layout(); syncControls(); } });
  render();
  return {
    getBody: () => encodeStructure(documentValue),
    getDocument: () => structuredClone(documentValue),
    hasContent: () => structureHasContent(documentValue),
    refresh: () => layout(),
    setReadOnly(value) {
      if (value === readOnly) return;
      readOnly = value;
      root.classList.toggle("is-read-only", value);
      render();
    },
    setDisabled(value) { disabled = value; root.inert = value; if (value && editing) finishEdit(editing); syncControls(); },
    load(value) {
      const parsed = typeof value === "string" ? decodeStructure(value) : decodeStructure(encodeStructure(value));
      if (!parsed) throw new Error("구조 메모를 읽을 수 없어요.");
      documentValue = parsed; history = []; selected = null; textGroup = null; deleteMode = false; selectMode = false; selection.clear();
      render(); message(); changed();
    },
    reset() { documentValue = emptyStructure(); history = []; selected = null; textGroup = null; deleteMode = false; selectMode = false; selection.clear(); render(); message(); changed(); },
  };
}
