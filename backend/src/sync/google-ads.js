// Google Ads sync worker. Real implementation lands in the next
// commit; this stub keeps require() cheap and lets the sync-trigger
// route wire up cleanly.

async function syncGoogleAdsAccount(_args) {
  throw new Error('syncGoogleAdsAccount not yet implemented');
}

module.exports = { syncGoogleAdsAccount };
