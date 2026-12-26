import type { DeckSummary } from "@/contracts/types";

export interface ManualTodoItem {
  id: string;
  text: string;
  done: boolean;
  createdAt: number;
}

export interface DemoDeckInsight {
  deckPath: string;
  displayName: string;
  group: string;
  dueCount: number;
  learningCount: number;
  newCount: number;
  totalCount: number;
}

export interface HomeDemoSnapshot {
  totalDue: number;
  decks: DemoDeckInsight[];
}

export const DEMO_HOME_SNAPSHOT: HomeDemoSnapshot = {
  totalDue: 15,
  decks: [
    {
      deckPath: "#flashcards/考研数学/微积分",
      displayName: "微积分",
      group: "考研数学",
      dueCount: 5,
      learningCount: 0,
      newCount: 0,
      totalCount: 5,
    },
    {
      deckPath: "#flashcards/计算机基础/操作系统",
      displayName: "操作系统",
      group: "计算机基础",
      dueCount: 4,
      learningCount: 0,
      newCount: 0,
      totalCount: 4,
    },
    {
      deckPath: "#flashcards/考研数学/线性代数",
      displayName: "线性代数",
      group: "考研数学",
      dueCount: 3,
      learningCount: 0,
      newCount: 0,
      totalCount: 3,
    },
    {
      deckPath: "#flashcards/机器学习/核心概念",
      displayName: "核心概念",
      group: "机器学习",
      dueCount: 3,
      learningCount: 0,
      newCount: 0,
      totalCount: 3,
    },
  ],
};

/**
 * Runnable demo Markdown files so clicking any knowledge card deck or opening the MD editor
 * works immediately without touching real `my_world`.
 */
export const DEMO_VAULT_FILES: Record<string, string> = {
  "knowledge/积分理解.md": `---
tags:
  - 微积分
  - 曲线积分
human_reviewed: true
---

# 积分理解

设 $L$ 是一条分段光滑的平面曲线，每一小段的弧长为 $\\Delta s_i$，权重为 $f(p_i)$。

$$
\\int_L f\\,ds = \\lim_{\\max_i \\Delta s_i \\to 0} \\sum_i f(p_i)\\,\\Delta s_i
$$

$$
\\boxed{I(D, f) = \\int_D f\\,d\\mu}
$$

> [!example]- 例子：单位圆周与圆盘
> 沿单位圆周累加 $1\\,ds$ 得到 $2\\pi$，在单位圆盘内累加 $1\\,dA$ 得到 $\\pi$。

对应练习卡片见 [[微积分核心卡]]，相关草稿见 [[曲线积分草稿]]。

%% 待学习
第二类曲线积分与路径反向变号的关系，明天结合格林公式继续看。
%%
`,
  "knowledge/曲线积分草稿.md": `---
tags:
  - tmp
  - 微积分
human_reviewed: false
---

# 曲线积分草稿

- 还没整理完：先记下第一类曲线积分对方向不敏感，第二类曲线积分对方向敏感。
- 待确认：参数化时 $ds = \\sqrt{x'(t)^2 + y'(t)^2}\\,dt$ 要保证 $t$ 从小到大。
`,
  "check/微积分核心卡.md": `---
tags:
  - flashcards
  - 微积分
---

#flashcards/考研数学/微积分

二重积分什么时候必须把积分区域一分为二？::当积分区域的上边界或下边界在交点处从一条曲线切换到另一条曲线时，需要按交点拆成多个 X-型或 Y-型子区域分别定限。

第一类曲线积分 $\\int_L f\\,ds$ 与积分方向有关吗？::无关。反向后每个点的权重 $f$ 和弧长微元 $ds > 0$ 都不变。

为什么 $\\int_L f(x,y)\\,ds$ 可以看成定积分的推广？::把区间 $[a,b]$ 换成曲线 $L$，把区间微元 $dx$ 换成弧长微元 $ds$；当 $L$ 是 $x$ 轴上 $[a,b]$ 且 $a<b$ 时退化为定积分。

格林公式把什么和什么联系起来？::把平面闭曲线上的第二类曲线积分（边界环流）与它围成的平面区域上的二重积分（内部旋度累加）联系起来。

第二类曲线积分将路径反向会怎样？::结果变号，即 $\\int_{-L} \\mathbf{F}\\cdot d\\mathbf{r} = -\\int_L \\mathbf{F}\\cdot d\\mathbf{r}$。
`,
  "check/操作系统卡.md": `---
tags:
  - flashcards
  - 操作系统
---

#flashcards/计算机基础/操作系统

进程和线程在地址空间与调度开销上的核心区别是什么？::进程拥有独立虚拟地址空间，切换需要换页表并冲刷部分 TLB；同一进程内的线程共享地址空间，切换只需保存寄存器和栈，开销小得多。

死锁发生的四个必要条件是什么？::互斥条件、占有并等待（请求与保持）、不可剥夺、循环等待。

为什么引入快表 TLB？::页表存放在主存中，每次访存原本需要两次内存访问；TLB 缓存最近使用的页表项，命中时只需一次主存访问，大幅降低地址转换开销。

虚拟内存中局部性原理包含哪两种？::时间局部性（刚访问过的地址近期还会再访问）和空间局部性（相邻地址很快会被访问）。
`,
  "check/线性代数卡.md": `---
tags:
  - flashcards
  - 线性代数
---

#flashcards/考研数学/线性代数

实对称矩阵不同特征值对应的特征向量有什么关系？::一定相互正交，且实对称矩阵必然可以正交对角化。

矩阵 $A$ 可逆的等价条件有哪些（说出 3 个）？::$\\det(A) \\ne 0$、满秩 $r(A)=n$、$Ax=0$ 只有零解（也可看行/列向量线性无关）。

行列式的几何意义是什么？::线性变换对面积（二维）或体积（三维）的有向缩放倍数，符号表示是否翻转定向。
`,
  "check/机器学习卡.md": `---
tags:
  - flashcards
  - 机器学习
---

#flashcards/机器学习/核心概念

为什么对非负长尾特征做 log1p 变换而不是直接 log？::\`log1p(x) = ln(1 + x)\` 在 $x=0$ 处有定义且等于 $0$，不会产生 $-\\infty$，同时对大数值起到单调压缩作用，在 $x$ 很小时数值精度也更好。

L1 正则化和 L2 正则化在参数上的直观差异是什么？::L1 倾向于产生稀疏解（部分权重恰好为 0，可做特征选择），L2 倾向于让权重整体变小但很少恰好为 0。

偏差（Bias）与方差（Variance）分别对应什么问题？::高偏差对应欠拟合（模型假设过强，训练和验证误差都高）；高方差对应过拟合（模型对训练波动过于敏感，训练好但验证差）。
`,
};

/** Helper to turn live DeckSummary trees into flat HomeView insight items. */
export function flattenLiveDecks(decks: readonly DeckSummary[]): DemoDeckInsight[] {
  const out: DemoDeckInsight[] = [];
  const walk = (nodes: readonly DeckSummary[]) => {
    for (const d of nodes) {
      if (d.children.length === 0) {
        const parts = d.path
          .replace(/^#flashcards\/?/, "")
          .split("/")
          .filter(Boolean);
        const group = parts.length > 1 ? parts.slice(0, -1).join(" / ") : "卡组";
        const activeCount = d.dueCount + d.learningCount + d.newCount;
        out.push({
          deckPath: d.path,
          displayName: d.name,
          group,
          dueCount: activeCount,
          learningCount: d.learningCount,
          newCount: d.newCount,
          totalCount: d.totalCount,
        });
      } else {
        walk(d.children);
      }
    }
  };
  walk(decks);
  return out.sort((a, b) => b.dueCount - a.dueCount);
}
