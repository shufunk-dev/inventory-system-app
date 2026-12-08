/**
 * Next.js Server Instrumentation Hook
 * Runs once when the Node.js server starts (e.g. after a SiteGround redeploy or restart)
 * to resume any interrupted background queue work (price scanner / AI identification).
 */
export async function register() {
  if (
    process.env.NEXT_RUNTIME === 'nodejs' &&
    process.env.NEXT_PHASE !== 'phase-production-build'
  ) {
    const timer = setTimeout(async () => {
      try {
        const { resumePendingWork } = await import('./lib/worker.js');
        await resumePendingWork();
      } catch (err) {
        console.error('[Instrumentation] Failed to auto-resume worker:', err.message);
      }
    }, 3000);

    if (typeof timer.unref === 'function') {
      timer.unref();
    }
  }
}
