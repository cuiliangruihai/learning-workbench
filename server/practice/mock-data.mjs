import { DEFAULT_SETTINGS } from './store.mjs';

// Keep question IDs stable so saved attempts and ink survive changes to demo labels.
export const MOCK_QUESTIONS = [
  {
    id: 'mock_m1_choice_counterexample',
    sourcePath: 'mock/数学｜极限与连续.md',
    sourceTitle: '极限与连续',
    subject: '数学',
    deck: '极限与连续',
    kind: 'choice',
    stem: '设函数 $f(x)$ 在 $x=0$ 的某邻域内有定义，且 $f(0)=0$，则下列条件中能推出 $f(x)$ 在 $x=0$ 处可导的是（ ）。',
    payload: {
      options: [
        {
          key: 'A',
          text: '$\\displaystyle\\lim_{x\\to 0}\\frac{f(1-\\cos x)}{x^2}$ 存在',
        },
        {
          key: 'B',
          text: '$\\displaystyle\\lim_{x\\to 0}\\frac{f(x^3)}{x^3}$ 存在',
        },
        {
          key: 'C',
          text: '$\\displaystyle\\lim_{x\\to 0}\\frac{f(x) - f(-x)}{2x}$ 存在',
        },
        {
          key: 'D',
          text: '$\\displaystyle\\lim_{x\\to 0}\\frac{|f(x)|}{x}$ 存在',
        },
      ],
      multiSelect: false,
      correctKeys: ['B'],
    },
    correctAnswer: 'B',
    explanation:
      '用经典反例 $f(x)=|x|$ 可直接排除 A（$1-\\cos x\\ge 0$ 只测单侧）、C（对称差商恒为 $0$）、D（测绝对值）；B 中 $u=x^3$ 严格单调且覆盖 $0$ 的完整双侧邻域，等价于导数定义。',
    hints: [
      '先看极限自变量：选项 A 中 $1-\\cos x \\ge 0$ 只从右侧趋于 $0$，能反映双侧可导性吗？',
      '尝试用经典反例 $f(x)=|x|$ 右键划掉仍能使极限存在的干扰项。',
      '对比 B 中 $u=x^3$：它是严格单调奇函数，在 $x=0$ 邻域覆盖完整正负双向。',
    ],
    knowledgeLinks: ['极限与连续性', '极限的运算'],
    defaultInFsrs: false,
    lineNo: 1,
  },
  {
    id: 'mock_m1_judge_antiderivative',
    sourcePath: 'mock/数学｜积分与原函数.md',
    sourceTitle: '积分与原函数',
    subject: '数学',
    deck: '积分与原函数',
    kind: 'judge',
    stem: '若函数 $f(x)$ 在区间 $[a, b]$ 上存在第一类间断点，则 $f(x)$ 在 $[a, b]$ 上一定不存在原函数。',
    payload: { correctValue: '对' },
    correctAnswer: '对',
    explanation:
      '由达布（Darboux）定理，导函数具有介值性，不可能存在第一类间断点（可去或跳跃间断点），也不可能存在无穷间断点；但振荡间断点仍可能存在原函数。',
    hints: [
      '回顾导函数的性质：达布（Darboux）介值定理对导函数的间断点有什么限制？',
      '区分第一类间断点（可去/跳跃）与第二类振荡间断点（如 $x^2\\sin(1/x)$ 的导数）。',
    ],
    knowledgeLinks: ['积分理解', '二重积分'],
    defaultInFsrs: false,
    lineNo: 2,
  },
  {
    id: 'mock_m1_fill_double_integral',
    sourcePath: 'mock/数学｜多元微积分.md',
    sourceTitle: '多元微积分',
    subject: '数学',
    deck: '多元微积分',
    kind: 'fill',
    stem: '计算累次积分 $\\displaystyle I = \\int_0^1 \\mathrm{d}y \\int_y^1 e^{x^2}\\,\\mathrm{d}x$：交换积分次序后，先对 $y$ 积分的上限为 `________`，最终积分结果为 `________`（格式如 `(e-1)/2`）。',
    payload: {
      variant: 'inline',
      expectedBlanks: ['x', '(e-1)/2'],
    },
    correctAnswer: '`x`、`(e-1)/2`',
    explanation:
      '原区域为 $0\\le y\\le 1,\\; y\\le x\\le 1$；交换次序得 $0\\le x\\le 1,\\; 0\\le y\\le x$。内层 $\\int_0^x e^{x^2}\\,\\mathrm{d}y = x e^{x^2}$，外层 $\\int_0^1 x e^{x^2}\\,\\mathrm{d}x = \\frac{e-1}{2}$。',
    hints: [
      '先在演草纸画出积分区域 $D$：由 $y=x$、$x=1$ 与 $y=0$ 围成的直角三角形。',
      '把“先对 $x$ 后对 $y$”改为“先对 $y$ 后对 $x$”，写出 $x\\in[0,1]$ 时 $y$ 的上下限。',
      '交换后内层对 $y$ 积分产生因子 $x$，外层 $\\int_0^1 x e^{x^2}\\,\\mathrm{d}x$ 用凑微分 $\\mathrm{d}(x^2)$。',
    ],
    knowledgeLinks: ['二重积分', '积分理解'],
    defaultInFsrs: false,
    lineNo: 3,
  },
  {
    id: 'mock_m1_qa_green',
    sourcePath: 'mock/数学｜多元微积分.md',
    sourceTitle: '多元微积分',
    subject: '数学',
    deck: '多元微积分',
    kind: 'qa',
    stem: '设 $L$ 为正向椭圆 $\\frac{x^2}{4}+\\frac{y^2}{9}=1$，计算第二类曲线积分 $$I = \\oint_L \\frac{(x+y)\\,\\mathrm{d}x - (x-y)\\,\\mathrm{d}y}{x^2+y^2}$$',
    payload: {
      preferredWorkspace: 'sketch',
      checkpoints: [
        '检查奇点：识别出原点 $(0,0)$ 在椭圆内无定义，不能直接套格林公式算成 $0$',
        '在 $D\\setminus\\{(0,0)\\}$ 验证 $\\frac{\\partial Q}{\\partial x} = \\frac{\\partial P}{\\partial y}$',
        '挖去小圆 $L_r: x^2+y^2=r^2$，注意内边界顺时针方向，$I = \\oint_{L_r^+}$',
        '参数化 $x=r\\cos\\theta, y=r\\sin\\theta$ 算出最终值 $-2\\pi$',
      ],
    },
    correctAnswer:
      '记 $P=\\frac{x+y}{x^2+y^2}$，$Q=\\frac{-x+y}{x^2+y^2}$。在 $D\\setminus\\{(0,0)\\}$ 上算得 $\\frac{\\partial Q}{\\partial x} = \\frac{x^2-y^2-2xy}{(x^2+y^2)^2} = \\frac{\\partial P}{\\partial y}$。\n\n作小圆 $L_r: x^2+y^2=r^2$（顺时针为内边界），由格林公式 $I + \\oint_{L_r^-} = 0$，故 $I = \\oint_{L_r^+}$。\n\n令 $x=r\\cos\\theta, y=r\\sin\\theta$（$0\\le\\theta\\le 2\\pi$），代入化简得被积函数为 $-1$，最终 $I = -2\\pi$。',
    hints: [
      '见到分母 $x^2+y^2$ 时，先检查原点 $(0,0)$ 是否在闭曲线内部，切勿直接套格林公式算成 $0$。',
      '在 $D\\setminus\\{(0,0)\\}$ 上求偏导验证 $\\frac{\\partial Q}{\\partial x} = \\frac{\\partial P}{\\partial y}$。',
      '在原点挖去小圆 $L_r: x^2+y^2=r^2$，注意内边界顺时针定向，转化到 $\\oint_{L_r^+}$ 再参数化求解。',
    ],
    knowledgeLinks: ['格林公式', '曲线积分与重积分', '二重积分'],
    defaultInFsrs: true,
    lineNo: 4,
  },
  {
    id: 'mock_m1_qa_taylor',
    sourcePath: 'mock/数学｜极限与连续.md',
    sourceTitle: '极限与连续',
    subject: '数学',
    deck: '极限与连续',
    kind: 'qa',
    stem: '已知当 $x\\to 0$ 时，$\\ln(1+x) - (ax + bx^2)$ 是比 $x^2$ 高阶的无穷小，求常数 $a, b$ 的值，并求极限 $$\\lim_{x\\to 0}\\frac{\\ln(1+x) - (ax+bx^2)}{x - \\sin x}$$',
    payload: {
      preferredWorkspace: 'sketch',
      checkpoints: [
        '正确写出 $\\ln(1+x) = x - \\frac{x^2}{2} + \\frac{x^3}{3} + o(x^3)$',
        '由 $o(x^2)$ 条件解出 $a=1,\\; b=-\\frac{1}{2}$',
        '展开分母 $x - \\sin x = \\frac{x^3}{6} + o(x^3)$',
        '比值得到最终极限 $2$',
      ],
    },
    correctAnswer:
      '将 $\\ln(1+x)$ 展开到 $x^3$ 项：\n$$\\ln(1+x) = x - \\frac{1}{2}x^2 + \\frac{1}{3}x^3 + o(x^3)$$\n令一次项与二次项系数为零得 $a=1,\\; b=-\\frac{1}{2}$。\n\n分子余 $\\frac{1}{3}x^3 + o(x^3)$，分母 $x-\\sin x = \\frac{1}{6}x^3 + o(x^3)$，极限为 $2$。',
    hints: [
      '上下同阶原则：先判断分母 $x - \\sin x$ 是几阶无穷小，再决定分子展开阶数。',
      '写出 $\\ln(1+x)$ 到 $x^3$ 的麦克劳林展开，令 $x$ 与 $x^2$ 项系数为零解出 $a, b$。',
      '分母展开 $\\sin x = x - \\frac{x^3}{6} + o(x^3)$，直接比 $x^3$ 系数即可。',
    ],
    knowledgeLinks: ['泰勒定理与常用公式', '极限的运算'],
    defaultInFsrs: false,
    lineNo: 5,
  },
  {
    id: 'mock_m1_qa_ode_cue',
    sourcePath: 'mock/数学｜微分方程.md',
    sourceTitle: '微分方程',
    subject: '数学',
    deck: '微分方程',
    kind: 'qa',
    stem: "求解 $y'' - 4y' + 4y = (x+1)e^{2x}$ 时，特解 $y^*$ 应设成什么形式？为什么？",
    payload: { compact: true },
    correctAnswer:
      '特征方程 $(r-2)^2=0$ 有**二重特征根 $r_1=r_2=2$**，与右端指数系数 $\\lambda=2$ 重合两次，故特解必须乘 $x^2$，设为 $y^* = x^2(ax+b)e^{2x}$。',
    hints: [
      '先写二阶常系数齐次方程的特征方程 $r^2 - 4r + 4 = 0$，求特征根及重数。',
      '比较右端指数因子 $e^{2x}$ 中的 $\\lambda = 2$ 与特征根的重合次数 $k$，特解需乘 $x^k$。',
    ],
    knowledgeLinks: ['一阶微分方程', '结构换元'],
    defaultInFsrs: true,
    lineNo: 6,
  },
  {
    id: 'mock_m1_qa_linalg_multi',
    sourcePath: 'mock/数学｜线性代数.md',
    sourceTitle: '特征值与二次型',
    subject: '数学',
    deck: '特征值与二次型',
    kind: 'qa',
    stem: '设三阶实对称矩阵 $$A = \\begin{pmatrix} 2 & -1 & 0 \\\\ -1 & 2 & 0 \\\\ 0 & 0 & 1 \\end{pmatrix}$$ 完成正交相似对角化。',
    payload: {
      preferredWorkspace: 'sketch',
      checkpoints: [
        '按分块对角矩阵求出特征值 $\\lambda_1=3,\\; \\lambda_2=\\lambda_3=1$',
        '分别求特征向量并验证重特征值 $\\lambda=1$ 的向量是否已正交',
        '单位化构造正交矩阵 $Q$ 并写出标准形 $3y_1^2+y_2^2+y_3^2$',
      ],
      subQuestions: [
        {
          id: 'sub_1',
          prompt: '求矩阵 $A$ 的全部特征值（注明重数）。',
          answer:
            '按分块对角展开 $|\\lambda E-A| = [(\\lambda-2)^2 - 1](\\lambda-1) = (\\lambda-3)(\\lambda-1)^2 = 0$，得 $\\lambda_1 = 3$（单根），$\\lambda_2 = \\lambda_3 = 1$（二重根）。',
        },
        {
          id: 'sub_2',
          prompt: '求特征向量，并说明重特征值是否需要施密特正交化。',
          answer:
            '$\\lambda=3$: $\\alpha_1=(1,-1,0)^T$；$\\lambda=1$: $\\alpha_2=(1,1,0)^T,\\; \\alpha_3=(0,0,1)^T$。检查 $\\alpha_2^T\\alpha_3=0$ 已天然正交，只需单位化。',
        },
        {
          id: 'sub_3',
          prompt: '写出正交矩阵 $Q$ 及二次型 $x^T A x$ 的标准形。',
          answer:
            '$Q = \\begin{pmatrix} \\frac{1}{\\sqrt2} & \\frac{1}{\\sqrt2} & 0 \\\\ -\\frac{1}{\\sqrt2} & \\frac{1}{\\sqrt2} & 0 \\\\ 0 & 0 & 1 \\end{pmatrix}$，标准形为 $3y_1^2 + y_2^2 + y_3^2$。',
        },
      ],
    },
    correctAnswer: '特征值 $3,1,1$；标准形 $3y_1^2+y_2^2+y_3^2$。',
    hints: [
      '注意 $A$ 是分块对角矩阵，左上 $2\\times 2$ 与右下 $1\\times 1$ 可分开求特征值。',
      '先解 $(\\lambda E - A)x = 0$，检查重特征值 $\\lambda=1$ 对应的两个基础解系是否已满足 $\\alpha_2^T\\alpha_3=0$。',
      '实对称矩阵不同特征值的特征向量必正交，单位化拼接成 $Q$ 即得正交变换。',
    ],
    knowledgeLinks: ['特征值与特征向量', '实对称矩阵与二次型'],
    defaultInFsrs: false,
    lineNo: 7,
  },
  {
    id: 'mock_m1_qa_green_transfer',
    sourcePath: 'mock/数学｜多元微积分.md',
    sourceTitle: '多元微积分',
    subject: '数学',
    deck: '多元微积分',
    kind: 'qa',
    sourceBadge: '迁移练习',
    stem: '设圆周 $L: x^2+y^2=9$ 取逆时针方向，计算第二类曲线积分 $$I = \\oint_L \\frac{-y\\,\\mathrm{d}x + x\\,\\mathrm{d}y}{4x^2+y^2}$$',
    payload: {
      preferredWorkspace: 'sketch',
      checkpoints: [
        '识别奇点 $(0,0)$ 在圆周内部，验证 $D\\setminus\\{(0,0)\\}$ 上 $\\frac{\\partial Q}{\\partial x}=\\frac{\\partial P}{\\partial y}$',
        '沿圆周参数化 $x=3\\cos t, y=3\\sin t$（或挖洞换小椭圆），化为 $\\int_0^{2\\pi} \\frac{\\mathrm{d}t}{4\\cos^2 t+\\sin^2 t}$',
        '利用对称性化为 $4\\int_0^{\\pi/2}$ 并令 $u=\\tan t$ 算得最终结果 $\\pi$',
      ],
    },
    correctAnswer:
      '令 $x=3\\cos t, y=3\\sin t$（$0\\le t\\le 2\\pi$），代入得\n$$I = \\int_0^{2\\pi}\\frac{\\mathrm{d}t}{4\\cos^2 t+\\sin^2 t} = 4\\int_0^{\\pi/2}\\frac{\\mathrm{d}t}{4\\cos^2 t+\\sin^2 t}$$\n令 $u=\\tan t$（$\\mathrm{d}t=\\frac{\\mathrm{d}u}{1+u^2}$），得 $I = 4\\int_0^\\infty \\frac{\\mathrm{d}u}{4+u^2} = \\pi$。',
    hints: [
      '与常规挖洞题对照：这里分母是 $4x^2+y^2$，原点仍是奇点；既可直接沿圆周参数化，也可挖去小椭圆。',
      '代入 $x=3\\cos t, y=3\\sin t$ 后，分子恰好化简为 $9\\,\\mathrm{d}t$，分母为 $9(4\\cos^2 t+\\sin^2 t)$。',
      '利用被积函数周期与对称性化到 $[0, \\pi/2]$，再用万能代换 $u=\\tan t$ 处理反常积分上限。',
    ],
    knowledgeLinks: ['格林公式', '曲线积分与重积分'],
    defaultInFsrs: false,
    lineNo: 8,
  },
  {
    id: 'mock_m1_qa_taylor_transfer',
    sourcePath: 'mock/数学｜极限与连续.md',
    sourceTitle: '极限与连续',
    subject: '数学',
    deck: '极限与连续',
    kind: 'qa',
    sourceBadge: '迁移练习',
    stem: '设 $f(x) = x - \\ln(1+x) - \\frac{1}{2}x\\sin x$，且 $\\displaystyle\\lim_{x\\to 0}\\frac{f(x)}{a x^3} = 1$，求常数 $a$ 的值。',
    payload: {
      preferredWorkspace: 'sketch',
      checkpoints: [
        '将 $\\ln(1+x)$ 与 $\\sin x$ 分别展开到使 $f(x)$ 保留 $x^3$ 项的阶数',
        '确认一次项与二次项恰好完全相消，算出 $x^3$ 项系数 $-\\frac{1}{3}$',
        '由极限为 $1$ 解出 $a = -\\frac{1}{3}$',
      ],
    },
    correctAnswer:
      '$\\ln(1+x) = x - \\frac{x^2}{2} + \\frac{x^3}{3} + o(x^3)$，$\\frac{1}{2}x\\sin x = \\frac{x^2}{2} + o(x^3)$。\n\n代入得 $f(x) = -\\frac{x^3}{3} + o(x^3)$，故 $a = -\\frac{1}{3}$。',
    hints: [
      '先别急着通分：分别写出 $\\ln(1+x)$ 和 $\\frac{1}{2}x\\sin x$ 的低阶展开，看一次、二次项是否相消。',
      '一次项、二次项相消后，必须将 $\\ln(1+x)$ 展开保留到三次项 $x^3/3$。',
      '注意 $\\frac{1}{2}x\\sin x$ 中 $\\sin x = x - x^3/6 + o(x^3)$，乘上 $x$ 后次高项已是四次方。',
    ],
    knowledgeLinks: ['泰勒定理与常用公式', '极限的运算'],
    defaultInFsrs: false,
    lineNo: 9,
  },
  {
    id: 'mock_m1_qa_ode_solve',
    sourcePath: 'mock/数学｜微分方程.md',
    sourceTitle: '微分方程',
    subject: '数学',
    deck: '微分方程',
    kind: 'qa',
    sourceBadge: '迁移练习',
    stem: '求一阶微分方程 $(x^3 - y^2)\\,\\mathrm{d}x + (x^2 y + x y)\\,\\mathrm{d}y = 0$（$x\\ne 0, -1$）的通解。',
    payload: {
      preferredWorkspace: 'sketch',
      checkpoints: [
        '识别结构：$y^2$ 与 $y\\,\\mathrm{d}y = \\frac{1}{2}\\,\\mathrm{d}(y^2)$ 同时出现，设 $u = y^2$',
        "化为关于 $u(x)$ 的一阶线性微分方程 $u' - \\frac{2}{x(x+1)}u = -\\frac{2x^2}{x+1}$",
        '求出积分因子 $\\mu(x) = \\frac{(x+1)^2}{x^2}$ 并积分得通解 $(x+1)^2(x^2+y^2)=Cx^2$',
      ],
    },
    correctAnswer:
      "设 $u=y^2$，则 $u'=2yy'$，在 $x\\ne 0,-1$ 整理为一阶线性方程：\n$$u' - \\frac{2}{x(x+1)}u = -\\frac{2x^2}{x+1}$$\n积分因子为 $\\mu(x) = \\frac{(x+1)^2}{x^2}$，故 $\\left(\\frac{(x+1)^2}{x^2}u\\right)' = -2(x+1)$。\n\n积分并回代 $u=y^2$ 得 $(x+1)^2(x^2+y^2) = Cx^2$。",
    hints: [
      '观察 $y$ 出现的形式：除 $y^2$ 外，微分项可配成 $y\\,\\mathrm{d}y = \\frac{1}{2}\\,\\mathrm{d}(y^2)$。',
      '令 $u = y^2$ 后把原方程写成 $\\frac{\\mathrm{d}u}{\\mathrm{d}x} + P(x)u = Q(x)$ 的一阶线性标准形。',
      '注意分式分解 $\\frac{2}{x(x+1)} = \\frac{2}{x} - \\frac{2}{x+1}$，积分因子可凑成 $\\frac{(x+1)^2}{x^2}$。',
    ],
    knowledgeLinks: ['一阶微分方程', '结构换元'],
    defaultInFsrs: false,
    lineNo: 9,
  },
  {
    id: 'mock_m1_choice_linalg_eigen',
    sourcePath: 'mock/数学｜线性代数.md',
    sourceTitle: '特征值与二次型',
    subject: '数学',
    deck: '特征值与二次型',
    kind: 'choice',
    sourceBadge: '迁移练习',
    stem: '设三阶实对称矩阵 $A$ 的特征值为 $3, 1, 1$，且对应于特征值 $\\lambda=3$ 的特征向量为 $\\alpha_1 = (1, -1, 0)^T$，则下列向量中可能是 $A$ 对应于 $\\lambda=1$ 的特征向量的是（ ）。',
    payload: {
      options: [
        { key: 'A', text: '$(1, 0, 1)^T$' },
        { key: 'B', text: '$(2, 2, -1)^T$' },
        { key: 'C', text: '$(1, 2, 0)^T$' },
        { key: 'D', text: '$(0, 1, 1)^T$' },
      ],
      multiSelect: false,
      correctKeys: ['B'],
    },
    correctAnswer: 'B',
    explanation:
      '实对称矩阵属于不同特征值的特征向量必正交，因此 $\\lambda=1$ 的特征向量 $\\beta$ 必须满足 $\\alpha_1^T \\beta = 0$，即第一、二分量为相等数值（$x_1 - x_2 = 0$），只有 B 满足 $2-2=0$。',
    hints: [
      '利用实对称矩阵的关键正交性质：不同特征值对应的特征向量之间有什么位置关系？',
      '计算选项向量与 $\\alpha_1=(1,-1,0)^T$ 的内积，选出内积为 $0$ 的唯一选项。',
    ],
    knowledgeLinks: ['特征值与特征向量', '实对称矩阵与二次型'],
    defaultInFsrs: false,
    lineNo: 9,
  },

  {
    id: 'mock_408_os_choice_state',
    sourcePath: 'mock/计算机基础｜操作系统.md',
    sourceTitle: '操作系统',
    subject: '计算机基础',
    deck: '操作系统',
    kind: 'choice',
    stem: '在单处理机多道批处理系统中，下列进程状态转换路径**不可能**直接发生的是（ ）。',
    payload: {
      options: [
        { key: 'A', text: '运行态 → 就绪态（时间片用完或被抢占）' },
        { key: 'B', text: '运行态 → 阻塞态（请求 I/O 或等待信号量）' },
        { key: 'C', text: '阻塞态 → 运行态（等待的 I/O 事件完成）' },
        { key: 'D', text: '阻塞态 → 就绪态（等待的 I/O 事件完成）' },
      ],
      multiSelect: false,
      correctKeys: ['C'],
    },
    correctAnswer: 'C',
    explanation:
      'I/O 完成后进程只能从「阻塞态 → 就绪态」进入就绪队列，由调度程序选中后再进入运行态，不会跳过就绪态。',
    hints: [],
    knowledgeLinks: [],
    defaultInFsrs: false,
    lineNo: 10,
  },
  {
    id: 'mock_408_cn_judge_flow',
    sourcePath: 'mock/计算机基础｜计算机网络.md',
    sourceTitle: '计算机网络',
    subject: '计算机基础',
    deck: '计算机网络',
    kind: 'judge',
    stem: 'TCP 的流量控制是全局性的网络拥塞调节机制，而拥塞控制是点对点限制发送速率防止接收方缓存溢出的机制。',
    payload: { correctValue: '错' },
    correctAnswer: '错',
    explanation:
      '说反了：**流量控制**是点对点的（通过接收窗口 `rwnd` 防止接收方缓存溢出）；**拥塞控制**是全局性的（通过拥塞窗口 `cwnd` 防止过多数据注入网络）。',
    hints: [],
    knowledgeLinks: [],
    defaultInFsrs: false,
    lineNo: 11,
  },
  {
    id: 'mock_408_ds_kmp_table',
    sourcePath: 'mock/计算机基础｜数据结构.md',
    sourceTitle: '数据结构',
    subject: '计算机基础',
    deck: '数据结构',
    kind: 'fill',
    stem: '位序从 `1` 开始，填写模式串 `a b a b a a` 的 `next[]` 与修正后的 `nextval[]` 数组：',
    payload: {
      variant: 'table',
      caption: '位序从 1 开始，next[1] = 0',
      headers: ['位序 j', '1', '2', '3', '4', '5', '6'],
      rows: [
        [
          { text: '字符 `T[j]`' },
          { text: '`a`' },
          { text: '`b`' },
          { text: '`a`' },
          { text: '`b`' },
          { text: '`a`' },
          { text: '`a`' },
        ],
        [
          { text: '`next[j]`' },
          { text: '0' },
          { blankId: 'n2', expected: '1' },
          { blankId: 'n3', expected: '1' },
          { blankId: 'n4', expected: '2' },
          { blankId: 'n5', expected: '3' },
          { blankId: 'n6', expected: '4' },
        ],
        [
          { text: '`nextval[j]`' },
          { text: '0' },
          { blankId: 'v2', expected: '1' },
          { blankId: 'v3', expected: '0' },
          { blankId: 'v4', expected: '1' },
          { blankId: 'v5', expected: '0' },
          { blankId: 'v6', expected: '4' },
        ],
      ],
    },
    correctAnswer:
      '`next` = `0, 1, 1, 2, 3, 4`；`nextval` = `0, 1, 0, 1, 0, 4`。',
    explanation:
      "口诀：若 `T[j] == T[next[j]]`，则 `nextval[j] = nextval[next[j]]`；否则保持 `next[j]`。注意 `j=6` 时 `T[6]='a' != T[4]='b'`，故 `nextval[6] = 4`。",
    hints: [
      '先按最长相等前后缀长度 + 1 填完 next，再逐位比较 T[j] 与 T[next[j]]。',
    ],
    knowledgeLinks: ['数据结构基本概念与复杂度'],
    defaultInFsrs: false,
    lineNo: 12,
  },
  {
    id: 'mock_408_coa_cache_table',
    sourcePath: 'mock/计算机基础｜组成原理.md',
    sourceTitle: '组成原理',
    subject: '计算机基础',
    deck: '组成原理',
    kind: 'fill',
    stem: '主存按字节编址、地址 **32 位**；采用 **4 路组相联**映射，Cache 数据区容量 **32 KB**，块大小 **64 B**。填写地址划分表：',
    payload: {
      variant: 'table',
      caption: '填纯数字（单位：行 / 组 / 位）',
      headers: ['计算项', '公式 / 含义', '结果'],
      rows: [
        [
          { text: 'Cache 总行数' },
          { text: '32 KB / 64 B' },
          { blankId: 'lines', expected: '512', placeholder: '行数' },
        ],
        [
          { text: 'Cache 组数' },
          { text: '总行数 / 4 路' },
          { blankId: 'sets', expected: '128', placeholder: '组数' },
        ],
        [
          { text: '块内偏移位数' },
          { text: '$\\log_2(\\text{块大小})$' },
          { blankId: 'offset', expected: '6', placeholder: '位' },
        ],
        [
          { text: '组号位数' },
          { text: '$\\log_2(\\text{组数})$' },
          { blankId: 'index', expected: '7', placeholder: '位' },
        ],
        [
          { text: 'Tag 位数' },
          { text: '32 − 组号 − 块内偏移' },
          { blankId: 'tag', expected: '19', placeholder: '位' },
        ],
      ],
    },
    correctAnswer: '总行数 512，组数 128；`Tag(19) | 组号(7) | 块内偏移(6)`。',
    explanation: '三段之和 `19 + 7 + 6 = 32` 位。',
    hints: ['$32\\text{KB}=2^{15}\\text{B}$，$64\\text{B}=2^6\\text{B}$。'],
    knowledgeLinks: [],
    defaultInFsrs: false,
    lineNo: 13,
  },
  {
    id: 'mock_408_os_lru_table',
    sourcePath: 'mock/计算机基础｜操作系统.md',
    sourceTitle: '操作系统',
    subject: '计算机基础',
    deck: '操作系统',
    kind: 'fill',
    stem: '某进程分得 **3 个物理块**（初始空），采用 **LRU** 置换算法，访问序列 `7, 0, 1, 2, 0, 3, 0, 4`。填写后 5 次访问的状态与被淘汰页号（无淘汰填 `无`）：',
    payload: {
      variant: 'table',
      caption: '前 3 次访问 7, 0, 1 依次装入空闲块（均缺页、无淘汰）',
      headers: ['步骤', '访问页', '状态（缺页/命中）', '被淘汰页号'],
      rows: [
        [
          { text: '第 4 次' },
          { text: '`2`' },
          { blankId: 's4', expected: '缺页', placeholder: '缺页/命中' },
          { blankId: 'e4', expected: '7', placeholder: '页号或无' },
        ],
        [
          { text: '第 5 次' },
          { text: '`0`' },
          { blankId: 's5', expected: '命中', placeholder: '缺页/命中' },
          { blankId: 'e5', expected: '无', placeholder: '页号或无' },
        ],
        [
          { text: '第 6 次' },
          { text: '`3`' },
          { blankId: 's6', expected: '缺页', placeholder: '缺页/命中' },
          { blankId: 'e6', expected: '1', placeholder: '页号或无' },
        ],
        [
          { text: '第 7 次' },
          { text: '`0`' },
          { blankId: 's7', expected: '命中', placeholder: '缺页/命中' },
          { blankId: 'e7', expected: '无', placeholder: '页号或无' },
        ],
        [
          { text: '第 8 次' },
          { text: '`4`' },
          { blankId: 's8', expected: '缺页', placeholder: '缺页/命中' },
          { blankId: 'e8', expected: '2', placeholder: '页号或无' },
        ],
      ],
    },
    correctAnswer: '共 6 次缺页、2 次命中；依次淘汰 `7`、`1`、`2`。',
    explanation:
      'LRU 每次命中会刷新该页的使用时间，因此第 6 次淘汰 `1` 而不是 `0`。',
    hints: ['注意命中 `0` 后，最久未使用的页会发生变化。'],
    knowledgeLinks: [],
    defaultInFsrs: false,
    lineNo: 14,
  },
  {
    id: 'mock_408_os_pv_cloze',
    sourcePath: 'mock/计算机基础｜操作系统.md',
    sourceTitle: '操作系统',
    subject: '计算机基础',
    deck: '操作系统',
    kind: 'fill',
    stem: '补全有界缓冲区（大小 `N`）的**生产者-消费者**信号量同步代码（初始 `mutex=1, empty=N, full=0`，注意防死锁顺序）：',
    payload: {
      variant: 'code',
      intro:
        '补全有界缓冲区（大小 `N`）的**生产者-消费者**信号量同步代码（初始 `mutex=1, empty=N, full=0`，注意防死锁顺序）：',
      language: 'c',
      codeTemplate: `void producer() {
  while (1) {
    produce_item(&x);
    P([1]);
    P([2]);
    put_buffer(x);
    V([3]);
    V([4]);
  }
}

void consumer() {
  while (1) {
    P([5]);
    P(mutex);
    x = get_buffer();
    V(mutex);
    V([6]);
    consume_item(x);
  }
}`,
      slots: [
        { index: 1, label: '[1]', expected: 'empty' },
        { index: 2, label: '[2]', expected: 'mutex' },
        { index: 3, label: '[3]', expected: 'mutex' },
        { index: 4, label: '[4]', expected: 'full' },
        { index: 5, label: '[5]', expected: 'full' },
        { index: 6, label: '[6]', expected: 'empty' },
      ],
    },
    correctAnswer:
      '`[1]` `empty` `[2]` `mutex` `[3]` `mutex` `[4]` `full` `[5]` `full` `[6]` `empty`',
    explanation:
      '先申请资源信号量（`P(empty)` / `P(full)`），再申请互斥锁（`P(mutex)`）；顺序写反在满/空缓冲区时会死锁。',
    hints: ['互斥锁 `mutex` 必须紧贴临界区两侧。'],
    knowledgeLinks: [],
    defaultInFsrs: false,
    lineNo: 15,
  },
  {
    id: 'mock_408_ds_reverse_list_cloze',
    sourcePath: 'mock/计算机基础｜数据结构.md',
    sourceTitle: '数据结构',
    subject: '计算机基础',
    deck: '数据结构',
    kind: 'fill',
    stem: '补全带头结点单链表的**头插法原地逆置** C 代码（时间 $O(n)$，空间 $O(1)$）：',
    payload: {
      variant: 'code',
      intro:
        '补全带头结点单链表的**头插法原地逆置** C 代码（时间 $O(n)$，空间 $O(1)$）：',
      language: 'c',
      codeTemplate: `void ReverseList(LinkList L) {
  LNode *p = L->[1];
  LNode *r;
  L->next = [2];
  while (p != NULL) {
    r = p->[3];
    p->next = L->[4];
    L->next = p;
    p = [5];
  }
}`,
      slots: [
        { index: 1, label: '[1]', expected: 'next' },
        { index: 2, label: '[2]', expected: 'NULL' },
        { index: 3, label: '[3]', expected: 'next' },
        { index: 4, label: '[4]', expected: 'next' },
        { index: 5, label: '[5]', expected: 'r' },
      ],
    },
    correctAnswer:
      '`[1]` `next` `[2]` `NULL` `[3]` `next` `[4]` `next` `[5]` `r`',
    explanation:
      '先置 `L->next = NULL` 防成环，循环内先存后继 `r = p->next` 防断链。',
    hints: ['头插法：先断头、存后继、插头后、移指针。'],
    knowledgeLinks: [],
    defaultInFsrs: false,
    lineNo: 16,
  },
  {
    id: 'mock_408_ds_trace',
    sourcePath: 'mock/计算机基础｜数据结构.md',
    sourceTitle: '数据结构',
    subject: '计算机基础',
    deck: '数据结构',
    kind: 'fill',
    stem: '阅读下面 C 递归函数，调用 `f(5)` 时输出的结果是：',
    payload: {
      variant: 'output',
      intro: '阅读下面 C 递归函数，调用 `f(5)` 时输出的结果是（无空格）：',
      language: 'c',
      code: `void f(int n) {
  if (n == 0) return;
  f(n / 2);
  printf("%d", n % 2);
}`,
      expectedOutput: '101',
    },
    correctAnswer: '101',
    explanation: '退栈时逆序输出除以 2 的余数，即把 5 转为二进制 `101`。',
    hints: ['`printf` 在递归调用之后执行。'],
    knowledgeLinks: [],
    defaultInFsrs: false,
    lineNo: 17,
  },
  {
    id: 'mock_408_cn_fill_sliding_window',
    sourcePath: 'mock/计算机基础｜计算机网络.md',
    sourceTitle: '计算机网络',
    subject: '计算机基础',
    deck: '计算机网络',
    kind: 'fill',
    stem: '采用 $n$ 比特对帧编号时：GBN 发送窗口最大值 $W_T \\le$ `________`；SR 收发窗口相等时，发送窗口最大值 $W_T \\le$ `________`。',
    payload: {
      variant: 'inline',
      expectedBlanks: ['2^n-1', '2^(n-1)'],
    },
    correctAnswer: '`2^n-1`、`2^(n-1)`',
    explanation: '由 $W_T + W_R \\le 2^n$：GBN 取 $W_R=1$；SR 取 $W_R=W_T$。',
    hints: ['总约束 $W_T + W_R \\le 2^n$。'],
    knowledgeLinks: [],
    defaultInFsrs: true,
    lineNo: 18,
  },
  {
    id: 'mock_408_coa_ieee754_fill',
    sourcePath: 'mock/计算机基础｜组成原理.md',
    sourceTitle: '组成原理',
    subject: '计算机基础',
    deck: '组成原理',
    kind: 'fill',
    stem: '将十进制数 **$-13.625$** 转为 **IEEE 754 单精度浮点数**：符号位 $S =$ `________`，8 位移码阶码 $E =$ `________`，最终 8 位十六进制机器数为 `________`。',
    payload: {
      variant: 'inline',
      expectedBlanks: ['1', '10000010', 'C15A0000 / 0xC15A0000'],
    },
    correctAnswer: '`1`、`10000010`、`C15A0000`',
    explanation:
      '$13.625 = (1101.101)_2 = 1.101101\\times 2^3$，偏置 127 得 $E = 130 = (10000010)_2$，拼接得 `1100 0001 0101 1010 0000 0000 0000 0000` = `0xC15A0000`。',
    hints: ['单精度阶码偏置值为 127，尾数隐藏小数点前的 1。'],
    knowledgeLinks: [],
    defaultInFsrs: false,
    lineNo: 19,
  },
  {
    id: 'mock_408_cn_fragment_qa',
    sourcePath: 'mock/计算机基础｜计算机网络.md',
    sourceTitle: '计算机网络',
    subject: '计算机基础',
    deck: '计算机网络',
    kind: 'qa',
    stem: '主机 H1 向 H2 发送总长 **1500 B** 的 IPv4 数据报（首部固定 **20 B**），途经路由器 R 进入一段 **MTU = 620 B** 的链路。',
    payload: {
      preferredWorkspace: 'sketch',
      checkpoints: [
        '按分块对角矩阵求出特征值 $\\lambda_1=3,\\; \\lambda_2=\\lambda_3=1$',
        '分别求特征向量并验证重特征值 $\\lambda=1$ 的向量是否已正交',
        '单位化构造正交矩阵 $Q$ 并写出标准形 $3y_1^2+y_2^2+y_3^2$',
      ],
      subQuestions: [
        {
          id: 'sub_1',
          prompt:
            '需要分成几片？每片最多携带多少字节的数据载荷（为什么必须是 8 的倍数）？',
          answer:
            '原载荷 $1480\\text{ B}$，每片最大载荷 $\\lfloor(620-20)/8\\rfloor\\times 8 = 600\\text{ B}$（片偏移单位为 8 B），共分 **3 片**。',
        },
        {
          id: 'sub_2',
          prompt: '写出 3 个分片各自的「总长度、MF 标志位、片偏移值」。',
          answer:
            '- 片 1：总长 `620 B`，`MF=1`，偏移 `0`\n- 片 2：总长 `620 B`，`MF=1`，偏移 `75`\n- 片 3：总长 `300 B`，`MF=0`，偏移 `150`',
        },
        {
          id: 'sub_3',
          prompt: '分片是在中间路由器重组，还是在目的主机重组？为什么？',
          answer:
            '在**目的主机**重组，因为各分片可能走不同路径，且避免中间路由器开销过大。',
        },
      ],
    },
    correctAnswer: '共 3 片，片偏移 0 / 75 / 150，目的主机重组。',
    hints: ['先减 20B 首部算纯载荷，再按 8 字节向下取整对齐。'],
    knowledgeLinks: [],
    defaultInFsrs: false,
    lineNo: 20,
  },
  {
    id: 'mock_408_ds_41_qa',
    sourcePath: 'mock/计算机基础｜数据结构.md',
    sourceTitle: '数据结构',
    subject: '计算机基础',
    deck: '数据结构',
    kind: 'qa',
    stem: '已知整数数组 `A[0..n-1]`（$n\\ge 1$），若某元素出现次数严格大于 $n/2$ 则为主元素。请用 C/C++ 设计时间 $O(n)$、额外空间 $O(1)$ 的算法返回主元素（不存在返回 `-1`），并说明复杂度。',
    payload: {
      preferredWorkspace: 'code',
      codeLanguage: 'c',
      checkpoints: [
        '使用摩尔投票法第一趟扫描抵消选出候选元素',
        '第二趟遍历校验候选元素出现次数是否严格大于 n/2（防止无主元素时误判）',
        '明确给出时间复杂度 O(n) 与空间复杂度 O(1)',
      ],
    },
    correctAnswer: `\`\`\`c
// 摩尔投票法：时间 O(n)，空间 O(1)
int majorityElement(int A[], int n) {
  int cand = A[0], count = 1;
  for (int i = 1; i < n; i++) {
    if (A[i] == cand) count++;
    else if (count > 0) count--;
    else { cand = A[i]; count = 1; }
  }
  int freq = 0;
  for (int i = 0; i < n; i++) if (A[i] == cand) freq++;
  return freq > n / 2 ? cand : -1;
}
\`\`\``,
    hints: ['两趟扫描：第一趟两两抵消选候选，第二趟验证真实频次。'],
    knowledgeLinks: ['数据结构基本概念与复杂度'],
    defaultInFsrs: false,
    lineNo: 21,
  },
  {
    id: 'mock_408_coa_qa_overflow',
    sourcePath: 'mock/计算机基础｜高频概念.md',
    sourceTitle: '基础概念',
    subject: '计算机基础',
    deck: '基础概念',
    kind: 'qa',
    stem: '补码加减运算中，**双符号位（变形补码）**出现哪两种结果表示发生溢出？分别是正溢还是负溢？',
    payload: { compact: true },
    correctAnswer:
      '`01` 表示**正溢**（上溢），`10` 表示**负溢**（下溢）；`00` 和 `11` 无溢出，高位符号位始终代表真实符号。',
    hints: [],
    knowledgeLinks: [],
    defaultInFsrs: true,
    lineNo: 22,
  },
  {
    id: 'mock_408_os_qa_deadlock',
    sourcePath: 'mock/计算机基础｜高频概念.md',
    sourceTitle: '基础概念',
    subject: '计算机基础',
    deck: '基础概念',
    kind: 'qa',
    stem: '产生死锁的 **4 个必要条件**是什么？银行家算法属于死锁处理的哪一类策略？',
    payload: { compact: true },
    correctAnswer:
      '4 个必要条件：**互斥、占有并等待、不可剥夺、循环等待**。\n\n银行家算法属于**死锁避免**（注意区分死锁预防）。',
    hints: [],
    knowledgeLinks: [],
    defaultInFsrs: true,
    lineNo: 23,
  },
];

export function createInitialMockState() {
  const now = Date.now();
  const yesterday = new Date(now - 26 * 3600 * 1000).toISOString();
  const twoDaysAgo = new Date(now - 52 * 3600 * 1000).toISOString();
  const duePast = new Date(now - 2 * 3600 * 1000).toISOString();

  return {
    version: 1,
    updatedAt: new Date(now).toISOString(),
    settings: { ...DEFAULT_SETTINGS },
    progress: {
      mock_408_os_pv_cloze: {
        mistakeActive: true,
        starred: true,
        attempts: [
          {
            id: 'mock_att_1',
            timestamp: yesterday,
            mode: 'drill',
            outcome: 'wrong',
            userAnswer:
              '[1] mutex  [2] empty  [3] mutex  [4] full  [5] full  [6] empty',
            mistakeReasons: ['概念混淆'],
            note: '把 P(mutex) 写到 P(empty) 前面了！满缓冲时必死锁。',
            durationMs: 68000,
          },
        ],
        fsrs: {
          state: 'relearning',
          stability: 0.4,
          difficulty: 7.4,
          due: duePast,
          lastReview: yesterday,
          reps: 1,
          lapses: 1,
          enabled: true,
          enqueuedReason: 'mistake',
        },
      },
      mock_m1_qa_green: {
        mistakeActive: true,
        starred: true,
        attempts: [
          {
            id: 'mock_att_2',
            timestamp: yesterday,
            mode: 'drill',
            outcome: 'partial',
            userAnswer: '算了 ∂Q/∂x = ∂P/∂y 直接写成 0，忘了原点奇点',
            mistakeReasons: ['条件遗漏', '切入点没想到'],
            note: '见到分母 x²+y² 立刻检查原点是否在闭曲线内部！',
            durationMs: 42000,
          },
        ],
        fsrs: {
          state: 'review',
          stability: 0.9,
          difficulty: 6.8,
          due: duePast,
          lastReview: yesterday,
          reps: 1,
          lapses: 0,
          enabled: true,
          enqueuedReason: 'default',
        },
      },
      mock_408_ds_kmp_table: {
        mistakeActive: true,
        attempts: [
          {
            id: 'mock_att_3',
            timestamp: twoDaysAgo,
            mode: 'drill',
            outcome: 'partial',
            userAnswer:
              'n2=1 | n3=1 | n4=2 | n5=3 | n6=4 | v2=1 | v3=0 | v4=1 | v5=0 | v6=0',
            mistakeReasons: ['计算或语法失误'],
            note: "T[6]='a' 与 T[4]='b' 不相等，nextval[6] 应保持 4。",
            durationMs: 95000,
          },
        ],
        fsrs: {
          state: 'relearning',
          stability: 0.5,
          difficulty: 6.2,
          due: duePast,
          lastReview: twoDaysAgo,
          reps: 1,
          lapses: 1,
          enabled: true,
          enqueuedReason: 'mistake',
        },
      },
      mock_m1_choice_counterexample: {
        mistakeActive: false,
        attempts: [
          {
            id: 'mock_att_4',
            timestamp: yesterday,
            mode: 'drill',
            outcome: 'correct',
            userAnswer: 'B',
            durationMs: 31000,
          },
        ],
      },
    },
    sessions: [
      {
        id: 'mock_sess_1',
        timestamp: yesterday,
        mode: 'drill',
        label: '混合热身',
        total: 4,
        correct: 1,
        partial: 2,
        wrong: 1,
        durationMs: 236000,
      },
    ],
  };
}
