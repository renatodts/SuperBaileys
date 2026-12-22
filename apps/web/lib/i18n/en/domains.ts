export const domains = {
  pending: 'Pending',
  verified: 'Verified',
  certificateActive: 'Certificate active',
  error: 'Error',
  weCouldntLookUpTheDns: "We couldn't look up the DNS right now. We will try again in a moment.",
  thisDomainIsAlreadyInUse:
    'This domain is already in use by an agency or a company. Remove it there first, or talk to the instance administrator.',
  weHaventFoundTheTxtRecord: "We haven't found the TXT record yet.",
  theTxtRecordExistsButWith: 'The TXT record exists, but with another value. Copy the value again.',
  theDomainDoesntPointAnywhereYet:
    "The domain doesn't point anywhere yet. Create the CNAME or the A record.",
  thereIsAnAaaaRecordPointing:
    'There is an AAAA record pointing somewhere else. Delete the AAAA of this name.',
  theCloudflareProxyIsOnFor:
    'The Cloudflare proxy is on for this name. Set the record to "DNS only" (gray cloud).',
  theAddressAnswersButStillWithout:
    'The address answers, but still without a valid certificate. If it stays like this, talk to the instance administrator.',
  theAddressDidntAnswerOverHttps:
    "The address didn't answer over HTTPS. If it stays like this, talk to the instance administrator.",
  theAddressOpensAnotherSiteNot:
    'The address opens another site, not your panel. Check where it points.',
  somethingWentWrongWithThisDomain:
    'Something went wrong with this domain. Check again in a few minutes.',
  dnsCanTakeAFewHours:
    'DNS can take a few hours to update. You can close this page, but come back later to finish.',
  theDnsIsRightWeAre:
    'The DNS is right. We are turning on HTTPS, which usually takes a few minutes. Keep this page open.',
  couldntLoadTheDomainRefreshThe: "Couldn't load the domain. Refresh the page.",
  customDomain: 'Custom domain',
  thePanelAtYourOwnAddress: 'The panel at your own address, with your brand.',
  changeDomain: 'Change domain',
  registerDomain: 'Register domain',
  removeDomain: 'Remove domain',
  noDomainRegistered: 'No domain registered.',
  noDomainAskTheInstanceAdministrator: 'No domain. Ask the instance administrator to set one up.',
  cancelRegistration: 'Cancel registration',
  yesCancel: 'Yes, cancel',
  checking: 'Checking…',
  checkNow: 'Check now',
  found: 'Found',
  continue: 'Continue',
  panelYourcompanyCom: 'panel.yourcompany.com',
  theDomainPointsToAnotherAddress:
    'The domain points to another address{found}. Change it to the value shown and delete the old records of this name.',
  removeDomainItStopsOpeningYour:
    'Remove {domain}? It stops opening your panel. People will sign in at the main address.',
  cancelTheRegistrationOfDomainTo:
    'Cancel the registration of {domain}? To use this domain later, you will need to create a new TXT record.',
  copyTheTolowercaseOfTheOf: 'Copy the {toLowerCase} of the {of} record',
  toChangeOrRemoveItAsk: 'To change or remove it, ask the instance administrator.',
  createTheseRecordsWhereYourDomains: "Create these records where your domain's DNS is managed:",
  thisIsYourDomainsMainAddress:
    "This is your domain's main address. If you already have a site on it, the site stops opening when the A record changes. Prefer a subdomain, like panel.yourcompany.com.",
  yourProviderDoesntAcceptCnameUse:
    "Your provider doesn't accept CNAME? Use the {type} record instead",
  someProvidersCompleteTheNameWith:
    'Some providers complete the name with your domain. In that case, type only the part that comes before it.',
  state: 'State',
  domain: 'Domain',
  useASubdomainLikePanelYourcompany:
    'Use a subdomain, like panel.yourcompany.com. Your site stays where it is.',
  thisLooksLikeYourSitesAddress:
    "This looks like your site's address. If you continue, the site on it stops opening when you change the DNS.",
  currentKeepsWorkingUntilTheNew:
    '{current} keeps working until the new address is ready. After that, it no longer opens your panel and people need to use the new address.',
  companyDomainsUnavailable: 'Custom domains are not available on this installation yet.',
  whoSignsInOnACompanyDomain:
    "Only this company's people and the agency's masters sign in at this address, and everyone sees only this company there. Masters manage the agency at the main address.",
} as const;
