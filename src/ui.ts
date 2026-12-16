import { apiFetch, clearAccessCode, setAccessCode } from './api.ts';
import { mountSetup, type SetupController } from './ui-setup.ts';
import { mountLive, type LiveController } from './ui-live.ts';
import { byId } from './ui-dom.ts';

export { formatClock, parsePoints } from './ui-format.ts';

export function startUi(): void {
  const gate = byId('access-gate');
  const form = byId<HTMLFormElement>('access-form');
  const input = byId<HTMLInputElement>('access-code');
  const gateError = byId('access-error');
  let setup: SetupController | null = null;
  let live: LiveController | null = null;
  let meterStarted = false;

  const showGate = (message = ''): void => {
    gate.hidden = false;
    gateError.textContent = message;
    input.focus();
  };
  const showSetup = (): void => {
    gate.hidden = true;
    if (!meterStarted) {
      meterStarted = true;
      setup?.startMeter();
    }
  };
  const checkAccess = async (): Promise<Response | null> => {
    try {
      return await apiFetch('/config');
    } catch {
      gateError.textContent = 'Could not reach Segue. Check your connection and try again.';
      return null;
    }
  };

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

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const code = input.value.trim();
    if (!code) {
      gateError.textContent = 'Enter the access code to continue.';
      input.focus();
      return;
    }
    setAccessCode(code);
    gateError.textContent = '';
    const response = await checkAccess();
    if (response?.ok) {
      input.value = '';
      gateError.textContent = '';
      showSetup();
      return;
    }
    clearAccessCode();
    gateError.textContent = response?.status === 401
      ? 'That code did not work. Check it and try again.'
      : 'Could not check that code. Try again in a moment.';
    input.focus();
  });

  window.addEventListener('segue-auth-required', () => {
    showGate('Your session needs the access code again.');
  });

  void (async () => {
    const response = await checkAccess();
    if (response?.ok) {
      showSetup();
      return;
    }
    if (!response) {
      showGate(gateError.textContent);
      return;
    }
    showGate(response.status === 401 ? '' : 'Segue is not ready yet (' + response.status + '). Try again in a moment.');
  })();
}
