const { randomUUID } = require('crypto');

const VERIFICATION_QUEUE_STATUSES = ['under_review', 'verified', 'rejected'];

function todayIST() {
  return new Date()
    .toLocaleString('en-CA', { timeZone: 'Asia/Kolkata' })
    .slice(0, 10);
}

function mapVerification(v = {}) {
  return {
    status: v.status || 'not_submitted',
    legalName: v.legalName || '',
    gstin: v.gstin || '',
    pan: v.pan || '',
    documentName: v.document?.name || '',
    submittedAt: v.submittedAt || null,
    decidedAt: v.decidedAt || null,
    note: v.note || ''
  };
}

function mapAdvertiser(u) {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    company: u.company,
    verification: mapVerification(u.verification)
  };
}

function createAdvertiserBridge(supabase) {
  async function listPendingCampaigns() {
    const { data: campaigns, error } = await supabase
      .from('campaigns')
      .select('*')
      .in('status', ['Pending Approval'])
      .order('submitted_at', { ascending: false });

    if (error) throw error;

    const ownerIds = [...new Set((campaigns || []).map(c => c.owner_id).filter(Boolean))];
    let users = [];

    if (ownerIds.length) {
      const { data, error: userError } = await supabase
        .from('users')
        .select('id, name, email, company')
        .in('id', ownerIds);

      if (userError) throw userError;
      users = data || [];
    }

    const byId = Object.fromEntries(users.map(u => [u.id, u]));

    return (campaigns || []).map(c => ({
      id: c.id,
      name: c.name,
      status: c.status,
      location: c.location,
      autosBooked: c.autos_booked,
      budget: Number(c.budget),
      startDate: c.start_date,
      endDate: c.end_date,
      submittedAt: c.submitted_at,
      owner: byId[c.owner_id] || { id: c.owner_id, name: 'Unknown', email: '', company: '' }
    }));
  }

async function decideCampaign(campaignId, decision, rejectionReason = '') {
  const allowed = ['Scheduled', 'Rejected'];
  if (!allowed.includes(decision)) {
    throw new Error('Decision must be Scheduled or Rejected.');
  }

  const { data: campaign, error: readError } = await supabase
    .from('campaigns')
    .select('*')
    .eq('id', campaignId)
    .maybeSingle();

  if (readError) throw readError;
  if (!campaign) throw new Error('Campaign not found.');
  if (campaign.status !== 'Pending Approval') {
    throw new Error('Only pending campaigns can be approved or rejected.');
  }
  // Authoritative advertiser campaigns only — never admin_campaigns demo rows.

    const decidedAt = todayIST();
    const updates = {
      status: decision,
      decided_at: decidedAt,
      rejection_reason: decision === 'Rejected' ? String(rejectionReason).slice(0, 500) : ''
    };

    const { data: saved, error: updateError } = await supabase
      .from('campaigns')
      .update(updates)
      .eq('id', campaignId)
      .eq('status', 'Pending Approval')
      .select()
      .maybeSingle();

    if (updateError) throw updateError;
    if (!saved) throw new Error('Campaign was already reviewed. Refresh the campaign list.');

    if (decision === 'Scheduled') {
      const { data: existingInvoice, error: invoiceReadError } = await supabase
        .from('invoices')
        .select('id')
        .eq('campaign_id', campaign.id)
        .maybeSingle();

      if (invoiceReadError) throw invoiceReadError;
      if (!existingInvoice) {
        const invoiceId = `inv${randomUUID().replace(/-/g, '').slice(0, 8)}`;
        const { error: invoiceError } = await supabase.from('invoices').insert({
          id: invoiceId,
          owner_id: campaign.owner_id,
          campaign_id: campaign.id,
          number: `NIYO-${decidedAt.replace(/-/g, '')}-${invoiceId.slice(-4).toUpperCase()}`,
          issued_at: decidedAt,
          description: `Campaign: ${campaign.name}`,
          amount: Number(campaign.budget),
          status: 'Pending',
          paid_at: null,
          reference: ''
        });

        if (invoiceError) throw invoiceError;
      }
    }

    return saved;
  }

  /**
   * List advertiser KYC verification rows from users.verification.
   * Default: Pending (under_review), Verified and Rejected.
   * Pass status = 'under_review' | 'verified' | 'rejected' to filter.
   */
  async function listVerificationQueue(status) {
    if (status && !VERIFICATION_QUEUE_STATUSES.includes(status)) {
      throw new Error('Status must be under_review, verified or rejected.');
    }

    const { data: users, error } = await supabase
      .from('users')
      .select('id, name, email, company, verification')
      .eq('role', 'Advertiser');

    if (error) throw error;

    const wanted = status ? [status] : VERIFICATION_QUEUE_STATUSES;

    return (users || [])
      .filter(u => wanted.includes(u.verification?.status))
      .map(mapAdvertiser)
      .sort((a, b) =>
        String(b.verification.submittedAt || '').localeCompare(
          String(a.verification.submittedAt || '')
        )
      );
  }

  async function decideVerification(userId, status, note = '') {
    const allowed = ['verified', 'rejected'];
    if (!allowed.includes(status)) {
      throw new Error('Status must be verified or rejected.');
    }

    const cleanNote = String(note || '').trim().slice(0, 500);
    if (status === 'rejected' && !cleanNote) {
      throw new Error('Enter a rejection note.');
    }

    const { data: user, error: readError } = await supabase
      .from('users')
      .select('id, role, verification')
      .eq('id', userId)
      .maybeSingle();

    if (readError) throw readError;
    if (!user || user.role !== 'Advertiser') {
      throw new Error('Advertiser not found.');
    }
    if (user.verification?.status !== 'under_review') {
      throw new Error('Only pending verification requests can be approved or rejected.');
    }

    const verification = {
      ...(user.verification || {}),
      status,
      note: status === 'rejected' ? cleanNote : '',
      decidedAt: todayIST()
    };

    const { data: saved, error: updateError } = await supabase
      .from('users')
      .update({ verification })
      .eq('id', userId)
      .eq('role', 'Advertiser')
      .select('id, name, email, company, verification')
      .maybeSingle();

    if (updateError) throw updateError;
    if (!saved) throw new Error('Advertiser was already reviewed. Refresh the verification list.');

    return mapAdvertiser(saved);
  }

  return {
    listPendingCampaigns,
    decideCampaign,
    listVerificationQueue,
    decideVerification
  };
}

const defaultBridge = createAdvertiserBridge(require('./supabase'));

module.exports = {
  ...defaultBridge,
  createAdvertiserBridge,
  mapVerification,
  VERIFICATION_QUEUE_STATUSES
};
