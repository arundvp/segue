import { mountSetup, type SetupController } from './ui-setup.ts';
import { mountLive, type LiveController } from './ui-live.ts';

export { formatClock, parsePoints } from './ui-format.ts';

export function startUi(): void {
  let setup: SetupController | null = null;
  let live: LiveController | null = null;
  setup = mountSetup({
    onStart(points, targetSec) {
      setup?.stopMeter();
      live?.start(points, targetSec, false);
    },
    onDemo() {
      setup?.stopMeter();
      live?.start([], 0, true);
    },
  });
  live = mountLive(() => {
    setup?.startMeter();
  });
}
