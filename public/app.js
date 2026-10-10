const ids = ['english', 'math', 'computer'];
const names = { english: '英语学习', math: '数学学习', computer: '计算机学习' };
const labels = {
  available: '运行中',
  offline: '未连接',
  mismatch: '地址不匹配',
  unconfigured: '待配置',
  error: '检查失败',
};
const $ = (id) => document.getElementById(id);
let config;
let editing;
let epoch = 0;
let activeController;
let refreshPromise;
let lastRefresh = 0;
let toastTimer;

async function api(path, options = {}) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (options.signal?.aborted) abort();
  else options.signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, 22_000);
  try {
    const response = await fetch(path, {
      ...options,
      signal: controller.signal,
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '请求失败，请重试。');
    return data;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', abort);
  }
}

function renderToday(today) {
  const content = $('today-content');
  content.replaceChildren();
  content.setAttribute('aria-busy', 'false');
  $('english-data-status').textContent =
    today.status === 'available' ? '来自英语项目' : '数据未连接';
  if (!today.data) {
    const message = document.createElement('p');
    message.className = 'data-error';
    message.textContent = today.message;
    content.append(message);
    $('english-link').firstChild.textContent = '打开英语首页 ';
    return;
  }
  const data = today.data;
  const metrics = document.createElement('div');
  metrics.className = 'metrics';
  for (const [label, value, overdue] of [
    ['待练', data.pending, false],
    ['计划新学', data.newCount, false],
    ['计划复习', data.reviewCount, false],
    ['逾期复习', data.overdue, true],
  ]) {
    const item = document.createElement('div');
    item.className = `metric${overdue ? ' metric-overdue' : ''}`;
    const heading = document.createElement('span');
    heading.className = 'metric-label';
    heading.textContent = label;
    const number = document.createElement('span');
    number.className = 'metric-value';
    number.textContent = value;
    const unit = document.createElement('small');
    unit.textContent = '项';
    number.append(unit);
    item.append(heading, number);
    metrics.append(item);
  }
  const progressArea = document.createElement('div');
  progressArea.className = 'progress-area';
  const progressLabels = document.createElement('div');
  progressLabels.className = 'progress-labels';
  const title = document.createElement('span');
  title.textContent = data.total ? '完成度' : '暂无计划';
  const fraction = document.createElement('strong');
  fraction.textContent = `${data.completed} / ${data.total} 项${data.total ? ` · ${data.percent}%` : ''}`;
  const progress = document.createElement('progress');
  progress.max = data.total || 1;
  progress.value = data.completed;
  progress.setAttribute('aria-label', '今日计划完成度');
  progressLabels.append(title, fraction);
  progressArea.append(progressLabels, progress);
  metrics.title =
    '按学习条目 × 技能计数；计划量含已完成任务，待练量为尚待练习的任务。';
  content.append(metrics, progressArea);
  $('english-link').firstChild.textContent = `${data.nextAction} `;
  $('english-link').title = '打开英语首页，在英语项目中继续';
}

function renderProject(state) {
  const { id, availability } = state;
  const status = $(`${id}-status`);
  status.textContent = labels[availability.status] || '检查失败';
  status.dataset.state = availability.status;
  const message = $(`${id}-message`);
  message.textContent = availability.message;
  message.hidden = ['available', 'unconfigured'].includes(availability.status);
  const address = $(`${id}-address`);
  address.textContent = state.url ? state.url.replace(/\/$/, '') : '';
  address.title = state.url;
  address.hidden = true;
  const link = $(`${id}-link`);
  const available = availability.status === 'available';
  link.setAttribute('aria-disabled', String(!available));
  if (available) {
    link.href = state.url;
    link.removeAttribute('tabindex');
  } else {
    link.removeAttribute('href');
    link.setAttribute('tabindex', '-1');
  }
  if (id === 'english') renderToday(state.today);
}

async function refresh({ force = false } = {}) {
  if (!config) return;
  if (refreshPromise && !force) return refreshPromise;
  activeController?.abort();
  activeController = new AbortController();
  const signal = activeController.signal;
  const thisEpoch = ++epoch;
  lastRefresh = Date.now();
  $('refresh').disabled = true;
  $('refresh').setAttribute('aria-busy', 'true');
  const task = Promise.all(
    ids.map(async (id) => {
      try {
        const state = await api(`/api/projects/${id}`, { signal });
        if (thisEpoch === epoch) renderProject(state);
      } catch {
        if (signal.aborted || thisEpoch !== epoch) return;
        renderProject({
          id,
          url: config.projects[id].url,
          availability: {
            status: 'error',
            message: '工作台连接检查失败，请重试。',
          },
          today:
            id === 'english'
              ? {
                  status: 'unavailable',
                  data: null,
                  message: '无法读取今日任务，请确认工作台服务正在运行。',
                }
              : null,
        });
      }
    }),
  )
    .then(() => {
      if (thisEpoch !== epoch) return;
      $('last-checked').textContent =
        `更新于 ${new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' }).format(new Date())}`;
    })
    .finally(() => {
      if (thisEpoch === epoch) {
        $('refresh').disabled = false;
        $('refresh').removeAttribute('aria-busy');
        refreshPromise = null;
      }
    });
  refreshPromise = task;
  return task;
}

function openSettings(id) {
  if (!config) return;
  editing = id;
  $('dialog-title').textContent = `${names[id]}连接`;
  $('project-url').value = config.projects[id].url;
  $('api-field').hidden = id !== 'english';
  $('api-url').value = config.projects.english.apiUrl;
  $('form-error').hidden = true;
  $('connection-dialog').showModal();
  $('project-url').focus();
}

function toast(message) {
  clearTimeout(toastTimer);
  $('toast').textContent = message;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => {
    $('toast').hidden = true;
  }, 4000);
}

$('connection-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const next = structuredClone(config);
  const id = editing;
  next.projects[id].url = $('project-url').value.trim();
  if (id === 'english') next.projects[id].apiUrl = $('api-url').value.trim();
  $('save-connection').disabled = true;
  $('form-error').hidden = true;
  try {
    config = await api('/api/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(next),
    });
    $('connection-dialog').close();
    // Invalidate the prior connection immediately, before the new probe finishes.
    renderProject({
      id,
      url: config.projects[id].url,
      availability: {
        status: 'unconfigured',
        message: '设置已保存，正在检查连接…',
      },
      today:
        id === 'english'
          ? {
              status: 'unavailable',
              data: null,
              message: '正在读取新的英语连接…',
            }
          : null,
    });
    toast('已保存');
    void refresh({ force: true });
  } catch (error) {
    $('form-error').textContent = error.message;
    $('form-error').hidden = false;
  } finally {
    $('save-connection').disabled = false;
  }
});

for (const button of document.querySelectorAll('[data-settings]'))
  button.addEventListener('click', () => openSettings(button.dataset.settings));
for (const id of ['cancel-dialog', 'close-dialog'])
  $(id).addEventListener('click', () => {
    if (!$('save-connection').disabled) $('connection-dialog').close();
  });
$('connection-dialog').addEventListener('cancel', (event) => {
  if ($('save-connection').disabled) event.preventDefault();
});
$('refresh').addEventListener('click', async () => {
  if (!config) await initialize();
  else await refresh();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && Date.now() - lastRefresh > 8000) void refresh();
});
window.addEventListener('focus', () => {
  if (Date.now() - lastRefresh > 8000) void refresh();
});
setInterval(() => {
  if (!document.hidden) void refresh();
}, 60_000);

function updateDate() {
  $('date').textContent = new Intl.DateTimeFormat('zh-CN', {
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  }).format(new Date());
}
updateDate();
setInterval(updateDate, 60_000);

async function initialize() {
  $('global-error').hidden = true;
  try {
    config = await api('/api/config');
    await refresh();
  } catch {
    $('global-error').textContent =
      '无法读取连接设置。请确认工作台服务正在运行，然后刷新状态。';
    $('global-error').hidden = false;
    for (const id of ids)
      renderProject({
        id,
        url: '',
        availability: {
          status: 'error',
          message: '连接设置尚未读取，请刷新重试。',
        },
        today:
          id === 'english'
            ? {
                status: 'unavailable',
                data: null,
                message: '暂时无法读取今日任务。',
              }
            : null,
      });
  }
}
void initialize();
