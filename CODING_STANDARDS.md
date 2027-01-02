# 审查规范

## 前端页面与文案

本节适用于所有前端页面与交互面板，不限于首页。界面以极简、低噪声为默认标准：逐句审查，删掉后不影响识别内容、判断状态或执行操作的文字一律不写。

### 只保留有作用的文字

界面文字只用于：命名模块或项目、呈现真实数据、触发操作、反馈关键状态变化、给出错误恢复动作。

### 明确禁止的废话

- **操作教导与显而易见的占位提示**：不写「在四线格内用数位板手写英文单词，停笔自动识别」「点击下方按钮开始……」这类引导句。画布、格线、输入框和按钮本身已足以表意，宁可留白也不填提示字。
- **技术实现说明与能力自夸**：不在主界面、卡片或底栏出现「本机离线 Apple Vision 识别 · 保留真实拼写错误」「采用某某引擎」等原理或卖点文案。实现细节、数据归属、计数口径与连接方式只放进设置、按需提示或文档。
- **装饰性副标题、口号与重复解释**：不给已清楚的标题再配一句解释性副标题，不重复展示正常状态，能用图标、数值或视觉形态表达的不再补长句。

### 精简底线

错误提示应直接说明恢复动作（如启动项目、修改地址或重试）。精简后仍须能辨认当前状态并找到下一步。

### 平铺单层布局

- **最多一层容器框**：同一视觉区域只允许平铺的一层带边框或独立底色的容器，直接铺在页面底色上。
- **禁止框中套框**：不用外层大框包裹内层卡片、图表框、摘要框或子项框。容器内部需要分隔时，只用留白、字号层级或单边分割线（`border-top` / `border-bottom`），不再叠加第二层圆角矩形或阴影。
- **非必要不加框**：标题栏、导航、筛选项和底部操作栏直接落在页面底色上；只有内容本体确实需要成块时，才使用单层扁平容器。

### 交互优先，克制按钮

**把摩擦和状态切换留给代码，不留给人。**

- **一件事只留一条主路径**：已有直接交互（划词、拖框、双击、点选弹出）时，不再叠加常驻按钮或独立工具条；直接交互本身就是入口。
- **只为真实边界加按钮**：仅在输入通道互斥（如手写批注接管整块画布）、无自然手势、或不可逆高风险操作时，才添加显式开关或按钮。
- **用可逆性与上下文替代模式**：颜色、删除等次级动作放在对象气泡里按需出现，优先提供 `⌘Z` 或反向手势撤销；低频例外交给修饰键（如 `Alt` + 拖拽）。
- **可恢复异常优先自动处理**：瞬态驱动断开、偶发重试等能在代码里安全恢复的问题，不转嫁成让用户手动点击重试的步骤。

### 动效与手势

- 遵循统一的克制编辑型动效语言（Calm-Sharp Editorial），复用 [tokens.css](web/src/design-system/tokens.css) 的定向缓动（`--wb-ease-out-expo`、`--wb-ease-in`、`--wb-ease-in-expo`、`--wb-ease-in-out`）、重量分级弹簧（`--wb-spring-*`）与时长变量（`--wb-dur-*`），[motion.css](web/src/design-system/motion.css) 的共享关键帧，以及 [design-system](web/src/design-system/index.ts) 导出的 `SPRING_CURVES`、`EASING_CURVES`、`MOTION_DURATIONS`、`useSlidingIndicator`、`useFlipGroup`、`createDragTiltController` 和 `prefersReducedMotion`。
- **定向与时长对称性**：进场用减速曲线（`--wb-ease-out-expo` 或弹簧），离场用加速曲线（`--wb-ease-in` / `--wb-ease-in-expo`）且离场短于进场（`--wb-dur-close` < `--wb-dur-open`）；屏内位移与错误抖动用 `--wb-ease-in-out`；`linear` 仅用于连续旋转与倒计时进度条，禁止对空间位移使用 `linear` 或零散 `ease`。
- **按重量选弹簧与三层结构**：重型表面（弹窗、抽屉、侧栏、整页切换）用 0% 过冲的 `--wb-spring-settle`，中型面板/卡片/图表用 `--wb-spring-gentle` 或 `--wb-spring-fluid`，轻型控件（标签、悬浮条、滑块）用 `--wb-spring-snappy`，`--wb-spring-bouncy` 仅用于轻型反馈徽章、勾选确认与径向槽位；重要状态切换必须配合位移或缩放（禁止仅改透明度），弹窗/抽屉与图表数值通过 `wb-child-settle` / `wb-bar-label-in` 做次级跟随，动态 stagger 必须用 `min(...)` 封顶以控制在 500ms 内。
- 动画仅驱动 GPU 合成属性（`transform`、`opacity`），避免用 `box-shadow` 关键帧或过冲 `width` 触发重绘/重排，并遵守系统 `prefers-reduced-motion: reduce` 降级。

### 按需加载边界

- 重量级面板通过 [loadPanel](web/src/loadPanel.tsx) 懒加载（包括 `NoteEditor`、`FolderBrowser`、`PracticeView`、`InsightsView`、[EnglishView](web/src/home/EnglishView.tsx)、`SessionRunner` 和 [LazyRichText](web/src/practice/components/LazyRichText.ts)）。
- 首页首屏保持不直接静态引入 `NoteEditor`、`codemirror-core`、`markdownSyntax`、`katex.min`、`EnglishWorkspaceView`、`PracticeView`、`InsightsView` 或 `module.no-external`；练习面板首屏不直接静态引入 `SessionRunner` 或 `katex.min`。以上分包边界由[首页](e2e/home.spec.mjs)与[学习流程](e2e/learning.spec.mjs)浏览器测试校验。

## 接入一致性

对照 README 的接口口径审查数量和完成度。项目入口与已核对的项目身份一致；按钮文案应符合实际打开的页面。

接入方案须覆盖三个项目的运行地址、数据归属和网址变化影响，再判断是否需要调整端口。

格式、未定义变量及未使用变量由自动检查执行。
