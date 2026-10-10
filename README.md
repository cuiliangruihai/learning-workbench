# 学习工作台

在本机统一进入英语、数学和计算机学习项目。三个项目仍分别启动，并保存自己的学习数据。

## 启动

需要 Node.js 18.17 或更新版本。项目无第三方运行依赖。

```sh
cd /Users/reha/code/projects/learning-workbench
npm start
```

打开 <http://127.0.0.1:5188/>。工作台固定监听本机地址；端口占用时会退出，可用 `WORKBENCH_PORT=5189 npm start` 指定其他端口。

## 连接三个项目

1. 按各项目原来的方式分别启动。
2. 点击卡片上的「设置」，填写项目浏览器中实际使用的网址。
3. 英语还需填写 API 根地址，默认 `http://127.0.0.1:5174/`。
4. 保存后自动检查连接；后续每分钟更新，也可手动刷新。

英语预填当前默认网址 `http://127.0.0.1:5173/`。数学和计算机的实际地址需要填写：它们与英语的默认端口相同，运行时端口可能改变。工作台根据页面标题核对项目，地址对应其他项目时会提示并禁用入口。

数学 IndexedDB 草稿及英语本地视频、设置受浏览器网址隔离。请保留已有项目的启动方式，并填写原来的实际网址。工作台不会迁移这些数据。

设置写入 `work/connections.json`，重启工作台后保留。此文件已被 Git 忽略。仅支持 `localhost`、`127.0.0.1` 或 `[::1]` 的 HTTP/HTTPS 地址；不跟随重定向。

接入的现有项目：

| 项目 | 本机目录 |
| --- | --- |
| 英语 | `/Users/reha/code/projects/learn-english` |
| 数学 | `/Users/reha/code/projects/math` |
| 计算机 | `/Users/reha/code/projects/学习系统` |

## 英语今日任务

工作台调用现有只读汇总接口：`GET /api/practice/today?include_tasks=false`。

| 显示项 | 接口字段 / 口径 |
| --- | --- |
| 待练 | `review_count`：尚待练习的任务总量，包含新学与复习 |
| 计划新学 | `new_item_count`：今日计划新学量，含已完成任务 |
| 计划复习 | `review_item_count`：今日计划复习量，含已完成任务 |
| 逾期复习 | `overdue_review_count` |
| 今日完成度 | `plan_progress.today_items.completed / total`，按条目 × 技能计数 |

下一步按钮始终打开英语首页。任务接口不可用时显示提示，不填充推测数据。英语网页和 API 分别检查；网页未运行时按钮禁用，API 可用时仍显示真实汇总。

数学和计算机卡片提供入口与运行状态，暂不展示学习进度。

## 项目结构

- `public/`：页面、样式与交互，无构建步骤。
- `server/connections.mjs`：本机网址校验与配置保存。
- `server/projects.mjs`：项目身份检查、英语汇总适配。
- `server/index.mjs`：静态文件与本机接口服务。
- `CONTEXT.md`、`docs/adr/`：首版范围与决策。

`npm run check` 检查 JavaScript 语法。此项目未添加自动化测试。

## 首版边界

三个固定项目、独立卡片、本机使用、手动启动和配置网址。工作台不写入学习进度，不统一安排学习计划，不管理接入项目的进程。
