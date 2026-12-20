import { runNightlySelfHealingCycle } from '@/lib/nightlySelfHealingMlModel';

async function main() {
  const applyPatches = process.env.NIGHTLY_APPLY_PATCHES !== 'false';
  const report = await runNightlySelfHealingCycle({
    triggerSource: 'github_nightly_2am_ist',
    applyPatches,
    dryRun: false,
  });
  console.log(JSON.stringify(report, null, 2));
  console.log(`NIGHTLY_CLUSTERS_FOUND=${report.clustersFound}`);
  console.log(`NIGHTLY_PATCHES_APPLIED=${report.patchesApplied.length}`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('[NIGHTLY-SELF-HEAL] Failed cleanly:', err?.message || err);
    process.exit(0);
  });
