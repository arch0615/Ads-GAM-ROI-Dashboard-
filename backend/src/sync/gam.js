// GAM sync worker. Real implementation lands in the next commit; this
// stub keeps the route wiring simple.

async function syncGamAccount(_args) {
  throw new Error('syncGamAccount not yet implemented');
}

module.exports = { syncGamAccount };
