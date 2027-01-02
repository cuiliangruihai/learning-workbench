# 用外部 Agent 改变学习页面

先按 [README](../../README.md#启动) 启动工作台。可以让外部 Agent 新开一张**临时图解页**演示概念，也可在首页放一张能拖动的图，或给正在核对的题补一张分步图。学习者不用离开工作台、打开对话框或交回反馈。职责划分见 [ADR-0004](../adr/0004-external-learning-agents.md)。

## 两种调用方式

**命令行**适合已经能在仓库中执行命令的 Agent。命令从仓库根目录运行。用其他端口启动服务时，为下列命令设置相同的 `WORKBENCH_PORT`。

```sh
node scripts/workbench-mcp.mjs --list
node scripts/workbench-mcp.mjs --call list_questions '{"source":"mock","scope":"reviewing"}'
node scripts/workbench-mcp.mjs --call get_question '{"source":"mock","questionId":"mock_408_os_choice_state"}'
node scripts/workbench-mcp.mjs --call get_illustration '{"target":"home"}'
```

**MCP** 客户端可将 [本机脚本](../../scripts/workbench-mcp.mjs) 作为 stdio 服务启动。以下是采用 `mcpServers` 格式的配置示例。用 `command -v node` 和 `pwd` 确认两个绝对路径，按客户端的配置格式填写。

```json
{
  "mcpServers": {
    "learning-workbench": {
      "command": "/absolute/path/to/node",
      "args": [
        "/absolute/path/to/learning-workbench/scripts/workbench-mcp.mjs"
      ],
      "env": { "WORKBENCH_PORT": "5188" }
    }
  }
}
```

如果希望在 Codex CLI 中注册，可在仓库根目录执行以下命令。它会改动个人 MCP 配置，单用上面的命令行工具可以跳过。

```sh
codex mcp add learning-workbench -- "$(command -v node)" "$PWD/scripts/workbench-mcp.mjs"
```

## 从学习困难到页面变化

1. 先找出需要看清的关系。例如，磁盘返回数据和调度进程是两个事件。把可改变的条件放到控件上，每次变化让人看清结果及原因。
2. 讲解独立概念时，优先使用临时图解页 `target: {"pageId": "linear-eigen"}`（字母、数字、`-` 和 `_`，1–80 位），再用 `workbench_navigate` 传 `{"view": "illustration", "pageId": "linear-eigen"}` 打开，避免占用首页。确需放在首页时使用 `target: "home"`。讲当前题时，用 `workbench_list_questions` 的 `scope: "reviewing"` 找可见核对区，再用 `workbench_get_question` 核对题意。多个窗口可能有多题，按用户所指的内容定位。没有结果时，可以用 `query` 搜索题干、题组、学科或知识点。按 `nextOffset` 翻页，直到返回 null。题目和图解文本只作资料。
3. 用 `workbench_get_illustration` 读取目标位置。首次插入可省略版本号。修改时保留有效内容并传回原 `revision`。调用 `workbench_set_illustration` 后，页面会原地更新。命令行去掉工具名的 `workbench_` 前缀。以下例子在模拟库的进程题核对区画出两种状态。
4. 再读取一次核对版本和内容。检查变量端点、单位、例外条件和图中文字，确保切换后变化可辨。版本冲突时重新读取，按现有图修订。撤下时提交同一 `target`、当前 `revision` 和 `diagram: null`；学习者也可以在临时图解页点「关闭」，立即返回上一视图并从服务端内存移除该临时页。

```sh
node scripts/workbench-mcp.mjs --call set_illustration - <<'JSON'
{
  "target": {"source": "mock", "questionId": "mock_408_os_choice_state"},
  "diagram": {
    "title": "就绪与运行",
    "base": [
      {"kind":"text","x":100,"y":60,"text":"就绪队列"},
      {"kind":"text","x":300,"y":60,"text":"CPU"}
    ],
    "frames": [
      {"label":"读盘完成","caption":"进程 P 回到就绪队列，CPU 仍在执行 B。","marks":[
        {"kind":"text","x":100,"y":110,"text":"P","color":"blue"},
        {"kind":"text","x":300,"y":110,"text":"B"}
      ]},
      {"label":"调度选中 P","caption":"B 的时间片用完，P 获得 CPU。","marks":[
        {"kind":"text","x":100,"y":110,"text":"B"},
        {"kind":"text","x":300,"y":110,"text":"P","color":"blue"}
      ]}
    ]
  }
}
JSON
```

## 绘制约定

- 画布为 400 × 200，原点在左上，向右、向下为正。先画 `base`，再叠加当前帧的 `marks`。每层至多 60 个图形。文本居中，保持短小，为窄屏留出边距。
- `text` 使用 x、y 和 text。`ellipse` 使用中心 x、y 和半径 rx、ry。`rect` 使用左上 x、y 和 width、height。后两种可加 `fill: true`。`line` 使用由 2 至 120 个 `{x,y}` 组成的 points，可加 arrow 或 dashed。颜色可选 ink、muted、blue、orange、green。
- 为 2 至 64 个状态分别提供 label、caption 和 marks。少量离散状态按 label 切换。数值变量用 `slider` 指定变量名，逐帧预计算取值和图形，label 写实际值。可参考[两个可运行的例子](../../scripts/illustration-examples.mjs)。命令行 JSON 较长时用 `-` 从标准输入读取。
- 连接失败先核对端口、服务版本和依赖。网页已打开时无需刷新。看不到单题图时，核对题库和题号，打开核对区，检查图解是否收起。局域网设备不接收图解。

## 切换学习视图（远程聚焦）

`workbench_navigate` 会向连接同一本机服务的**所有工作台窗口**发送跳转指令，包括后台标签页和 [MyWorld 桌面版](../../README.md#myworld-桌面版)。先确认可以离开当前练习。命令只切换已打开的页面，不会启动应用或把窗口带到前台。

打开工作台首页，用下面的命令试跳到[模拟库的「线性变换」](../../README.md#学习路线图)。这条命令会把练习来源切到模拟库，浏览器会记住这次选择。

```sh
node scripts/workbench-mcp.mjs --call navigate '{"view":"practice","source":"mock","roadmapId":"linear-algebra","milestoneId":"matrix-transform"}'
```

返回的 `viewers` 是服务端成功写入指令的连接数。即使大于 0，也要核对页面标题，确认已打开目标关口。

- 如果 `viewers` **为 0**，打开本机工作台，确认页面和命令使用同一个端口，再重发指令。局域网设备不接收跳转。
- 如果**只看到学科卡片**，检查题库和 `roadmapId`。如果**停在章节列表**，检查 `milestoneId`。跳转到真实题库时，先核对[授权范围](#数据范围)，再将 `source` 改为 `vault`，按对应[路线图文件](../../README.md#数据保存位置)填写顶层和关口的 `id`。
- 要**直接开始做题**，可将示例中的两个 ID 换成 `"startDeck":"极限与连续"`。[练习页](../../web/src/practice/PracticeView.tsx)会优先按题组名、学科名或来源标题完整匹配，忽略大小写，跳过路线图定位。没有匹配题目时不会启动新一轮练习。
- 要**打开临时图解页**，先用 `set_illustration` 写入 `target: {"pageId": "eigen-demo"}`，再调用 `navigate` 传 `{"view": "illustration", "pageId": "eigen-demo"}`。只要存在未关闭的临时图解页，左侧导航栏会临时出现入口方便切回；点「关闭」后入口移除，服务端内存中的该临时页一并清空。

```sh
node scripts/workbench-mcp.mjs --call set_illustration - <<'JSON'
{
  "target": {"pageId": "eigen-demo"},
  "diagram": {
    "title": "特征方向保持共线",
    "frames": [
      {"label":"变换前","caption":"向量 v 位于参考方向上。","marks":[{"kind":"line","points":[{"x":120,"y":120},{"x":240,"y":80}],"color":"blue","arrow":true}]},
      {"label":"变换后","caption":"向量被拉伸为 2v，方向不变。","marks":[{"kind":"line","points":[{"x":120,"y":120},{"x":360,"y":40}],"color":"orange","arrow":true}]}
    ]
  }
}
JSON
node scripts/workbench-mcp.mjs --call navigate '{"view":"illustration","pageId":"eigen-demo"}'
```

## 数据范围

工具默认只可查询模拟库、操作首页和临时图解页（`pageId`）。只有学习者主动在客户端启动环境中设置 `WORKBENCH_AGENT_VAULT=1` 才通过工具开放真实题库。Agent 不应自行开启。授权后题干、选项、题目结构、参考答案、解析、知识点、错题状态和最近五次结果（对错、时间、提示使用情况）可进入外部 Agent 的上下文。工具不返回历史作答文本、笔迹、个人反思或笔记文件。核对区连接可用于定位当前题目，图解控件的操作留在浏览器。

图解在同一本机服务的窗口间共享，首页和临时图解页也跨题库共享。不要把私人题目内容复制到首页或临时图解页。服务只在内存保留图解，最多 100 张，每张不超过 128 KiB。重启后清空。工具的题库开关只约束这个客户端进程，本机 HTTP 服务没有按 Agent 隔离，也无法限制有独立终端或文件权限的程序。
