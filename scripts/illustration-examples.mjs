// Ordinary tool inputs. The workbench receives only JSON, never these functions.
const point = (x, y) => ({ x: +x.toFixed(2), y: +y.toFixed(2) });
const line = (points, color, extra) => ({
  kind: 'line',
  points,
  color,
  ...extra,
});
const text = (x, y, text, color = 'ink') => ({
  kind: 'text',
  x,
  y,
  text,
  color,
});
const dot = (at, color) => ({
  kind: 'ellipse',
  ...at,
  rx: 3,
  ry: 3,
  fill: true,
  color,
});
const xy = (x, y) => point(36 + x * 94, 166 - y * 34);
const tangent = {
  title: '从割线到切线',
  slider: '横坐标增量 h',
  base: [
    line([point(14, 166), point(250, 166)], 'muted', { arrow: true }),
    line([point(36, 182), point(36, 14)], 'muted', { arrow: true }),
    text(248, 183, 'x', 'muted'),
    text(20, 16, 'y', 'muted'),
    text(130, 183, '1', 'muted'),
    text(224, 183, '2', 'muted'),
    line([xy(1, 0), xy(1, 1)], 'muted', { dashed: true }),
    line(
      Array.from({ length: 47 }, (_, i) => {
        const x = (i - 4) * 0.05;
        return xy(x, x * x);
      }),
      'blue',
    ),
    text(145, 28, 'y = x²', 'blue'),
    line([xy(0.3, -0.4), xy(2.2, 3.4)], 'green', { dashed: true }),
    line([point(265, 24), point(265, 176)], 'muted'),
    text(331, 129, '切线斜率', 'green'),
    text(331, 151, 'f′(1) = 2', 'green'),
  ],
  frames: Array.from({ length: 33 }, (_, i) => {
    const h = (i - 16) / 20;
    const slope = 2 + h;
    const q = xy(1 + h, (1 + h) ** 2);
    const p = xy(1, 1);
    return {
      label: h.toFixed(2),
      caption:
        h === 0
          ? '两点重合时，斜率公式变成了 0/0。看左右两侧的割线，斜率都趋近 2。这就是函数在 x = 1 处的导数。'
          : '固定 P(1, 1)，Q 在 P 的' +
            (h < 0 ? '左' : '右') +
            '侧。割线斜率为 [(1 + h)² − 1] / h = 2 + h。把 Q 移向 P，橙色割线会逐渐贴近绿色虚线。',
      marks: [
        ...(h === 0
          ? []
          : [
              line(
                [xy(1 - 1.4 / slope, -0.4), xy(2.17, 1 + 1.17 * slope)],
                'orange',
              ),
              dot(q, 'orange'),
              text(q.x - 8, q.y - 16, 'Q', 'orange'),
            ]),
        dot(p, 'ink'),
        text(p.x + (h === 0 ? 30 : 16), p.y + 12, h === 0 ? 'P = Q' : 'P'),
        text(331, 46, h === 0 ? '两点重合' : '割线斜率', 'orange'),
        text(331, 69, h === 0 ? 'h = 0' : 'k = ' + slope.toFixed(2), 'orange'),
      ],
    };
  }),
};

const processStates = {
  title: 'I/O 完成与获得 CPU 是两件事',
  base: [
    line([point(114, 95), point(152, 95)], 'muted', { arrow: true }),
    line([point(248, 95), point(286, 95)], 'muted', { arrow: true }),
    text(133, 48, 'I/O 完成', 'muted'),
    text(267, 48, '调度选中', 'muted'),
  ],
  frames: ['等待读盘', '读盘完成', '切换进程'].map((label, i) => ({
    label,
    caption: [
      '进程 P 请求读盘后暂停。CPU 执行进程 B，P 等待磁盘返回数据。',
      '磁盘返回数据，P 进入就绪队列。此刻 CPU 仍可继续执行 B。',
      '调度程序选中 P，切换上下文后 P 才占用 CPU。就绪意味着能运行，运行意味着已获得 CPU。',
    ][i],
    marks: [
      ...['阻塞', '就绪', '运行'].flatMap((name, j) => {
        const x = 66 + 134 * j;
        const color = i === j ? 'blue' : 'muted';
        return [
          {
            kind: 'rect',
            x: x - 46,
            y: 72,
            width: 92,
            height: 46,
            fill: i === j,
            color,
          },
          text(x, 95, name, color),
        ];
      }),
      dot(point(66 + 134 * i, 132), 'blue'),
      text(66 + 134 * i, 149, '进程 P', 'blue'),
      text(200, 182, 'CPU 占用者  ' + (i === 2 ? 'P' : 'B'), 'green'),
    ],
  })),
};

export const examples = {
  tangent: { target: 'home', diagram: tangent },
  process: {
    target: { source: 'mock', questionId: 'mock_408_os_choice_state' },
    diagram: processStates,
  },
};
