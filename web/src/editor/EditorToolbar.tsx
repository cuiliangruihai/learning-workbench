import { useEffect, useId, useRef, useState } from "react";
import { isCoarsePointer } from "@/design-system";
import {
  Bold,
  Code,
  FileCode,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  Italic,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  ListTree,
  Plus,
  Quote,
  Search,
  Sigma,
  SquareFunction,
  Strikethrough,
  Table2,
} from "lucide-react";
import type { EditorView } from "@codemirror/view";
import { applyFormat, type Format } from "./formatting";
import "./editorTools.css";

const tools = [
  ["bold", "加粗", Bold, "B"],
  ["italic", "斜体", Italic, "I"],
  ["highlight", "高亮", Highlighter, "Alt Shift L"],
  ["inlineCode", "行内代码", Code],
  ["link", "链接", Link2],
  ["task", "任务列表", ListChecks],
  ["h1", "一级标题", Heading1],
  ["h2", "二级标题", Heading2],
  ["h3", "三级标题", Heading3],
  ["bullet", "无序列表", List],
  ["ordered", "有序列表", ListOrdered],
  ["quote", "引用", Quote],
  ["strike", "删除线", Strikethrough],
  ["code", "代码块", FileCode],
  ["table", "表格", Table2],
  ["formula", "行内公式", SquareFunction],
  ["math", "公式块", Sigma],
] as const;

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const mod = isMac ? "⌘" : "Ctrl+";
function shortcut(key?: string) {
  if (!key) return "";
  if (key === "Alt Shift L") return isMac ? "⌥⇧L" : "Alt+Shift+L";
  return key.length === 1 ? mod + key : key;
}

interface Props {
  viewRef: React.RefObject<EditorView | null>;
  live: boolean;
  railOpen: boolean;
  toggleRail: () => void;
  searchOpen: boolean;
  toggleSearch: () => void;
}

export function EditorToolbar({
  viewRef,
  live,
  railOpen,
  toggleRail,
  searchOpen,
  toggleSearch,
}: Props) {
  const [open, setOpen] = useState(false);
  const formatsMenuId = useId();
  const direct = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = direct.current;
    if (!element) return;
    const measure = () => setCompact(getComputedStyle(element).display === "none");
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [live]);

  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!menu.current?.contains(e.target as Node) && !trigger.current?.contains(e.target as Node))
        setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    if (isCoarsePointer()) {
      menu.current?.focus({ preventScroll: true });
    } else {
      menu.current?.querySelector("button")?.focus({ preventScroll: true });
    }
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);

  function format(key: Format) {
    setOpen(false);
    if (viewRef.current) applyFormat(viewRef.current, key);
  }

  return (
    <div
      className="ce-tools"
      role="toolbar"
      aria-label="笔记工具"
      onKeyDown={(e) => {
        if (!open || e.nativeEvent.isComposing) return;
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
        if (!menu.current || !["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
        e.preventDefault();
        const buttons = Array.from(menu.current.querySelectorAll("button"));
        const selected = buttons.findIndex((b) => b === document.activeElement);
        const index =
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? buttons.length - 1
              : (selected + (e.key === "ArrowUp" ? -1 : 1) + buttons.length) % buttons.length;
        buttons[index].focus();
      }}
    >
      {live && (
        <>
          <div className="ce-direct" ref={direct}>
            {tools.slice(0, 6).map(([key, label, Icon, hint]) => (
              <button
                key={key}
                type="button"
                aria-label={label}
                title={hint ? `${label}（${shortcut(hint)}）` : label}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => format(key)}
              >
                <Icon size={16} />
              </button>
            ))}
          </div>
          <button
            type="button"
            ref={trigger}
            aria-label="格式与插入"
            title="格式与插入"
            aria-expanded={open}
            aria-controls={open ? formatsMenuId : undefined}
            onClick={() => setOpen(!open)}
          >
            <Plus size={17} aria-hidden="true" />
          </button>
          {open && (
            <div
              id={formatsMenuId}
              ref={menu}
              tabIndex={-1}
              className="ce-formats"
              role="group"
              aria-label="格式与插入"
            >
              {(compact ? tools : tools.slice(6)).map(([key, label, Icon, hint]) => (
                <button key={key} type="button" aria-label={label} onClick={() => format(key)}>
                  <Icon size={15} />
                  {label}
                  {hint && <span>{shortcut(hint)}</span>}
                </button>
              ))}
            </div>
          )}
          <i aria-hidden="true" />
          <button
            type="button"
            aria-label="查找和替换"
            title={`查找和替换（${mod}F）`}
            aria-pressed={searchOpen}
            onClick={toggleSearch}
          >
            <Search size={16} />
          </button>
        </>
      )}
      <button
        type="button"
        aria-label="目录和属性"
        title="目录和属性"
        aria-expanded={railOpen}
        onClick={toggleRail}
      >
        <ListTree size={17} />
      </button>
    </div>
  );
}
