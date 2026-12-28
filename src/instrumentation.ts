export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { ensureShadowWorkerStarted } = await import('./server/shadowWorker');
    ensureShadowWorkerStarted();
  }
}
