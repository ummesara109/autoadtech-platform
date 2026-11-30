/**
 * Materialize verified playback from campaign_playback_facts into
 * campaigns.playback / campaigns.daily for one advertiser (owner-scoped).
 * Does not invent impressions. Safe if the facts table is not applied yet.
 */

function istDate(value) {
  if (!value) return null;
  return new Date(value)
    .toLocaleString('en-CA', { timeZone: 'Asia/Kolkata' })
    .slice(0, 10);
}

function emptyPlayback() {
  return {
    starts: 0,
    completed: 0,
    interrupted: 0,
    failed: 0,
    runningHours: 0,
    activeDevices: 0
  };
}

function summarizeFacts(facts = []) {
  const playback = emptyPlayback();
  const daily = {};
  const active = new Set();

  for (const fact of facts) {
    if (!fact?.started_at) continue;
    playback.starts += 1;
    const dayKey = istDate(fact.started_at);
    if (dayKey) {
      daily[dayKey] = daily[dayKey] || {
        starts: 0,
        completed: 0,
        interrupted: 0,
        failed: 0
      };
      daily[dayKey].starts += 1;
    }

    if (fact.outcome === 'completed') {
      playback.completed += 1;
      if (dayKey) daily[dayKey].completed += 1;
    } else if (fact.outcome === 'failed') {
      playback.failed += 1;
      if (dayKey) daily[dayKey].failed += 1;
    } else if (fact.outcome === 'interrupted') {
      playback.interrupted += 1;
      if (dayKey) daily[dayKey].interrupted += 1;
    } else if (fact.outcome === 'playing') {
      const key = fact.device_id || fact.admin_device_pk || fact.screen_id;
      if (key) active.add(String(key));
    }

    const seconds = Number(fact.duration_sec);
    if (
      (fact.outcome === 'completed' || fact.outcome === 'failed') &&
      Number.isFinite(seconds) &&
      seconds > 0
    ) {
      playback.runningHours += seconds / 3600;
    }
  }

  playback.runningHours = Math.round(playback.runningHours * 1000) / 1000;
  playback.activeDevices = active.size;
  return { playback, daily };
}

async function materializeOwnerPlayback(supabase, ownerId, campaigns = []) {
  const mine = (campaigns || []).filter((c) => c.owner_id === ownerId);
  if (!mine.length) return campaigns || [];

  const ids = mine.map((c) => c.id);
  const { data: facts, error } = await supabase
    .from('campaign_playback_facts')
    .select('*')
    .in('campaign_id', ids);

  if (error) {
    // Table may not exist yet — keep existing playback JSON.
    if (/campaign_playback_facts|does not exist|schema cache/i.test(error.message)) {
      return campaigns || [];
    }
    throw error;
  }

  const grouped = new Map(ids.map((id) => [String(id), []]));
  for (const fact of facts || []) {
    const key = String(fact.campaign_id);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(fact);
  }

  const updated = [];
  for (const campaign of campaigns || []) {
    if (campaign.owner_id !== ownerId) {
      updated.push(campaign);
      continue;
    }
    const list = grouped.get(String(campaign.id)) || [];
    if (!(facts || []).length && !list.length) {
      updated.push(campaign);
      continue;
    }
    const { playback, daily } = summarizeFacts(list);
    const { error: updateError } = await supabase
      .from('campaigns')
      .update({ playback, daily })
      .eq('id', campaign.id)
      .eq('owner_id', ownerId);
    if (updateError) throw updateError;
    updated.push({ ...campaign, playback, daily });
  }

  return updated;
}

module.exports = {
  materializeOwnerPlayback,
  summarizeFacts,
  emptyPlayback
};
