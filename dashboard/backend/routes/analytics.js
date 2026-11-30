const express = require('express');
const supabase = require('../config/supabase');
const { buildSeries, RANGES } = require('../utils/analytics');
const { withDetails } = require('./campaigns');
const { clientTotals, geoDistribution, rate } = require('../utils/stats');
const { materializeOwnerPlayback } = require('../utils/playback-materialize');

const router = express.Router();

async function loadOwnerCampaigns(ownerId) {
  const { data, error } = await supabase
    .from('campaigns')
    .select('*')
    .eq('owner_id', ownerId);

  if (error) throw error;
  return materializeOwnerPlayback(supabase, ownerId, data || []);
}

// Live campaign performance (verified device playback, owner-scoped)
router.get('/performance', async (req, res) => {
  try {
    const range = RANGES.includes(req.query.range)
      ? req.query.range
      : 'this_month';

    const campaigns = await loadOwnerCampaigns(req.user.id);
    res.json(buildSeries(req.user.id, range, campaigns));
  } catch (error) {
    console.error('Performance error:', error.message);
    res.status(500).json({
      error: 'Unable to load campaign performance.'
    });
  }
});

// Playback report
router.get('/report', async (req, res) => {
  try {
    const [campaigns, invoiceResult, locationResult] =
      await Promise.all([
        loadOwnerCampaigns(req.user.id),

        supabase
          .from('invoices')
          .select('*')
          .eq('owner_id', req.user.id),

        supabase
          .from('locations')
          .select('*')
      ]);

    if (invoiceResult.error) throw invoiceResult.error;
    if (locationResult.error) throw locationResult.error;

    const invoices = invoiceResult.data || [];
    const locations = locationResult.data || [];

    const rows = campaigns
      .map(c => withDetails(c, campaigns, invoices, locations))
      .map(c => ({
        id: c.id,
        name: c.name,
        status: c.status,
        locationName: c.locationName,
        startDate: c.startDate,
        endDate: c.endDate,

        targetedDevices:
          ['Pending Approval', 'Rejected'].includes(c.status)
            ? 0
            : c.autosBooked,

        activeDevices: c.playback.activeDevices || 0,
        starts: c.playback.starts || 0,
        completed: c.playback.completed || 0,
        interrupted: c.playback.interrupted || 0,
        failed: c.playback.failed || 0,

        completionRate: rate(
          c.playback.completed || 0,
          c.playback.starts || 0
        ),

        runningHours: c.playback.runningHours || 0,

        expenditure: invoices
          .filter(i => i.campaign_id === c.id)
          .reduce((sum, i) => sum + Number(i.amount || 0), 0),

        // Schedule estimate only — not verified device playback.
        estimatedPlaybacks: c.estimate.estimatedPlaybacks,
        metricNote:
          'starts/completed are verified device playback, not audience impressions.'
      }));

    res.json({
      totals: clientTotals(req.user.id, campaigns, invoices),
      geo: geoDistribution(req.user.id, campaigns, locations),
      campaigns: rows,
      note: 'Verified device playback only. Estimated reach is separate.'
    });

  } catch (error) {
    console.error('Analytics report error:', error.message);
    res.status(500).json({
      error: 'Unable to load analytics report.'
    });
  }
});

module.exports = router;
