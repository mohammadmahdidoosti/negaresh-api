/** Runs once when the server starts: resume bulk generation that a restart or redeploy interrupted. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { startCampaignWorker } = await import('./lib/content/campaigns');
  startCampaignWorker();
  const { startWatchSchedule } = await import('./lib/content/watch');
  startWatchSchedule();
  const { startDailySchedule } = await import('./lib/content/daily');
  startDailySchedule();
  const { startCrawlSchedule } = await import('./lib/content/crawl');
  startCrawlSchedule();
  const { startMagSchedule } = await import('./lib/content/mag');
  startMagSchedule();
  const { startSrvSchedule } = await import('./lib/content/servicesBatch');
  startSrvSchedule();
  const { resumeBatchIfRunning } = await import('./lib/content/suggestBatch');
  void resumeBatchIfRunning();
}
