import { describe, expect, it } from "vitest";
import {
  TOPIC_PALETTE_DARK,
  TOPIC_PALETTE_LIGHT,
  applyTheme,
  resolveTheme,
  topicColor,
  topicColorIndex,
} from "@/design-system";
import {
  KNOWLEDGE_CORE_PROPERTIES,
  classifyCommentLine,
  computeDisplayMathScale,
  detectIndentStep,
  findCommentsInLine,
  fitDisplayMath,
  formatCodeLangLabel,
  getPropertySuggestions,
  hasInlineComment,
  isKnowledgeRootNote,
  parseCalloutBlock,
  parseEmbedSyntax,
  parseFencedCodeBlocks,
  parseImageSyntax,
  parseMultiColumnBlock,
  parseStructuralTable,
  parseWikiLink,
  renderCodeBlockHtml,
  renderMarkdownToHtml,
  renderMath,
  scopeInlineSvg,
  serializeFrontmatter,
  splitFrontmatter,
  splitIndentGuides,
  updateFrontmatter,
} from "../markdownSyntax";

describe("Design system theme & 12-color topic palette", () => {
  it("exports 12 light and dark topic colors with deterministic hashing", () => {
    expect(TOPIC_PALETTE_LIGHT).toHaveLength(12);
    expect(TOPIC_PALETTE_DARK).toHaveLength(12);
    const idxA = topicColorIndex("微积分");
    const idxB = topicColorIndex("#微积分");
    expect(idxA).toBe(idxB);
    expect(idxA).toBeGreaterThanOrEqual(0);
    expect(idxA).toBeLessThan(12);
    expect(topicColor("微积分", "light")).toBe(TOPIC_PALETTE_LIGHT[idxA]);
    expect(topicColor("微积分", "dark")).toBe(TOPIC_PALETTE_DARK[idxA]);
    expect(topicColor("微积分")).toContain(`--mw-topic-${idxA}`);
  });

  it("applies light, dark, and system themes to root element", () => {
    const el = document.createElement("div");
    expect(applyTheme("dark", el)).toBe("dark");
    expect(el.classList.contains("theme-dark")).toBe(true);
    expect(el.classList.contains("theme-light")).toBe(false);
    expect(el.dataset.theme).toBe("dark");

    expect(applyTheme("light", el)).toBe("light");
    expect(el.classList.contains("theme-light")).toBe(true);
    expect(el.classList.contains("theme-dark")).toBe(false);

    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });
});

describe("Frontmatter splitter, serializer & knowledge/ property suggestions", () => {
  it("splits YAML frontmatter, preserves lineOffset, and serializes back cleanly", () => {
    const md = [
      "---",
      "tags:",
      "  - 微积分",
      "  - 曲线积分",
      "human_reviewed: true",
      "cssclasses:",
      "  - eda-center-summary",
      "---",
      "## 标题",
      "正文",
    ].join("\n");

    const split = splitFrontmatter(md);
    expect(split.hasFrontmatter).toBe(true);
    expect(split.lineOffset).toBe(8);
    expect(split.properties.tags).toEqual(["微积分", "曲线积分"]);
    expect(split.properties.human_reviewed).toBe(true);
    expect(split.properties.cssclasses).toEqual(["eda-center-summary"]);
    expect(split.body).toBe("## 标题\n正文");

    const serialized = serializeFrontmatter(split.properties);
    expect(serialized).toContain("human_reviewed: true");
    expect(serialized).toContain("  - 微积分");

    const updated = updateFrontmatter(md, {
      ...split.properties,
      human_reviewed: false,
      aliases: ["曲线积分笔记"],
    });
    const reSplit = splitFrontmatter(updated);
    expect(reSplit.properties.human_reviewed).toBe(false);
    expect(reSplit.properties.aliases).toEqual(["曲线积分笔记"]);
    expect(reSplit.body).toBe("## 标题\n正文");
  });

  it("suggests ONLY unused core keys when blank in knowledge/ root notes, and searches allProperties when typing", () => {
    const allProperties = [
      "tags",
      "human_reviewed",
      "aliases",
      "cssclasses",
      "author",
      "source_url",
      "custom_topic",
      "reviewed_at",
    ];

    expect(isKnowledgeRootNote("knowledge/积分理解.md")).toBe(true);
    expect(isKnowledgeRootNote("knowledge/assets/diagram.md")).toBe(false);
    expect(isKnowledgeRootNote("book/calculus.md")).toBe(false);

    // Blank query in knowledge/ root with tags & human_reviewed already present
    const blankUnused = getPropertySuggestions({
      notePath: "knowledge/积分理解.md",
      existingKeys: ["tags", "human_reviewed"],
      query: "",
      allProperties,
    });
    expect(blankUnused).toEqual(["aliases", "cssclasses"]);

    // Blank query in knowledge/ root with no existing keys -> all 4 core properties only
    const blankAllCore = getPropertySuggestions({
      notePath: "knowledge/新笔记.md",
      existingKeys: [],
      query: "",
      allProperties,
    });
    expect(blankAllCore).toEqual([...KNOWLEDGE_CORE_PROPERTIES]);

    // Typing a query searches allProperties (excluding already-present keys)
    const typed = getPropertySuggestions({
      notePath: "knowledge/积分理解.md",
      existingKeys: ["tags", "human_reviewed"],
      query: "re",
      allProperties,
    });
    expect(typed).toEqual(["reviewed_at"]);

    const typedSource = getPropertySuggestions({
      notePath: "knowledge/积分理解.md",
      existingKeys: ["tags"],
      query: "source",
      allProperties,
    });
    expect(typedSource).toEqual(["source_url"]);

    // Non-knowledge root note with blank query searches allProperties
    const nonKnowledge = getPropertySuggestions({
      notePath: "book/notes.md",
      existingKeys: ["tags"],
      query: "",
      allProperties,
    });
    expect(nonKnowledge).toContain("author");
    expect(nonKnowledge).toContain("source_url");
    expect(nonKnowledge).not.toContain("tags");
  });
});

describe("Structural tables (|| row headers, ^ rowspan, < colspan, headerless, escapes)", () => {
  it("parses headerless structural table with || row_header and ^ rowspan (vault EDA format)", () => {
    const lines = [
      "| ---             || ---            | ---                                                |",
      "| 数值 × 数值      | 散点图         | 看点的位置                                         |",
      "| 分类型 × 数值    | 箱线图         | 看哪组中位数更高                                   |",
      "| ^                | 小提琴图       | 看人主要挤在哪一段                                 |",
      "| ^                | 柱状图         | 看每组的均值差多少                                 |",
      "| 分类型 × 分类型  | 分组比例柱状图 | 看各组里订阅的人占多少                             |",
    ];

    const parsed = parseStructuralTable(lines, 0);
    expect(parsed).not.toBeNull();
    const { table } = parsed!;
    expect(table.hasColumnHeader).toBe(false);
    expect(table.rowHeaderColumns).toEqual([0]);
    expect(table.bodyRows).toHaveLength(5);

    // Row 1 col 0 merges rows 1, 2, 3 -> rowspan = 3
    expect(table.bodyRows[1][0].isRowHeader).toBe(true);
    expect(table.bodyRows[1][0].rowspan).toBe(3);
    expect(table.bodyRows[2][0].mergedInto).toEqual({ row: 1, col: 0 });
    expect(table.bodyRows[3][0].mergedInto).toEqual({ row: 1, col: 0 });

    const { html } = renderMarkdownToHtml(lines.join("\n"));
    expect(html).toContain('class="structural-tables-table is-headerless"');
    expect(html).toContain('data-structural-role="row_header"');
    expect(html).toContain('rowspan="3"');
    expect(html).not.toContain("<thead>");
  });

  it("supports < leftward colspan, 2x2 rectangular merges, and literal \\^ and \\< escapes", () => {
    const md = [
      "| A | B | C |",
      "| --- | :---: | ---: |",
      "| Wide | < | Single |",
      "| ^ | < | Next |",
      "| \\^ | \\< | Literal \\| Pipe |",
    ].join("\n");

    const parsed = parseStructuralTable(md.split("\n"), 0);
    expect(parsed).not.toBeNull();
    const { table } = parsed!;
    expect(table.hasColumnHeader).toBe(true);
    expect(table.alignments).toEqual([null, "center", "right"]);

    // 2x2 merged block at body[0][0]
    expect(table.bodyRows[0][0].colspan).toBe(2);
    expect(table.bodyRows[0][0].rowspan).toBe(2);
    expect(table.bodyRows[0][1].mergedInto).toEqual({ row: 0, col: 0 });
    expect(table.bodyRows[1][0].mergedInto).toEqual({ row: 0, col: 0 });
    expect(table.bodyRows[1][1].mergedInto).toEqual({ row: 0, col: 0 });

    // Literal escapes do NOT merge
    expect(table.bodyRows[2][0].text).toBe("^");
    expect(table.bodyRows[2][0].mergedInto).toBeNull();
    expect(table.bodyRows[2][1].text).toBe("<");
    expect(table.bodyRows[2][1].mergedInto).toBeNull();
    expect(table.bodyRows[2][2].text).toBe("Literal | Pipe");

    const { html } = renderMarkdownToHtml(md);
    expect(html).toContain('colspan="2"');
    expect(html).toContain('rowspan="2"');
    expect(html).toContain(">^<");
    expect(html).toContain(">&lt;<");
  });
});

describe("Multi-column parser (%% col-start / col-break / col-end %%)", () => {
  it("parses vault 62/38 image+formula multi-column block with automatic vertical math centering", () => {
    const md = [
      "%% col-start:b:transparent,sb:0 %%",
      "",
      "%% col-break:62,b:transparent,sb:0 %%",
      "",
      "![Sigmoid 曲线与分类场景](assets/Sigmoid函数.svg)",
      "",
      "%% col-break:38,b:transparent,sb:0 %%",
      "",
      "$$\\sigma(z)=\\frac{1}{1+e^{-z}}$$",
      "",
      "%% col-end %%",
    ].join("\n");

    const parsed = parseMultiColumnBlock(md.split("\n"), 0);
    expect(parsed).not.toBeNull();
    expect(parsed!.block.showBorder).toBe(false);
    expect(parsed!.block.columns).toHaveLength(2);
    expect(parsed!.block.columns[0].weight).toBe(62);
    expect(parsed!.block.columns[1].weight).toBe(38);
    expect(parsed!.block.columns[1].centerMath).toBe(true);

    const { html } = renderMarkdownToHtml(md);
    expect(html).toContain("columns-container");
    expect(html).toContain("--mw-col-weight:62");
    expect(html).toContain("--mw-col-weight:38");
    expect(html).toContain("mw-col-math-centered");
    expect(html).toContain("katex");
  });

  it("handles two-column blocks without a leading col-break before column 0", () => {
    const md = [
      "%% col-start:sb:1 %%",
      "Left text",
      "%% col-break:40 %%",
      "Right text",
      "%% col-end %%",
    ].join("\n");

    const parsed = parseMultiColumnBlock(md.split("\n"), 0);
    expect(parsed).not.toBeNull();
    expect(parsed!.block.showBorder).toBe(true);
    expect(parsed!.block.columns).toHaveLength(2);
    expect(parsed!.block.columns[0].weight).toBe(60);
    expect(parsed!.block.columns[1].weight).toBe(40);
  });
});

describe("Wrap-around images & media embeds", () => {
  it("parses right/left wrap-around image syntax and plain images", () => {
    const rightImg = parseImageSyntax("曲线固定时|right|45%", "assets/curve.svg");
    expect(rightImg.alt).toBe("曲线固定时");
    expect(rightImg.wrapAlign).toBe("right");
    expect(rightImg.wrapWidthPercent).toBe(45);

    const leftShort = parseImageSyntax("left|40%", "assets/fig.svg");
    expect(leftShort.alt).toBe("");
    expect(leftShort.wrapAlign).toBe("left");
    expect(leftShort.wrapWidthPercent).toBe(40);

    const plain = parseImageSyntax("普通图片", "assets/pic.png");
    expect(plain.wrapAlign).toBeNull();
    expect(plain.wrapWidthPercent).toBeNull();
    expect(plain.alt).toBe("普通图片");

    const { html, assets } = renderMarkdownToHtml(
      "![曲线固定时|right|45%](assets/curve.svg)设 $L$ 是一条曲线。",
    );
    expect(html).toContain('class="mw-wrap-figure image-embed"');
    expect(html).toContain('data-wrap-align="right"');
    expect(html).toContain('data-wrap-width="45"');
    expect(assets).toContain("assets/curve.svg");
  });

  it("parses ![[embed]] for video, audio, svg, image, and notes", () => {
    expect(parseEmbedSyntax("knowledge/assets/demo.mp4").kind).toBe("video");
    expect(parseEmbedSyntax("audio/clip.mp3").kind).toBe("audio");
    expect(parseEmbedSyntax("assets/relu.svg|right|50%")).toMatchObject({
      kind: "svg",
      wrapAlign: "right",
      wrapWidthPercent: 50,
    });
    expect(parseEmbedSyntax("photo.png|320")).toMatchObject({
      kind: "image",
      pixelWidth: 320,
    });

    const { html } = renderMarkdownToHtml("![[knowledge/assets/demo.mp4]]\n\n![[sound.mp3]]");
    expect(html).toContain("<video ");
    expect(html).toContain("<audio ");
  });
});

describe("Callouts (Josh variants + |dashed + collapsible)", () => {
  it("parses callout header with metadata, fold flag, and nested body", () => {
    const md = [
      "> [!example|dashed]- 手算 Softmax",
      "> $$\\operatorname{softmax}(2,1,0)$$",
      "> - 第一项",
    ].join("\n");

    const parsed = parseCalloutBlock(md.split("\n"), 0);
    expect(parsed).not.toBeNull();
    expect(parsed!.header).toEqual({
      type: "example",
      metadata: "dashed",
      fold: "-",
      title: "手算 Softmax",
    });

    const { html } = renderMarkdownToHtml(md);
    expect(html).toContain('data-callout="example"');
    expect(html).toContain('data-callout-metadata="dashed"');
    expect(html).toContain("is-collapsible is-collapsed");
    expect(html).toContain("手算 Softmax");
    expect(html).toContain("katex");
  });
});

describe("Codeblock 6-step rainbow indent guides", () => {
  it("detects 4-space, 2-space, and 3-space indent steps and cycles 6 rainbow levels", () => {
    expect(detectIndentStep(["def f():", "    if True:", "        return 1"])).toBe(4);
    expect(detectIndentStep(["function f() {", "  if (ok) {", "    return 1;", "  }", "}"])).toBe(
      2,
    );
    expect(detectIndentStep(["a", "   b", "      c"])).toBe(3);

    const deepLine = "  ".repeat(7) + "x = 1";
    const chunks = splitIndentGuides(deepLine, 2);
    expect(chunks.map((c) => c.level)).toEqual([1, 2, 3, 4, 5, 6, 1]);

    expect(formatCodeLangLabel("py")).toBe("Python");
    expect(formatCodeLangLabel("ts")).toBe("TS");
    expect(formatCodeLangLabel("text")).toBe("");
  });

  it("skips mermaid, math, dataview, and col codeblocks while decorating normal languages", () => {
    const lines = [
      "```python",
      "def f():",
      "    return 1",
      "```",
      "```mermaid",
      "graph TD",
      "    A --> B",
      "```",
    ];
    const blocks = parseFencedCodeBlocks(lines);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].skip).toBe(false);
    expect(blocks[0].langLabel).toBe("Python");
    expect(blocks[1].skip).toBe(true);

    const pyHtml = renderCodeBlockHtml("def f():\n    if True:\n        return 1", "python");
    expect(pyHtml).toContain("mw-codeblock-header");
    expect(pyHtml).toContain("Python");
    expect(pyHtml).toContain("mw-indent mw-indent-1");
    expect(pyHtml).toContain("mw-indent mw-indent-2");

    const mermaidHtml = renderCodeBlockHtml("graph TD\n    A --> B", "mermaid");
    expect(mermaidHtml).not.toContain("mw-indent-1");
  });
});

describe("Markdown comments (standalone block vs inline superscript)", () => {
  it("distinguishes standalone comments from inline annotations and ignores backtick code spans", () => {
    expect(classifyCommentLine("%% 独立注释 %%")).toBe("block");
    expect(classifyCommentLine("正文内容 %% 行内角标 %%")).toBe("inline");
    expect(hasInlineComment("正文内容 %% 行内角标 %%")).toBe(true);
    expect(hasInlineComment("%% 独立注释 %%")).toBe(false);
    expect(hasInlineComment("代码里 `%% 不是注释 %%` 忽略")).toBe(false);
    expect(findCommentsInLine("代码 `%% nope %%` 和 %% real %%")).toHaveLength(1);
    expect(findCommentsInLine("转义 \\%% not \\%%")).toHaveLength(0);

    const { html } = renderMarkdownToHtml(
      "%% 独立块注释 %%\n\n这是一个概念 %% 补充角标 %% 的说明。",
    );
    expect(html).toContain('class="mw-block-comment"');
    expect(html).toContain('<sup class="mw-inline-comment-sup">补充角标</sup>');
  });
});

describe("KaTeX rendering, fitDisplayMath & WikiLinks", () => {
  it("renders inline and display KaTeX safely and clamps fitDisplayMath scale to [0.75, 1.25]", () => {
    const inlineHtml = renderMath("x^2 + y^2 = 1", false);
    expect(inlineHtml).toContain("katex");

    const brokenHtml = renderMath("\\unknowncommand{", true);
    expect(brokenHtml).toContain("katex");

    expect(computeDisplayMathScale(500, 1000)).toBe(0.75);
    expect(computeDisplayMathScale(1000, 500)).toBe(1.25);
    expect(computeDisplayMathScale(400, 400)).toBe(1);
    expect(computeDisplayMathScale(450, 400)).toBe(1.12);

    // DOM fitDisplayMath test with mocked element geometry
    const root = document.createElement("div");
    const block = document.createElement("div");
    block.className = "mw-math-block";
    Object.defineProperty(block, "clientWidth", { value: 300 });
    const katexEl = document.createElement("span");
    katexEl.className = "katex";
    katexEl.getBoundingClientRect = () => ({
      width: 600,
      height: 40,
      top: 0,
      left: 0,
      right: 600,
      bottom: 40,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    block.appendChild(katexEl);
    root.appendChild(block);

    expect(fitDisplayMath(root)).toBe(1);
    expect(block.style.getPropertyValue("--math-reading-scale")).toBe("0.75");
  });

  it("parses WikiLinks [[Target#Heading|Alias]] and emits data-wikilink attributes", () => {
    expect(parseWikiLink("神经网络训练技巧#权重初始化|权重初始化")).toEqual({
      raw: "[[神经网络训练技巧#权重初始化|权重初始化]]",
      target: "神经网络训练技巧",
      heading: "权重初始化",
      alias: "权重初始化",
      displayText: "权重初始化",
    });

    const { html } = renderMarkdownToHtml("参考 [[定积分与可积性#定义|定积分]] 与 [[格林公式]]。");
    expect(html).toContain('data-wikilink-target="定积分与可积性"');
    expect(html).toContain('data-wikilink-heading="定义"');
    expect(html).toContain(">定积分</a>");
    expect(html).toContain('data-wikilink-target="格林公式"');
  });

  it("handles empty first header cell and unescaped wikilink alias inside tables", () => {
    const md = [
      "| | 第一类 | 第二类 |",
      "| --- | --- | --- |",
      "| [[曲线积分|弧长]] | $f\\,ds$ | $(\\mathbf F\\cdot\\mathbf T)\\,ds$ |",
    ].join("\n");
    const parsed = parseStructuralTable(md.split("\n"), 0);
    expect(parsed).not.toBeNull();
    expect(parsed!.table.columnCount).toBe(3);
    expect(parsed!.table.headerRows[0][0].text).toBe("");
    expect(parsed!.table.bodyRows[0][0].text).toBe("[[曲线积分|弧长]]");

    const { html } = renderMarkdownToHtml(md);
    expect(html).toContain('data-wikilink-target="曲线积分"');
    expect(html).toContain(">弧长</a>");
  });

  it("scopes inline SVG theme variables for .theme-dark override and strips unsafe scripts", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>evil()</script><style>:root { --ink: #2d3142; } @media (prefers-color-scheme: dark) { :root { --ink: #eeeeec; } }</style><path stroke="var(--ink)"/></svg>`;
    const scoped = scopeInlineSvg(svg, "relu-1");
    expect(scoped).not.toContain("<script>");
    expect(scoped).not.toContain("onload");
    expect(scoped).toContain('data-mw-svg-scope="relu-1"');
    expect(scoped).toContain('[data-mw-svg-scope="relu-1"] { --ink: #2d3142; }');
    expect(scoped).toContain('.theme-dark  [data-mw-svg-scope="relu-1"] { --ink: #eeeeec; }');
  });
});
