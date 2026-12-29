// Only used with Playwright-owned, isolated Electron instances. A hung
// graceful shutdown must fail the test instead of waiting out the CI job.
export async function closeFixture(app, timeout=20000) {
  if (!app) return;
  let timer;
  try {
    await Promise.race([app.close(),new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error("Test Electron failed to close in time")),timeout);
    })]);
  } catch (error) {
    const child=app.process();
    if (child.exitCode===null && child.signalCode===null) child.kill();
    throw error;
  } finally { clearTimeout(timer); }
}
