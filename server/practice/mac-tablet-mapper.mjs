import { createSwiftService, swiftServicePaths } from '../swift-service.mjs';

const paths = swiftServicePaths('tablet-mapper');
export const {
  corePath: DEFAULT_MAPPER_CORE,
  sourcePath: DEFAULT_MAPPER_SOURCE,
  binaryPath: DEFAULT_MAPPER_BINARY,
} = paths;

export function createMacTabletMapper(options = {}) {
  const service = createSwiftService(options, {
    ...paths,
    compileTimeoutMs: 30_000,
    commandTimeoutMs: 5_000,
    errors: {
      unsupported: () => new Error('当前系统不支持 macOS 蓝牙手绘板区域映射'),
      startup: (first) =>
        first?.type === 'error'
          ? first.message ||
            '需要开启 macOS「辅助功能」权限以锁定蓝牙手绘板区域'
          : 'macOS 蓝牙手绘板映射服务启动失败',
      notReady: 'macOS 蓝牙手绘板映射服务未就绪',
      timeout: 'macOS 蓝牙手绘板映射服务响应超时',
      closed: 'macOS 蓝牙手绘板映射服务已退出',
      exited: 'macOS 蓝牙手绘板映射服务意外退出',
    },
  });

  async function sendCommand(payload) {
    const response = await service.send(payload);
    if (response?.type === 'error') {
      throw new Error(response.message || response.error || '蓝牙映射命令失败');
    }
    return response;
  }

  async function lock({
    left,
    top,
    width,
    height,
    rotation = 0,
    lockAspectRatio = true,
  }) {
    return sendCommand({
      cmd: 'lock',
      left,
      top,
      width,
      height,
      rotation,
      lockAspectRatio: Boolean(lockAspectRatio),
    });
  }

  async function unlock() {
    if (!service.isRunning()) return;
    try {
      await sendCommand({ cmd: 'unlock' });
    } catch {
      service.close();
    }
  }

  return {
    isSupported: service.isSupported,
    lock,
    unlock,
    close: service.close,
  };
}
