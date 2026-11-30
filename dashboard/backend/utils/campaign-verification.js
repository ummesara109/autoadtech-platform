/** Advertisers must be KYC-verified before campaign submission. */
function campaignVerificationError(user) {
  const status = user?.verification?.status;
  if (status === 'verified') return null;
  if (status === 'under_review') {
    return 'Your business verification is still under review. You can submit campaigns once an admin verifies you.';
  }
  if (status === 'rejected') {
    return 'Your business verification was rejected. Update your details and get verified before submitting a campaign.';
  }
  return 'Verify your business before submitting a campaign.';
}

module.exports = { campaignVerificationError };
