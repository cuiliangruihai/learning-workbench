import React, { useMemo, useState } from "react";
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
    const [draftListInputs, setDraftListInputs] = useState<Record<string, string>>({});

    const existingKeys = useMemo(
      () => [...Object.keys(properties), ...(reservedKeys ?? [])],
      [properties, reservedKeys],
    );
    const invalidKey = /[:#]/.test(keyQuery) || Boolean(reservedKeys?.includes(keyQuery.trim()));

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

    const handleAddProperty = (rawKey: string) => {
      const key = rawKey.trim();
      if (!key || /[:#]/.test(key) || reservedKeys?.includes(key)) return;
      if (Object.prototype.hasOwnProperty.call(properties, key)) {
        setAddingKey(false);
        setKeyQuery("");
        return;
      }
      onChangeProperties({
        ...properties,
        [key]: defaultValueForKey(key),
      });
      setAddingKey(false);
      setKeyQuery("");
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
            title="编辑 YAML"
            onClick={onEditSource}
          >
            笔记属性
          </button>
        ) : (
          <div className="mw-properties-header">属性</div>
        )}
        <div className="mw-prop-list">
          {Object.entries(properties).map(([key, value]) => {
            const isList = Array.isArray(value) || LIST_KEYS.has(key);
            const isBool = typeof value === "boolean" || key === "human_reviewed";

            return (
              <div key={key} className="mw-prop-row" data-prop-key={key}>
                <span className="mw-prop-key" title={key}>
                  {key}
                </span>
                <div className="mw-prop-value">
                  {isBool ? (
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <input
                        type="checkbox"
                        checked={value === true}
                        aria-label={key}
                        onChange={(ev) => handleBooleanChange(key, ev.target.checked)}
                      />
                      {!onEditSource && <span>{value === true ? "true" : "false"}</span>}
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
                        type="text"
                        className="mw-prop-input"
                        placeholder={onEditSource ? undefined : "添加…"}
                        aria-label={`向 ${key} 添加项`}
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
                type="button"
                className="mw-prop-add-btn"
                onClick={() => {
                  setAddingKey(true);
                  setKeyQuery("");
                }}
              >
                + 添加属性
              </button>
            ) : (
              <div>
                <input
                  type="text"
                  autoFocus
                  className="mw-prop-input"
                  placeholder="属性名…"
                  aria-label="新属性名"
                  aria-invalid={invalidKey}
                  value={keyQuery}
                  onChange={(ev) => setKeyQuery(ev.target.value)}
                  onKeyDown={(ev) => {
                    if (ev.nativeEvent.isComposing) return;
                    if (ev.key === "Enter") {
                      ev.preventDefault();
                      handleAddProperty(keyQuery || suggestions[0] || "");
                    } else if (ev.key === "Escape") {
                      ev.stopPropagation();
                      setAddingKey(false);
                      setKeyQuery("");
                    }
                  }}
                />
                {invalidKey && <span role="alert">请换一个属性名</span>}
                {suggestions.length > 0 && (
                  <ul className="mw-prop-suggestions" role="listbox" aria-label="属性建议">
                    {suggestions.map((suggestion) => (
                      <li key={suggestion} role="option" aria-selected={false}>
                        <button
                          type="button"
                          className="mw-prop-suggestion-item"
                          onMouseDown={(ev) => {
                            ev.preventDefault();
                            handleAddProperty(suggestion);
                          }}
                        >
                          {suggestion}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}
      </section>
    );
  },
);
