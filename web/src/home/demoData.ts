/**
 * Runnable demo Markdown files so opening the MD drawer or editor works immediately
 * without touching the real Obsidian vault.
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

#flashcards/数学/微积分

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
};
