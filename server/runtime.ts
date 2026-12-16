export function envFlag(name: string): boolean {
  const value = (process.env[name] ?? '').trim().toLowerCase();
  return value === '1' || value === 'true' || value === 'yes' || value === 'on';
}

export function parseDailyCallCap(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return 500;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return 500;
  return Math.floor(value);
}

export function shouldEnableTranscribe(production: boolean): boolean {
  return !production || envFlag('ENABLE_TRANSCRIBE');
}

export function shouldEnableWs(production: boolean): boolean {
  return !production || envFlag('ENABLE_WS');
}

export function listenHost(production: boolean): string {
  return production ? '0.0.0.0' : '127.0.0.1';
}
