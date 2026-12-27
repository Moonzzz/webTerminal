import { execFileSync } from 'node:child_process';

export function adb(...args: string[]): string {
  const serial = process.env.ANDROID_SERIAL?.trim();
  if (!serial) throw new Error('Set ANDROID_SERIAL to the authorized test device serial from adb devices.');
  return execFileSync('adb', ['-s', serial, ...args], {
    timeout: 15_000,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

export function checkDevice() {
  try {
    if (adb('get-state') !== 'device' || adb('shell', 'getprop', 'sys.boot_completed') !== '1') {
      throw new Error('Android has not finished booting.');
    }
  } catch (error) {
    throw new Error(`Check adb on PATH and an online, authorized ANDROID_SERIAL. ${error}`);
  }

  const driver = 'com.microsoft.playwright.androiddriver';
  if (!adb('shell', 'pm', 'list', 'instrumentation').includes(
    `${driver}.test/androidx.test.runner.AndroidJUnitRunner (target=${driver})`,
  )) {
    throw new Error('Playwright Android driver and test instrumentation missing. Prepare the device outside the test suite.');
  }
  if (!adb('shell', 'pm', 'path', 'com.android.chrome').startsWith('package:')) {
    throw new Error('The selected Android test device needs Chrome with first-run setup completed.');
  }
}
