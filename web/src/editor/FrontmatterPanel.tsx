import React, { useId, useMemo, useRef, useState } from "react";
import { isCoarsePointer, restoreFocus } from "@/design-system";
import { getPropertySuggestions, type FrontmatterValue } from "./frontmatter";

export interface FrontmatterPanelProps {
  notePath: string;
  properties: Record<string, FrontmatterValue>;
  allProperties: readonly string[];
  reservedKeys?: readonly string[];
  onEditSource?: () => void;
  onChangeProperties: (next: Record<string, FrontmatterValue>) => void;
}

function listItems(value: FrontmatterValue) {
  return Array.isArray(value) ? value : typeof value === "string" && value ? [value] : [];
}

const LIST_KEYS = new Set(["tags", "aliases", "cssclasses"]);

function defaultValueForKey(key: string): FrontmatterValue {
  if (key === "human_reviewed") return false;
  if (LIST_KEYS.has(key)) return [];
  return "";
}

export const FrontmatterPanel: React.FC<FrontmatterPanelProps> = React.memo(
  function FrontmatterPanel({
    notePath,
    properties,
    allProperties,
    reservedKeys,
    onEditSource,
    onChangeProperties,
  }) {
    const [addingKey, setAddingKey] = useState(false);
    const [keyQuery, setKeyQuery] = useState("");
    const [keyError, setKeyError] = useState("");
    const [activeSuggestionIdx, setActiveSuggestionIdx] = useState(-1);
    const [draftListInputs, setDraftListInputs] = useState<Record<string, string>>({});
    const baseId = useId();
    const addBtnRef = useRef<HTMLButtonElement | null>(null);
    const keyInputRef = useRef<HTMLInputElement | null>(null);

    const existingKeys = useMemo(
      () => [...Object.keys(properties), ...(reservedKeys ?? [])],
      [properties, reservedKeys],
    );
    const validateKey = (raw: string): string => {
      if (/[:#]/.test(raw)) {
        return "属性名不能包含 : 或 #，删去后重试。";
      }
      if (reservedKeys?.includes(raw.trim())) {
        return `「${raw.trim()}」已在源码中定义，换其他名称或直接编辑源码。`;
      }
      return "";
    };
    const liveKeyError = validateKey(keyQuery);
    const displayedKeyError = keyError || liveKeyError;
    const keyErrorId = `${baseId}-key-error`;
    const listId = `${baseId}-suggestions`;

    const suggestions = useMemo(
      () =>
        getPropertySuggestions({
          notePath,
          existingKeys,
          query: keyQuery,
          allProperties,
        }),
      [notePath, existingKeys, keyQuery, allProperties],
    );

    const closeAddKey = () => {
      setAddingKey(false);
      setKeyQuery("");
      setKeyError("");
      setActiveSuggestionIdx(-1);
      window.requestAnimationFrame(() => restoreFocus(addBtnRef.current));
    };

    const handleAddProperty = (rawKey: string) => {
      const key = rawKey.trim();
      const validationMsg = validateKey(rawKey);
      if (validationMsg) {
        setKeyError(validationMsg);
        keyInputRef.current?.focus();
        return;
      }
      if (!key) {
        setKeyError("输入属性名后再添加。");
        keyInputRef.current?.focus();
        return;
      }
      if (Object.prototype.hasOwnProperty.call(properties, key)) {
        closeAddKey();
        return;
      }
      onChangeProperties({
        ...properties,
        [key]: defaultValueForKey(key),
      });
      closeAddKey();
    };

    const handleBooleanChange = (key: string, checked: boolean) => {
      onChangeProperties({ ...properties, [key]: checked });
    };

    const handleScalarChange = (key: string, nextVal: string) => {
      onChangeProperties({ ...properties, [key]: nextVal });
    };

    const handleRemoveListItem = (key: string, idx: number) => {
      const current = listItems(properties[key]);
      const next = current.filter((_, i) => i !== idx);
      onChangeProperties({ ...properties, [key]: next });
    };

    const handleAddListItem = (key: string) => {
      const raw = (draftListInputs[key] ?? "").trim();
      if (!raw) return;
      const cleaned = key === "tags" ? raw.replace(/^#/, "") : raw;
      const current = listItems(properties[key]);
      if (!current.includes(cleaned)) {
        onChangeProperties({ ...properties, [key]: [...current, cleaned] });
      }
      setDraftListInputs((prev) => ({ ...prev, [key]: "" }));
    };

    const handleDeleteKey = (key: string) => {
      const next = { ...properties };
      delete next[key];
      onChangeProperties(next);
    };

    return (
      <section className="mw-properties" aria-label="笔记属性" data-testid="frontmatter-panel">
        {onEditSource ? (
          <button
            type="button"
            className="mw-properties-header"
            title="编辑属性源码"
            onClick={onEditSource}
          >
            笔记属性
          </button>
        ) : (
          <div className="mw-properties-header">笔记属性</div>
        )}
        <div className="mw-prop-list">
          {Object.entries(properties).map(([key, value]) => {
            const isList = Array.isArray(value) || LIST_KEYS.has(key);
            const isBool = typeof value === "boolean" || key === "human_reviewed";
            const inputId = `${baseId}-prop-${key}`;

            return (
              <div key={key} className="mw-prop-row" data-prop-key={key}>
                <label className="mw-prop-key" htmlFor={inputId} title={key}>
                  {key}
                </label>
                <div className="mw-prop-value">
                  {isBool ? (
                    <label className="mw-prop-bool-label">
                      <input
                        id={inputId}
                        type="checkbox"
                        checked={value === true}
                        aria-label={key}
                        onChange={(ev) => handleBooleanChange(key, ev.target.checked)}
                      />
                    </label>
                  ) : isList ? (
                    <>
                      {listItems(value).map((item, idx) => (
                        <span key={`${item}-${idx}`} className="mw-prop-chip">
                          {item}
                          <button
                            type="button"
                            className="mw-prop-chip-remove"
                            aria-label={`移除 ${item}`}
                            onClick={() => handleRemoveListItem(key, idx)}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                      <input
                        id={inputId}
                        type="text"
                        className="mw-prop-input"
                        placeholder={onEditSource ? undefined : "输入新项"}
                        aria-label={`添加 ${key} 项`}
                        value={draftListInputs[key] ?? ""}
                        onChange={(ev) =>
                          setDraftListInputs((prev) => ({ ...prev, [key]: ev.target.value }))
                        }
                        onKeyDown={(ev) => {
                          if (ev.key === "Enter" && !ev.nativeEvent.isComposing) {
                            ev.preventDefault();
                            handleAddListItem(key);
                          }
                        }}
                      />
                    </>
                  ) : (
                    <input
                      id={inputId}
                      type="text"
                      className="mw-prop-input"
                      aria-label={key}
                      value={value === null ? "" : String(value)}
                      onChange={(ev) => handleScalarChange(key, ev.target.value)}
                    />
                  )}
                  <button
                    type="button"
                    className="mw-prop-chip-remove"
                    aria-label={`删除属性 ${key}`}
                    title="删除属性"
                    onClick={() => handleDeleteKey(key)}
                  >
                    ×
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {!onEditSource && (
          <div className="mw-prop-add-wrap">
            {!addingKey ? (
              <button
                ref={addBtnRef}
                type="button"
                className="mw-prop-add-btn"
                onClick={() => {
                  setAddingKey(true);
                  setKeyQuery("");
                  setKeyError("");
                  setActiveSuggestionIdx(-1);
                  if (!isCoarsePointer()) {
                    window.requestAnimationFrame(() => keyInputRef.current?.focus());
                  }
                }}
              >
                + 添加属性
              </button>
            ) : (
              <div>
                <input
                  ref={keyInputRef}
                  type="text"
                  aria-expanded={suggestions.length > 0}
                  aria-controls={suggestions.length > 0 ? listId : undefined}
                  aria-autocomplete="list"
                  aria-activedescendant={
                    activeSuggestionIdx >= 0 ? `${listId}-${activeSuggestionIdx}` : undefined
                  }
                  className="mw-prop-input"
                  placeholder="例如 tags"
                  aria-label="新属性名"
                  aria-invalid={displayedKeyError ? true : undefined}
                  aria-describedby={keyErrorId}
                  value={keyQuery}
                  onChange={(ev) => {
                    const next = ev.target.value;
                    setKeyQuery(next);
                    setActiveSuggestionIdx(-1);
                    if (keyError) setKeyError(validateKey(next));
                  }}
                  onKeyDown={(ev) => {
                    if (ev.nativeEvent.isComposing) return;
                    if (ev.key === "ArrowDown" && suggestions.length > 0) {
                      ev.preventDefault();
                      setActiveSuggestionIdx((idx) => (idx + 1) % suggestions.length);
                    } else if (ev.key === "ArrowUp" && suggestions.length > 0) {
                      ev.preventDefault();
                      setActiveSuggestionIdx((idx) =>
                        idx <= 0 ? suggestions.length - 1 : idx - 1,
                      );
                    } else if (ev.key === "Enter") {
                      ev.preventDefault();
                      const picked =
                        activeSuggestionIdx >= 0 ? suggestions[activeSuggestionIdx] : undefined;
                      handleAddProperty(picked ?? (keyQuery || suggestions[0] || ""));
                    } else if (ev.key === "Escape") {
                      ev.stopPropagation();
                      closeAddKey();
                    }
                  }}
                />
                <span
                  id={keyErrorId}
                  className={`wb-field-feedback${displayedKeyError ? " is-error" : ""}`}
                  role={displayedKeyError ? "alert" : undefined}
                >
                  {displayedKeyError}
                </span>
                {suggestions.length > 0 && (
                  <div
                    id={listId}
                    className="mw-prop-suggestions"
                    role="listbox"
                    aria-label="属性建议"
                  >
                    {suggestions.map((suggestion, idx) => (
                      <button
                        key={suggestion}
                        id={`${listId}-${idx}`}
                        type="button"
                        className={`mw-prop-suggestion-item${idx === activeSuggestionIdx ? " is-selected" : ""}`}
                        onMouseDown={(ev) => {
                          ev.preventDefault();
                          handleAddProperty(suggestion);
                        }}
                        onClick={() => handleAddProperty(suggestion)}
                      >
                        {suggestion}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>
    );
  },
);
