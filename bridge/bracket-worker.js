// The bracket data's refresh (docs/bracket-engine-spec.md §2, §5): bracket-data.js refresh() in a worker thread
// (bracket-local.js runInWorkerThread), so the bridge's event loop never waits on the ~18 s download and build. The
// answer is a summary only: the index stays in the file, and the bridge reads it from there (loadIndex).
//   job({ dir, force }) -> { ok, skipped, error, ms, combos, dataDate }
const { isMainThread, parentPort, workerData } = require("worker_threads");
const BD = require("./bracket-data.js");

async function job({ dir, force = false } = {}) {
  const r = await BD.refresh({ dir, force });
  const counts = r.index ? r.index.counts : null;
  return { ok: !!r.ok, skipped: r.skipped || null, error: r.error || null, ms: r.ms || null, combos: counts ? counts.combos : null, dataDate: r.index ? r.index.dataDate : null };
}

if (!isMainThread && parentPort) {
  job(workerData)
    .then((m) => parentPort.postMessage(m))
    .catch((e) => parentPort.postMessage({ ok: false, error: e && e.message || String(e) }));
}

module.exports = { job };
