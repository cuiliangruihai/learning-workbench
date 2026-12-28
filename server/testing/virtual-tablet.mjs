import { createOtdController } from '../practice/otd.mjs';

// Keep the controller, CLI parser and recovery file real. Only replace device I/O.
export function virtualTablet(baselineFile) {
  const state = {
    display: [1470, 918, 735, 459],
    tablet: [160, 100, 80, 50, 0],
    clipping: false,
  };
  const calls = [];
  const failures = [];
  function command(_, args) {
    calls.push(args);
    const [name, device, ...values] = args;
    if (failures[0] === name) {
      failures.shift();
      throw new Error('simulated failure: ' + name);
    }
    const area = ([w, h, x, y, r = 0]) => `[${w}x${h}@<${x}, ${y}>:${r}°]`;
    switch (name) {
      case 'getallsettings':
        return `--- Profile for 'Virtual L310' ---
Output Mode: 'Absolute Mode'
Display area: ${area(state.display)}
Tablet area: ${area(state.tablet)}
Area clipping: ${state.clipping ? 'True' : 'False'}`;
      case 'listdisplays':
        return '0: Display 0 (1470x918@<0, 0>)';
      case 'getcurrentlog':
        return "[Detect:Info] Found tablet 'Virtual L310'";
      case 'detect':
        return '';
    }
    if (device !== 'Virtual L310') throw new Error('wrong tablet');
    switch (name) {
      case 'setdisplayarea':
        state.display = values.map(Number);
        break;
      case 'settabletarea':
        state.tablet = values.map(Number);
        break;
      case 'setenableclipping':
        state.clipping = values[0] === 'true';
        break;
      default:
        throw new Error('unexpected command: ' + name);
    }
    return '';
  }

  function connect(options = {}) {
    return createOtdController({
      enabled: true,
      baselineFile,
      watchdogMs: 0,
      ...options,
      consolePath: '/virtual/otd',
      existsSync: () => true,
      runCommand: async (...args) => command(...args),
      runCommandSync: command,
      measureDisplays: async () => [
        {
          x: 0,
          y: 0,
          width: 1470,
          height: 918,
          mmWidth: 290.6,
          mmHeight: 181.5,
          pxPerMm: 5.059,
          isMain: true,
        },
      ],
      restartOtdProcess: async () => {
        calls.push(['restart']);
      },
      detectBluetoothTablet: async () => null,
      nativeMapper: null,
    });
  }
  return { state, calls, failures, connect };
}
