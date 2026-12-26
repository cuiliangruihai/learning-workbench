---
status: accepted
---
# ADR-0002：前端采用热路径隔离架构（CodeMirror 6 + KaTeX + Canvas 2D + React 19 外壳）

UI 壳层使用 React 19 + TypeScript + Zustand（原子选择器），但严格将所有高频交互热路径隔离在 React 协调器之外。

## Consequences

- 实时预览编辑、行内 Diff、文字来源着色、闪卡实时标记、彩虹缩进与 `/` 补全全部作为 CodeMirror 6 原生扩展运行，目标键入到绘制延迟 `<= 8ms`。
- 数学公式默认采用同步 KaTeX 渲染，避免 MathJax 异步排版引起的页面抖动。
- 蜂巢拖拽、无界主题图谱与关系画布采用独立 rAF / GPU `transform` 或 Canvas 2D 驱动，确保 120fps。
- React 19 使官方 `@excalidraw/excalidraw` 零封装直接嵌入，并最大化多 Agent 并行开发确定性。
